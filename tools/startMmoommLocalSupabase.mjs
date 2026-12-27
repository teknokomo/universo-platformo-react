import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadMmoommProductAdapterEnvironment } from './testing/e2e/support/mmoommProductAdapterEnvironment.mjs'

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const defaultRepoRoot = path.resolve(scriptDirectory, '..')
const defaultProductRoot = path.resolve(defaultRepoRoot, '..', 'universo-mmoomm-playcanvas')
const packageManager = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

export const parseMmoommLocalSupabaseArgs = (args) => {
    const supportedOptions = new Set(['--clean', '--install', '--reset-database'])
    const unknownOptions = args.filter((argument) => !supportedOptions.has(argument))
    if (unknownOptions.length > 0) {
        throw new Error(`Unsupported MMOOMM startup option: ${unknownOptions.join(', ')}`)
    }

    const clean = args.includes('--clean')
    const install = clean || args.includes('--install')
    const resetDatabase = args.includes('--reset-database')
    if (resetDatabase && !clean) {
        throw new Error('--reset-database requires --clean so both repositories are rebuilt from clean installs.')
    }

    return { clean, install, resetDatabase }
}

export const createMmoommStartEnvironment = ({ environment, adapterEnvironment, resetDatabase }) => {
    const startEnvironment = {
        ...environment,
        ...adapterEnvironment,
        UNIVERSO_ENV_FILE: '.env.local-supabase',
        UNIVERSO_FRONTEND_ENV_FILE: 'packages/universo-react-core-frontend/.env.local-supabase'
    }

    if (resetDatabase) {
        startEnvironment._FORCE_DATABASE_RESET = 'true'
    } else {
        delete startEnvironment._FORCE_DATABASE_RESET
    }

    return startEnvironment
}

export const runMmoommStartupCommand = (command, args, { cwd, environment }) =>
    new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, env: environment, stdio: 'inherit', shell: false })
        child.once('error', reject)
        child.once('exit', (code, signal) => {
            if (signal) {
                const error = new Error(`Command was stopped by ${signal}: ${command} ${args.join(' ')}`)
                error.exitCode = signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1
                reject(error)
                return
            }

            if (code !== 0) {
                const error = new Error(`Command exited with status ${code}: ${command} ${args.join(' ')}`)
                error.exitCode = code ?? 1
                reject(error)
                return
            }

            resolve()
        })
    })

export const runMmoommLocalSupabase = async ({
    args = [],
    repoRoot = defaultRepoRoot,
    productRoot = defaultProductRoot,
    environment = process.env,
    runCommand = runMmoommStartupCommand,
    loadAdapterEnvironment = loadMmoommProductAdapterEnvironment,
    onStep = (message) => process.stdout.write(`[mmoomm-local] ${message}\n`)
} = {}) => {
    const { clean, install, resetDatabase } = parseMmoommLocalSupabaseArgs(args)

    if (clean) {
        onStep('Cleaning Platformo build artifacts and workspace dependencies')
        await runCommand(packageManager, ['run', 'clean:all'], { cwd: repoRoot, environment })
    }

    if (install) {
        onStep('Installing Platformo dependencies from the frozen lockfile')
        await runCommand(packageManager, ['install', '--frozen-lockfile'], { cwd: repoRoot, environment })
        onStep('Installing MMOOMM product dependencies from the frozen lockfile')
        await runCommand(packageManager, ['install', '--frozen-lockfile'], { cwd: productRoot, environment })
    }

    onStep('Building Platformo')
    await runCommand(packageManager, ['run', 'build'], { cwd: repoRoot, environment })
    onStep('Building the extracted MMOOMM product')
    await runCommand(packageManager, ['run', 'build'], { cwd: productRoot, environment })

    onStep('Verifying immutable Git provenance and allowing the local MMOOMM product artifact')
    const adapterEnvironment = await loadAdapterEnvironment({ repoRoot, productRoot, requireGitProvenance: true })
    const startEnvironment = createMmoommStartEnvironment({ environment, adapterEnvironment, resetDatabase })

    if (resetDatabase) {
        onStep('Restarting local Supabase to apply PostgreSQL lock-table settings')
        await runCommand(packageManager, ['run', 'supabase:local:stop'], { cwd: repoRoot, environment })
    }

    onStep('Starting the minimal local Supabase stack')
    await runCommand(packageManager, ['run', 'supabase:local:start:minimal'], { cwd: repoRoot, environment })
    onStep('Checking the local Supabase connection')
    await runCommand(packageManager, ['run', 'doctor:local-supabase'], { cwd: repoRoot, environment })

    if (resetDatabase) {
        onStep('Starting Platformo after a full platform-data reset')
    } else {
        onStep('Starting Platformo with the local database preserved')
    }
    await runCommand(packageManager, ['start'], { cwd: repoRoot, environment: startEnvironment })
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMainModule) {
    runMmoommLocalSupabase({ args: process.argv.slice(2) }).catch((error) => {
        process.stderr.write(`[mmoomm-local] ${error instanceof Error ? error.message : String(error)}\n`)
        process.exitCode = Number.isInteger(error?.exitCode) ? error.exitCode : 1
    })
}
