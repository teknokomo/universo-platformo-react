import assert from 'node:assert/strict'
import test from 'node:test'
import { createMmoommStartEnvironment, parseMmoommLocalSupabaseArgs, runMmoommLocalSupabase } from './startMmoommLocalSupabase.mjs'

test('MMOOMM startup options preserve the database by default', () => {
    assert.deepEqual(parseMmoommLocalSupabaseArgs([]), { clean: false, install: false, resetDatabase: false })
    assert.deepEqual(parseMmoommLocalSupabaseArgs(['--install']), { clean: false, install: true, resetDatabase: false })
    assert.deepEqual(parseMmoommLocalSupabaseArgs(['--clean']), { clean: true, install: true, resetDatabase: false })
    assert.throws(() => parseMmoommLocalSupabaseArgs(['--reset-database']), /requires --clean/u)
    assert.throws(() => parseMmoommLocalSupabaseArgs(['--unsafe']), /Unsupported MMOOMM startup option/u)
})

test('MMOOMM startup environment cannot inherit an accidental database reset', () => {
    const environment = createMmoommStartEnvironment({
        environment: { _FORCE_DATABASE_RESET: 'true', KEEP_EXISTING_SETTING: 'yes' },
        adapterEnvironment: { PRODUCT_RUNTIME_ADAPTER_PACKAGE: '@teknokomo/mmoomm-playcanvas' },
        resetDatabase: false
    })

    assert.equal(environment._FORCE_DATABASE_RESET, undefined)
    assert.equal(environment.KEEP_EXISTING_SETTING, 'yes')
    assert.equal(environment.PRODUCT_RUNTIME_ADAPTER_PACKAGE, '@teknokomo/mmoomm-playcanvas')
    assert.equal(environment.UNIVERSO_ENV_FILE, '.env.local-supabase')
})

test('MMOOMM clean startup resets the database only when explicitly requested', () => {
    const environment = createMmoommStartEnvironment({
        environment: {},
        adapterEnvironment: {},
        resetDatabase: true
    })

    assert.equal(environment._FORCE_DATABASE_RESET, 'true')
})

test('MMOOMM normal startup builds both repositories and starts with the trusted product environment', async () => {
    const commands = []
    const events = []
    const adapterEnvironment = { PRODUCT_RUNTIME_ADAPTER_PACKAGE: '@teknokomo/mmoomm-playcanvas' }

    await runMmoommLocalSupabase({
        args: [],
        repoRoot: '/platformo',
        productRoot: '/mmoomm',
        environment: { _FORCE_DATABASE_RESET: 'true' },
        runCommand: async (command, args, options) => {
            commands.push({ command, args, ...options })
        },
        loadAdapterEnvironment: async ({ repoRoot, productRoot, requireGitProvenance }) => {
            events.push({ repoRoot, productRoot, requireGitProvenance })
            return adapterEnvironment
        },
        onStep: () => {}
    })

    assert.deepEqual(
        commands.map(({ cwd, args }) => [cwd, ...args]),
        [
            ['/platformo', 'run', 'build'],
            ['/mmoomm', 'run', 'build'],
            ['/platformo', 'run', 'supabase:local:start:minimal'],
            ['/platformo', 'run', 'doctor:local-supabase'],
            ['/platformo', 'start']
        ]
    )
    assert.deepEqual(events, [{ repoRoot: '/platformo', productRoot: '/mmoomm', requireGitProvenance: true }])
    assert.equal(commands.at(-1).environment._FORCE_DATABASE_RESET, undefined)
    assert.equal(commands.at(-1).environment.PRODUCT_RUNTIME_ADAPTER_PACKAGE, adapterEnvironment.PRODUCT_RUNTIME_ADAPTER_PACKAGE)
})

test('MMOOMM clean startup uses frozen installs and enables database reset at final start only', async () => {
    const commands = []
    const adapterLoads = []

    await runMmoommLocalSupabase({
        args: ['--clean', '--reset-database'],
        repoRoot: '/platformo',
        productRoot: '/mmoomm',
        environment: {},
        runCommand: async (command, args, options) => {
            commands.push({ command, args, ...options })
        },
        loadAdapterEnvironment: async (options) => {
            adapterLoads.push(options)
            return {}
        },
        onStep: () => {}
    })

    assert.deepEqual(
        commands.slice(0, 3).map(({ cwd, args }) => [cwd, ...args]),
        [
            ['/platformo', 'run', 'clean:all'],
            ['/platformo', 'install', '--frozen-lockfile'],
            ['/mmoomm', 'install', '--frozen-lockfile']
        ]
    )
    assert.deepEqual(
        commands.slice(5, 6).map(({ cwd, args }) => [cwd, ...args]),
        [['/platformo', 'run', 'supabase:local:stop']]
    )
    assert.deepEqual(
        commands.slice(6, 8).map(({ cwd, args }) => [cwd, ...args]),
        [
            ['/platformo', 'run', 'supabase:local:start:minimal'],
            ['/platformo', 'run', 'doctor:local-supabase']
        ]
    )
    assert.equal(commands.at(-1).environment._FORCE_DATABASE_RESET, 'true')
    assert.equal(commands.at(-2).environment._FORCE_DATABASE_RESET, undefined)
    assert.deepEqual(adapterLoads, [{ repoRoot: '/platformo', productRoot: '/mmoomm', requireGitProvenance: true }])
})

test('MMOOMM clean startup fails before Platformo when the restarted PostgreSQL profile is misconfigured', async () => {
    const commands = []
    const doctorError = new Error('PostgreSQL max_locks_per_transaction is 64; expected at least 4096.')

    await assert.rejects(
        runMmoommLocalSupabase({
            args: ['--clean', '--reset-database'],
            repoRoot: '/platformo',
            productRoot: '/mmoomm',
            environment: {},
            runCommand: async (command, args, options) => {
                commands.push({ command, args, ...options })
                if (args.includes('doctor:local-supabase')) throw doctorError
            },
            loadAdapterEnvironment: async () => ({}),
            onStep: () => {}
        }),
        doctorError
    )

    assert.deepEqual(
        commands.slice(-3).map(({ cwd, args }) => [cwd, ...args]),
        [
            ['/platformo', 'run', 'supabase:local:stop'],
            ['/platformo', 'run', 'supabase:local:start:minimal'],
            ['/platformo', 'run', 'doctor:local-supabase']
        ]
    )
    assert.equal(
        commands.some(({ args }) => args[0] === 'start'),
        false
    )
})
