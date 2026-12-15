import { spawn } from 'node:child_process'
import { ensurePlatformMigrations, loadLocalSupabaseDatabaseUrl } from './localSupabaseEnv.mjs'

const { databaseEnv, databaseUrl } = loadLocalSupabaseDatabaseUrl()

const migrationsExitCode = await ensurePlatformMigrations(databaseUrl)
if (migrationsExitCode !== 0) {
    console.error('Platform migrations could not be applied; the Ringo retention integration test was not run.')
    process.exit(migrationsExitCode)
}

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
        'src/tests/persistence/ringoRetention.integration.test.ts'
    ],
    {
        stdio: 'inherit',
        shell: process.platform === 'win32',
        env: {
            ...process.env,
            ...databaseEnv,
            DATABASE_TEST_URL: databaseUrl,
            REQUIRE_DATABASE_TESTS: '1'
        }
    }
)

child.on('error', (error) => {
    console.error(`Failed to start the Ringo retention integration test: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
})

child.on('close', (code, signal) => {
    if (code === 0) {
        process.exit(0)
    }
    console.error(`Ringo retention integration test failed${signal ? ` with signal ${signal}` : ` with exit code ${code}`}`)
    process.exit(code ?? 1)
})
