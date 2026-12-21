import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensurePlatformMigrations, loadLocalSupabaseDatabaseUrl, runStep } from './localSupabaseEnv.mjs'

const suitePaths = ['src/tests/persistence/runtimeMarketTreasury.integration.test.ts']
const { databaseUrl } = loadLocalSupabaseDatabaseUrl()

const applicationsBuildExitCode = await runStep(
    'pnpm',
    ['--filter', '@universo-react/applications-backend', 'build'],
    'Applications backend build'
)
if (applicationsBuildExitCode !== 0) process.exit(applicationsBuildExitCode)

const migrationsBuildExitCode = await runStep(
    'pnpm',
    ['--filter', '@universo-react/migrations-platform', 'build'],
    'Platform migrations build'
)
if (migrationsBuildExitCode !== 0) process.exit(migrationsBuildExitCode)

const migrationsExitCode = await ensurePlatformMigrations(databaseUrl)
if (migrationsExitCode !== 0) {
    console.error('Platform migrations could not be applied; the runtime market and treasury PostgreSQL suite was not run.')
    process.exit(migrationsExitCode)
}

const outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'universo-runtime-market-treasury-jest-'))
const resultsPath = path.join(outputDirectory, 'jest-results.json')
const exitCode = await new Promise((resolve) => {
    const child = spawn(
        'pnpm',
        [
            '--filter',
            '@universo-react/applications-backend',
            'exec',
            'node',
            '../../tools/testing/backend/run-jest.cjs',
            '--config',
            './jest.config.js',
            '--runInBand',
            '--json',
            `--outputFile=${resultsPath}`,
            ...suitePaths
        ],
        {
            stdio: 'inherit',
            shell: process.platform === 'win32',
            env: { ...process.env, DATABASE_TEST_URL: databaseUrl, REQUIRE_DATABASE_TESTS: '1' }
        }
    )
    child.on('error', () => {
        console.error('Could not start the runtime market and treasury PostgreSQL test runner.')
        resolve(1)
    })
    child.on('close', (code, signal) => {
        if (signal) console.error(`Runtime market and treasury PostgreSQL tests stopped with signal ${signal}.`)
        resolve(code ?? 1)
    })
})

try {
    let results
    try {
        results = JSON.parse(fs.readFileSync(resultsPath, 'utf8'))
    } catch {
        throw new Error('Jest did not produce a result file for the required runtime market and treasury PostgreSQL suite.')
    }

    const missingSuites = suitePaths.filter((suitePath) => !results.testResults?.some((result) => result.name.endsWith(suitePath)))
    if (
        missingSuites.length > 0 ||
        exitCode !== 0 ||
        results.numTotalTests !== 1 ||
        results.numPassedTests !== 1 ||
        results.numFailedTests !== 0 ||
        results.numPendingTests !== 0
    ) {
        throw new Error(
            `Runtime market and treasury PostgreSQL integration did not pass without skips: ${missingSuites.join(', ') || 'test failures'}.`
        )
    }
    process.stdout.write(
        `Runtime market and treasury PostgreSQL integration passed: ${results.numPassedTests} cases, ${results.numPendingTests} skipped.\n`
    )
} catch (error) {
    process.exitCode = 1
    console.error(error instanceof Error ? error.message : 'Runtime market and treasury PostgreSQL verification failed.')
} finally {
    fs.rmSync(outputDirectory, { recursive: true, force: true })
}
