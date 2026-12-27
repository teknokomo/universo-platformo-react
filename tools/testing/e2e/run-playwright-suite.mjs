import fs from 'fs/promises'
import { spawn } from 'child_process'
import { cleanupE2eRun } from './support/backend/e2eCleanup.mjs'
import { fullResetE2eProject } from './support/backend/e2eFullReset.mjs'
import { artifactsDir, ensureE2eDirectories, loadE2eEnvironment, repoRoot } from './support/env/load-e2e-env.mjs'
import { acquireE2eRunLock, borrowE2eRunLock, releaseE2eRunLock, withoutE2eRunLockDelegation } from './support/e2eRunLock.mjs'
import {
    loadMmoommProductAdapterEnvironment,
    requiresImmutableMmoommProductLock,
    requiresMmoommProductAdapter
} from './support/mmoommProductAdapterEnvironment.mjs'
import { startManagedBackendRestartControl } from './support/managedBackendRestart.mjs'

const playwrightArgs = process.argv.slice(2)
const isMmoommSuiteArchiveImportRun = playwrightArgs.some((argument) => argument.endsWith('mmoomm-mvp-plus-suite-import.spec.ts'))
if (isMmoommSuiteArchiveImportRun && !process.env.E2E_DATABASE_POOL_MAX?.trim()) {
    process.env.E2E_DATABASE_POOL_MAX = '5'
}

const env = loadE2eEnvironment()
ensureE2eDirectories()

const pingUrl = `${env.baseURL}/api/v1/ping`
const resolvedBaseURL = new URL(env.baseURL)
const mmoommAdapterEnvironment = requiresMmoommProductAdapter(playwrightArgs)
    ? await loadMmoommProductAdapterEnvironment({
          repoRoot,
          requireGitProvenance: requiresImmutableMmoommProductLock(playwrightArgs)
      })
    : {}
const requiresManagedBackendRestart = isMmoommSuiteArchiveImportRun
const baseCommandEnv = {
    ...withoutE2eRunLockDelegation(process.env),
    ...mmoommAdapterEnvironment,
    UNIVERSO_ENV_TARGET: env.envTarget,
    UNIVERSO_ENV_FILE: env.backendEnvPath ?? process.env.UNIVERSO_ENV_FILE,
    UNIVERSO_FRONTEND_ENV_FILE: env.frontendEnvPath ?? process.env.UNIVERSO_FRONTEND_ENV_FILE,
    E2E_BASE_URL: env.baseURL,
    PORT: resolvedBaseURL.port || process.env.PORT || '3100',
    HOST: resolvedBaseURL.hostname,
    API_RATE_LIMIT_READ_MAX: process.env.API_RATE_LIMIT_READ_MAX || '5000',
    API_RATE_LIMIT_WRITE_MAX: process.env.API_RATE_LIMIT_WRITE_MAX || '2500',
    API_RATE_LIMIT_CUSTOM_MAX: process.env.API_RATE_LIMIT_CUSTOM_MAX || '5000'
}

let serverProcess = null
let serverProcessDetached = false
let runnerStopping = false
let runLockLease = null
let managedBackendRestartControl = null
const lockPath = `${artifactsDir}/run.lock`
const testResultsDir = `${repoRoot}/test-results`
const playwrightReportDir = `${repoRoot}/playwright-report`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const toErrorMessage = (error) => (error instanceof Error ? error.message : String(error))

const fullResetEnabled = env.fullResetMode !== 'off'
const cleanupEnabled = env.cleanupMode !== 'preserve'

function printRunnerSummary() {
    process.stdout.write(
        [
            `[e2e-runner] App URL: ${env.baseURL}`,
            `[e2e-runner] Backend env: ${env.backendEnvPath || 'not resolved'}`,
            `[e2e-runner] Supabase: provider=${env.supabaseProvider || 'n/a'}, isolation=${env.supabaseIsolation || 'n/a'}, localInstance=${
                env.localSupabaseInstance || 'n/a'
            }, localStack=${env.localSupabaseStack || 'n/a'}`,
            `[e2e-runner] Cleanup: mode=${env.cleanupMode}${env.preserveRunId ? `, preserveRunId=${env.preserveRunId}` : ''}`
        ].join('\n') + '\n'
    )
}

function pipeChildStream(stream, target) {
    if (!stream) {
        return
    }

    let buffered = ''

    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
        buffered += chunk
        const lines = buffered.split(/\r?\n/)
        buffered = lines.pop() ?? ''

        for (const line of lines) {
            if (runnerStopping && line.includes('ELIFECYCLE')) {
                continue
            }

            target.write(`${line}\n`)
        }
    })

    stream.on('end', () => {
        if (!buffered) {
            return
        }

        if (!(runnerStopping && buffered.includes('ELIFECYCLE'))) {
            target.write(buffered)
        }
    })
}

async function acquireRunLock() {
    const delegatedToken = process.env.UNIVERSO_E2E_RUN_LOCK_TOKEN
    if (delegatedToken) {
        runLockLease = await borrowE2eRunLock({
            lockPath,
            ownerPid: Number(process.env.UNIVERSO_E2E_RUN_LOCK_OWNER_PID),
            token: delegatedToken
        })
        delete process.env.UNIVERSO_E2E_RUN_LOCK_OWNER_PID
        delete process.env.UNIVERSO_E2E_RUN_LOCK_TOKEN
        return
    }

    runLockLease = await acquireE2eRunLock({
        lockPath,
        metadata: {
            baseURL: env.baseURL,
            args: playwrightArgs,
            cleanupMode: env.cleanupMode,
            preserveRunId: env.preserveRunId || undefined
        }
    })
}

async function resetPlaywrightArtifacts() {
    if (!cleanupEnabled) return
    await fs.rm(testResultsDir, { recursive: true, force: true })
    await fs.rm(playwrightReportDir, { recursive: true, force: true })
}

async function releaseRunLock() {
    if (!runLockLease) return
    const lease = runLockLease
    runLockLease = null
    await releaseE2eRunLock(lease)
}

async function isServerReachable() {
    try {
        const response = await fetch(pingUrl, {
            method: 'GET'
        })
        return response.ok
    } catch {
        return false
    }
}

async function waitForServerReady(timeoutMs) {
    const deadline = Date.now() + timeoutMs

    while (Date.now() < deadline) {
        if (await isServerReachable()) {
            return
        }

        await sleep(env.serverPollIntervalMs)
    }

    throw new Error(`E2E server did not become ready at ${pingUrl} within ${timeoutMs}ms`)
}

async function waitForServerStopped(timeoutMs) {
    const deadline = Date.now() + timeoutMs

    while (Date.now() < deadline) {
        if (!(await isServerReachable())) {
            return
        }

        await sleep(Math.min(env.serverPollIntervalMs, 250))
    }

    throw new Error(`E2E server at ${env.baseURL} did not stop within ${timeoutMs}ms`)
}

function terminateServerProcess(signal) {
    if (!serverProcess) {
        return
    }

    if (serverProcessDetached && process.platform !== 'win32' && Number.isInteger(serverProcess.pid) && serverProcess.pid > 0) {
        try {
            process.kill(-serverProcess.pid, signal)
        } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
                return
            }
            throw error
        }
        return
    }

    serverProcess.kill(signal)
}

async function startServerIfNeeded() {
    if (process.env.E2E_ALLOW_REUSE_SERVER === 'true' && fullResetEnabled) {
        throw new Error(
            'E2E_ALLOW_REUSE_SERVER=true is incompatible with E2E_FULL_RESET_MODE=strict. Set E2E_FULL_RESET_MODE=off only for manual debugging against an already running server.'
        )
    }

    if (await isServerReachable()) {
        if (process.env.E2E_ALLOW_REUSE_SERVER === 'true') {
            return false
        }

        throw new Error(
            `E2E base URL ${env.baseURL} is already serving requests. Stop the existing server or set E2E_ALLOW_REUSE_SERVER=true if you intentionally want to reuse it.`
        )
    }

    // Keep the server in an isolated process group even when this runner
    // borrows its parent's E2E run lock. The lock is shared; server ownership
    // is still local to this runner and must include pnpm's descendants.
    serverProcessDetached = process.platform !== 'win32'
    serverProcess = spawn('pnpm', ['start'], {
        cwd: repoRoot,
        env: baseCommandEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: serverProcessDetached
    })

    pipeChildStream(serverProcess.stdout, process.stdout)
    pipeChildStream(serverProcess.stderr, process.stderr)

    const earlyExit = new Promise((_, reject) => {
        serverProcess.once('exit', (code, signal) => {
            if (!runnerStopping) {
                reject(new Error(`E2E server exited before readiness (code=${code ?? 'null'}, signal=${signal ?? 'null'})`))
            }
        })
    })

    await Promise.race([waitForServerReady(env.serverReadyTimeoutMs), earlyExit])
    return true
}

async function runFullReset(reason) {
    if (!fullResetEnabled || !cleanupEnabled) {
        return null
    }

    return fullResetE2eProject({ dryRun: false, quiet: false, reason })
}

async function stopServerIfOwned() {
    if (!serverProcess) {
        return
    }

    runnerStopping = true

    let exited = serverProcess.exitCode !== null || serverProcess.signalCode !== null
    const exitPromise = new Promise((resolve) => {
        if (exited) {
            resolve()
            return
        }
        serverProcess.once('exit', () => {
            exited = true
            resolve()
        })
    })
    const waitForExit = (timeoutMs) =>
        new Promise((resolve) => {
            if (exited) {
                resolve(true)
                return
            }
            const timeout = setTimeout(() => resolve(false), timeoutMs)
            exitPromise.then(() => {
                clearTimeout(timeout)
                resolve(true)
            })
        })

    terminateServerProcess('SIGTERM')

    let serverStopped = false
    try {
        await waitForServerStopped(15_000)
        serverStopped = true
    } catch {
        terminateServerProcess('SIGKILL')
        await waitForServerStopped(env.serverStopTimeoutMs)
        serverStopped = true
    }

    if (serverStopped && !exited) {
        terminateServerProcess('SIGKILL')
    }
    if (!(await waitForExit(15_000))) {
        terminateServerProcess('SIGKILL')
        if (!(await waitForExit(15_000))) {
            throw new Error('E2E server process did not exit after SIGKILL')
        }
    }

    serverProcess = null
    serverProcessDetached = false
}

async function runPlaywrightTests(args) {
    const child = spawn('pnpm', ['exec', 'playwright', 'test', '-c', 'tools/testing/e2e/playwright.config.mjs', ...args], {
        cwd: repoRoot,
        env: {
            ...baseCommandEnv,
            E2E_MANAGED_BACKEND_RESTART_URL: managedBackendRestartControl?.url ?? '',
            E2E_MANAGED_BACKEND_RESTART_TOKEN: managedBackendRestartControl?.token ?? ''
        },
        stdio: 'inherit'
    })

    return new Promise((resolve, reject) => {
        child.once('exit', (code, signal) => {
            if (signal) {
                reject(new Error(`Playwright test process exited with signal ${signal}`))
                return
            }

            resolve(code ?? 1)
        })
        child.once('error', reject)
    })
}

async function finalizeAndExit(code) {
    if (!runLockLease) {
        process.exit(1)
    }

    let cleanupFailed = false
    let manifestCleanupError = null
    let fullResetError = null

    if (cleanupEnabled && !fullResetEnabled) {
        try {
            await cleanupE2eRun({ quiet: false })
        } catch (error) {
            manifestCleanupError = error
        }
    }

    if (managedBackendRestartControl) {
        const control = managedBackendRestartControl
        managedBackendRestartControl = null
        try {
            await control.close()
        } catch (error) {
            cleanupFailed = true
            console.error(`[e2e-runner] Failed to close managed backend restart control: ${toErrorMessage(error)}`)
        }
    }

    try {
        await stopServerIfOwned()
    } catch (error) {
        cleanupFailed = true
        console.error(`[e2e-runner] Failed to stop E2E server: ${toErrorMessage(error)}`)
    }

    try {
        await runFullReset('runner-finalize')
    } catch (error) {
        cleanupFailed = true
        fullResetError = error
        console.error(`[e2e-runner] Full reset failed: ${toErrorMessage(error)}`)
    }

    if (manifestCleanupError && (!fullResetEnabled || fullResetError)) {
        console.warn(`[e2e-runner] Manifest cleanup warning: ${toErrorMessage(manifestCleanupError)}`)
    }

    try {
        await releaseRunLock()
    } catch (error) {
        cleanupFailed = true
        console.error(`[e2e-runner] Failed to release E2E run lock: ${toErrorMessage(error)}`)
    }

    process.exit(code !== 0 || cleanupFailed ? 1 : 0)
}

async function main() {
    try {
        printRunnerSummary()

        if (playwrightArgs.includes('--no-deps')) {
            throw new Error(
                'Playwright --no-deps is disallowed for the E2E runner because it bypasses setup dependencies and teardown guarantees.'
            )
        }

        await acquireRunLock()
        await resetPlaywrightArtifacts()

        if (fullResetEnabled && (await isServerReachable())) {
            throw new Error(
                `E2E full reset requires ${env.baseURL} to be stopped before the suite starts. Stop the running server or set E2E_FULL_RESET_MODE=off only for manual debugging.`
            )
        }

        await runFullReset('runner-pre-start')
        const serverStartedByRunner = await startServerIfNeeded()
        if (requiresManagedBackendRestart && serverStartedByRunner) {
            managedBackendRestartControl = await startManagedBackendRestartControl(async () => {
                const previousPid = serverProcess?.pid
                if (!Number.isInteger(previousPid) || previousPid <= 0) {
                    throw new Error('The runner does not own a restartable E2E backend process')
                }

                await stopServerIfOwned()
                runnerStopping = false
                const restartedByRunner = await startServerIfNeeded()
                if (!restartedByRunner || !Number.isInteger(serverProcess?.pid) || serverProcess.pid === previousPid) {
                    throw new Error('The managed E2E backend did not restart as a new owned process')
                }
            })
        }
        const exitCode = await runPlaywrightTests(playwrightArgs)
        await finalizeAndExit(exitCode)
    } catch (error) {
        console.error(`[e2e-runner] ${toErrorMessage(error)}`)
        await finalizeAndExit(1)
    }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
        if (runnerStopping) {
            return
        }

        runnerStopping = true
        await finalizeAndExit(1)
    })
}

await main()
