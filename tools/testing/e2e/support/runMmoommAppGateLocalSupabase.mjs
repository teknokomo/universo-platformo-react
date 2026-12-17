import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const planPath = 'tools/testing/e2e/.artifacts/mmoomm-shadow-plan.json'
const fixturePath = 'tools/testing/e2e/.artifacts/generated-mmoomm-shadow-snapshot.json'
const localSupabaseEnv = {
    UNIVERSO_ENV_FILE: '.env.e2e.local-supabase',
    UNIVERSO_FRONTEND_ENV_FILE: 'packages/universo-react-core-frontend/.env.e2e.local-supabase'
}
const generatedFixtureEnv = {
    ...localSupabaseEnv,
    MMOOMM_ROLLBACK_FIXTURE_PATH: fixturePath
}
const shadowEnv = {
    ...localSupabaseEnv,
    MMOOMM_SHADOW_PLAN_PATH: planPath,
    MMOOMM_SHADOW_GENERATED_FIXTURE_PATH: fixturePath
}
const suiteGeneratorEnv = {
    ...localSupabaseEnv,
    MMOOMM_SHADOW_PLAN_PATH: planPath
}
const SAFE_SUITE_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

export const buildMmoommAppGateSteps = (suiteRunId = randomUUID()) => {
    if (!SAFE_SUITE_RUN_ID.test(suiteRunId)) throw new Error('MMOOMM MVP Plus suite run id must be a safe artifact path segment')
    const suiteSourceRunEnv = { ...suiteGeneratorEnv, MMOOMM_MVP_PLUS_SUITE_RUN_ID: suiteRunId }
    const suiteTargetRunEnv = { ...localSupabaseEnv, MMOOMM_MVP_PLUS_SUITE_RUN_ID: suiteRunId }

    return [
        { command: 'pnpm', args: ['supabase:e2e:start:minimal'] },
        { command: 'pnpm', args: ['env:e2e:local-supabase'] },
        { command: 'pnpm', args: ['doctor:e2e:local-supabase'] },
        { command: 'pnpm', args: ['build:e2e'], env: localSupabaseEnv },
        { command: 'pnpm', args: ['--filter', '@universo-react/playcanvas-editor-frontend', 'editor:build'] },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/generators/mmoomm-playcanvas-script-parser.spec.ts',
                '--project',
                'generators'
            ],
            env: localSupabaseEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/contracts/runtime-ux-oracles.spec.ts',
                '--project',
                'chromium'
            ],
            env: localSupabaseEnv
        },
        { command: 'pnpm', args: ['prepare:mmoomm-shadow-plan'] },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/generators/mmoomm-mvp-plus-suite-generator.spec.ts',
                '--project',
                'generators'
            ],
            // The source run creates the suite and exports a checksummed ZIP into
            // an ignored run directory that survives the wrapper's database reset.
            env: suiteSourceRunEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/generators/mmoomm-mvp-plus-suite-import.spec.ts',
                '--project',
                'generators'
            ],
            // A second wrapper invocation resets the database before importing
            // the source ZIP, so imported target records cannot resolve to the
            // source applications that existed during generation.
            env: suiteTargetRunEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                '--project',
                'generators',
                '--grep',
                'executes the product CLI plan and writes only ignored shadow artifacts'
            ],
            env: shadowEnv
        },
        { command: 'pnpm', args: ['check:mmoomm-app-fixture-drift', '--', fixturePath] },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/flows/snapshot-import-mmoomm-app-economy.spec.ts',
                '--project',
                'chromium'
            ],
            env: generatedFixtureEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/flows/snapshot-import-mmoomm-app-mining.spec.ts',
                '--project',
                'chromium'
            ],
            env: generatedFixtureEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/flows/mmoomm-full-window-runtime.spec.ts',
                '--project',
                'chromium'
            ],
            env: generatedFixtureEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/flows/mmoomm-full-window-runtime.spec.ts',
                '--project',
                'firefox'
            ],
            env: generatedFixtureEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/flows/snapshot-import-mmoomm-app-editor-roundtrip.spec.ts',
                '--project',
                'chromium'
            ],
            env: generatedFixtureEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/flows/playcanvas-editor-scene-save-conflict.spec.ts',
                '--project',
                'chromium',
                '--grep',
                'PlayCanvas Editor two-session stale checksum save conflict'
            ],
            env: generatedFixtureEnv
        },
        {
            command: process.execPath,
            args: ['tools/testing/e2e/run-playwright-suite.mjs', '--project', 'chromium', '--grep', 'PlayCanvas sourcefiles'],
            env: generatedFixtureEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/flows/playcanvas-editor-assets.spec.ts',
                '--project',
                'chromium',
                '--grep',
                'creates, renames, opens, and deletes'
            ],
            env: generatedFixtureEnv
        },
        {
            command: process.execPath,
            args: [
                'tools/testing/e2e/run-playwright-suite.mjs',
                'tools/testing/e2e/specs/flows/playcanvas-editor-assets.spec.ts',
                '--project',
                'chromium',
                '--grep',
                'PlayCanvas asset authorization isolates owner, admin, editor, member, and non-member access'
            ],
            env: generatedFixtureEnv
        }
    ]
}

const startSupabaseStep = { command: 'pnpm', args: ['supabase:e2e:start:minimal'] }
const stopSupabaseStep = { command: 'pnpm', args: ['supabase:e2e:stop'] }
const e2eDatabaseContainer = 'supabase_db_upstream-universo-platformo-react-e2e'

export const parseMmoommAppGateSupabaseStatus = (exitCode, output) => {
    if (exitCode === 0) return 'running'
    if (String(output).includes(`No such container: ${e2eDatabaseContainer}`)) return 'stopped'
    throw new Error('Unable to confirm dedicated E2E Supabase status; refusing to start or stop a stack')
}

const readSupabaseState = () =>
    new Promise((resolve, reject) => {
        const child = spawn('pnpm', ['supabase:e2e:status'], {
            cwd: repoRoot,
            env: { ...process.env, ...localSupabaseEnv },
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe']
        })
        let output = ''
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk) => (output += chunk))
        child.stderr.on('data', (chunk) => (output += chunk))
        child.once('error', reject)
        child.once('close', (code, signal) => {
            if (signal) {
                reject(new Error(`Unable to inspect dedicated E2E Supabase status (signal ${signal})`))
                return
            }
            try {
                resolve(parseMmoommAppGateSupabaseStatus(code, output))
            } catch (error) {
                reject(error)
            }
        })
    })

const run = (step) =>
    new Promise((resolve, reject) => {
        const child = spawn(step.command, step.args, {
            cwd: repoRoot,
            env: { ...process.env, ...step.env },
            shell: false,
            stdio: 'inherit'
        })
        child.once('error', reject)
        child.once('close', (code, signal) => {
            if (code === 0) resolve()
            else
                reject(
                    new Error(
                        `${step.command} ${step.args.join(' ')} failed${signal ? ` with signal ${signal}` : ` with exit code ${code}`}`
                    )
                )
        })
    })

export const runMmoommAppGate = async ({ runStep = run, getStackState = readSupabaseState, reportCleanupFailure } = {}) => {
    const initialStackState = await getStackState()
    if (initialStackState !== 'running' && initialStackState !== 'stopped') {
        throw new Error(`Unexpected dedicated E2E Supabase status: ${String(initialStackState)}`)
    }

    let ownsStack = false
    let failed = false
    try {
        for (const step of buildMmoommAppGateSteps()) {
            if (step.command === startSupabaseStep.command && step.args[0] === startSupabaseStep.args[0]) {
                if (initialStackState === 'running') continue
                await runStep(step)
                const startedStackState = await getStackState()
                if (startedStackState !== 'running') {
                    throw new Error('Dedicated E2E Supabase start completed but the stack is not confirmed running; leaving it untouched')
                }
                ownsStack = true
                continue
            }
            await runStep(step)
        }
    } catch (error) {
        failed = true
        throw error
    } finally {
        if (ownsStack) {
            let cleanupFailure
            try {
                await runStep(stopSupabaseStep)
            } catch (error) {
                cleanupFailure = error
            }
            if (!cleanupFailure) {
                try {
                    const stoppedStackState = await getStackState()
                    if (stoppedStackState !== 'stopped') {
                        cleanupFailure = new Error('Dedicated E2E Supabase stop completed but the stack is not confirmed stopped')
                    }
                } catch (error) {
                    cleanupFailure = error
                }
            }
            if (cleanupFailure) {
                const message = cleanupFailure instanceof Error ? cleanupFailure.message : String(cleanupFailure)
                if (reportCleanupFailure) reportCleanupFailure(cleanupFailure)
                else process.stderr.write(`Failed to stop gate-owned dedicated E2E Supabase: ${message}\n`)
                if (!failed) process.exitCode = 1
            }
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        await runMmoommAppGate()
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
    }
}
