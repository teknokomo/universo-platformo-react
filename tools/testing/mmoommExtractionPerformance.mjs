import { execFileSync, spawn } from 'node:child_process'
import { createWriteStream, realpathSync } from 'node:fs'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseIntegrationCommandArguments } from './mmoommCommandPolicy.mjs'
import { assertCleanWorktree, findDirtyWorktreeEntries, validateImmutableRevision } from './mmoommGitPreflight.mjs'
import {
    evaluateWarmCacheReuse,
    findUnusedWarmCacheMissAllowances,
    parsePnpmInstallCache,
    parseTurboLogCache,
    validateWarmCacheMissTarget
} from './mmoommExtractionCache.mjs'
import {
    SENSITIVE_ENV_PATTERN,
    createStreamingRedactor,
    sanitizeCommandText,
    sanitizeText,
    sensitiveEnvironmentSecrets
} from './redactSensitiveText.mjs'

export {
    evaluateWarmCacheReuse,
    findUnusedWarmCacheMissAllowances,
    parsePnpmInstallCache,
    parseTurboLogCache,
    validateWarmCacheMissTarget
} from './mmoommExtractionCache.mjs'
export { assertCleanWorktree, findDirtyWorktreeEntries, validateImmutableRevision }

export const REPORT_SCHEMA_VERSION = 1
export const ENVIRONMENT_NAMES = ['environment-1', 'environment-2']
export const REPOSITORY_NAMES = ['platformo', 'mmoomm', 'contracts']
export const FOCUSED_PACKAGES = [
    '@universo-react/playcanvas-host',
    '@universo-react/applications-backend',
    '@universo-react/apps-template-mui'
]
export const FOCUSED_FILTERS = FOCUSED_PACKAGES.map((name) => `...${name}`)

const VALUE_FLAGS = new Set(['--platformo', '--mmoomm', '--contracts', '--output', '--integration-command', '--allow-warm-cache-miss'])
const SAFE_ENV_KEYS = new Set(['PATH', 'NODE_ENV', 'CI', 'TZ', 'LANG', 'LC_ALL', 'NO_COLOR', 'FORCE_COLOR'])
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024

class MeasurementError extends Error {
    constructor(code, message) {
        super(message)
        this.name = 'MeasurementError'
        this.code = code
    }
}

export const parseIntegrationCommand = (value) => parseIntegrationCommandArguments(value)

export const parsePerformanceArguments = (args) => {
    const values = new Map()
    const warmCacheMissAllowlist = []
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index]
        if (argument === '--help' || argument === '-h') return { help: true }
        const equalsIndex = argument.indexOf('=')
        const flag = equalsIndex >= 0 ? argument.slice(0, equalsIndex) : argument
        if (!VALUE_FLAGS.has(flag)) throw new Error(`Unknown argument: ${argument}`)
        if (values.has(flag)) throw new Error(`Duplicate argument: ${flag}`)
        const value = equalsIndex >= 0 ? argument.slice(equalsIndex + 1) : args[++index]
        if (value === undefined || value === '' || value.startsWith('--')) {
            throw new Error(`${flag} requires a value`)
        }
        if (flag === '--allow-warm-cache-miss') {
            const target = validateWarmCacheMissTarget(value)
            if (warmCacheMissAllowlist.includes(target)) throw new Error(`Duplicate argument: ${flag}`)
            warmCacheMissAllowlist.push(target)
        } else {
            values.set(flag, value)
        }
    }
    for (const flag of VALUE_FLAGS) {
        if (flag !== '--allow-warm-cache-miss' && !values.has(flag)) throw new Error(`Missing required argument: ${flag}`)
    }
    return {
        platformo: path.resolve(values.get('--platformo')),
        mmoomm: path.resolve(values.get('--mmoomm')),
        contracts: path.resolve(values.get('--contracts')),
        output: path.resolve(values.get('--output')),
        integrationCommand: parseIntegrationCommand(values.get('--integration-command')),
        warmCacheMissAllowlist: warmCacheMissAllowlist.sort()
    }
}

const uniqueSorted = (values) => [...new Set(values)].sort()
const cacheStatus = (task) => {
    const status = task?.cache?.status ?? task?.cacheState
    return typeof status === 'string' ? status : 'unknown'
}

export const summarizeTurboDryRun = (document, options = {}) => {
    if (!document || typeof document !== 'object' || !Array.isArray(document.packages) || !Array.isArray(document.tasks)) {
        throw new Error('Turbo dry-run JSON must contain packages and tasks arrays')
    }
    const requestedFilters = options.filters ?? []
    const requiredPackages = options.requiredPackages ?? []
    const packageNames = document.packages.map((item) => (typeof item === 'string' ? item : item?.name))
    if (packageNames.some((name) => typeof name !== 'string' || name === '')) throw new Error('Turbo package entries must have names')
    const packages = uniqueSorted(packageNames)
    const taskIds = new Set()
    const tasks = document.tasks
        .map((task) => {
            if (
                typeof task?.taskId !== 'string' ||
                task.taskId === '' ||
                typeof task.task !== 'string' ||
                task.task === '' ||
                typeof task.package !== 'string' ||
                !packages.includes(task.package)
            ) {
                throw new Error('Turbo tasks must reference valid packages and include taskId, task and package')
            }
            if (taskIds.has(task.taskId)) throw new Error(`Duplicate Turbo taskId: ${task.taskId}`)
            taskIds.add(task.taskId)
            return { taskId: task.taskId, task: task.task, package: task.package, cacheStatus: cacheStatus(task) }
        })
        .sort((left, right) => left.taskId.localeCompare(right.taskId))
    const counts = { hit: 0, miss: 0, bypassed: 0, unknown: 0 }
    for (const task of tasks) {
        const status = task.cacheStatus === 'bypass' ? 'bypassed' : task.cacheStatus
        if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1
        else counts.unknown += 1
    }
    const missingPackages = requiredPackages.filter((name) => !packages.includes(name))
    return {
        packageCount: packages.length,
        taskCount: tasks.length,
        packages,
        tasks,
        cache: { ...counts, total: tasks.length },
        coverage: { requestedFilters: [...requestedFilters], requiredPackages: [...requiredPackages], missingPackages }
    }
}

const captureTail = (current, chunk) => {
    const combined = current + chunk
    return combined.length > MAX_CAPTURE_BYTES ? combined.slice(-MAX_CAPTURE_BYTES) : combined
}

const runProcess = (command, args, options) => {
    const replacements = options.replacements ?? []
    const secrets = options.secrets ?? []
    const startedAt = new Date().toISOString()
    const started = process.hrtime.bigint()
    return new Promise((resolve) => {
        const child = spawn(command, args, {
            cwd: options.cwd,
            env: options.env,
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe']
        })
        let stdout = ''
        let stderr = ''
        const redactor = createStreamingRedactor(replacements, secrets)
        let spawnError = null
        const stream = createWriteStream(options.logPath, { flags: options.append ? 'a' : 'wx', mode: 0o600 })
        stream.on('error', (error) => {
            spawnError ??= error
            child.kill('SIGTERM')
        })
        stream.on('drain', () => {
            child.stdout.resume()
            child.stderr.resume()
        })
        const write = (chunk, isError) => {
            const text = chunk.toString('utf8')
            if (isError) stderr = captureTail(stderr, text)
            else stdout = captureTail(stdout, text)
            const safe = redactor.write(chunk)
            if (safe && !stream.write(safe)) (isError ? child.stderr : child.stdout).pause()
        }
        child.stdout.on('data', (chunk) => write(chunk, false))
        child.stderr.on('data', (chunk) => write(chunk, true))
        child.on('error', (error) => {
            spawnError ??= error
        })
        child.on('close', (exitCode, signal) => {
            const tail = redactor.finish()
            if (tail) stream.write(tail)
            stream.end()
            const durationMs = Number(process.hrtime.bigint() - started) / 1000
            resolve({ exitCode, signal, durationMs, startedAt, finishedAt: new Date().toISOString(), stdout, stderr, spawnError })
        })
    })
}

const runMeasuredCommand = async (context, specification) => {
    const { id, environment, repository, phase, cacheState, command, args, cwd, env, coverage } = specification
    const relativeCwd = path.relative(context.output, cwd) || '.'
    const logPath = path.join('logs', environment, repository, `${phase}-${id}.log`)
    const absoluteLogPath = path.join(context.output, logPath)
    await mkdir(path.dirname(absoluteLogPath), { recursive: true })
    const log = createWriteStream(absoluteLogPath, { flags: 'wx', mode: 0o600 })
    log.write(
        `${JSON.stringify({
            command: sanitizeCommandText([command, ...args], context.replacements, context.secrets),
            cwd: relativeCwd,
            startedAt: new Date().toISOString()
        })}\n`
    )
    log.end()
    // The runner opens the same log in append mode after the metadata header is flushed.
    await new Promise((resolve, reject) => log.on('finish', resolve).on('error', reject))
    const result = await runProcess(command, args, {
        cwd,
        env,
        logPath: absoluteLogPath,
        replacements: context.replacements,
        secrets: context.secrets,
        append: true
    })
    let parsed
    let validationError = null
    if (specification.json && result.exitCode === 0 && !result.spawnError) {
        try {
            parsed = JSON.parse(result.stdout)
            const summary = summarizeTurboDryRun(parsed, {
                filters: coverage?.filters,
                requiredPackages: coverage?.requiredPackages
            })
            if (summary.taskCount === 0 || summary.coverage.missingPackages.length > 0) {
                throw new Error(`Turbo coverage is incomplete: ${summary.coverage.missingPackages.join(', ') || 'no tasks'}`)
            }
            result.coverage = summary
        } catch (error) {
            validationError = error.message
        }
    }
    const observedCache =
        id === 'install'
            ? parsePnpmInstallCache(`${result.stdout}\n${result.stderr}`)
            : args.includes('turbo')
            ? parseTurboLogCache(`${result.stdout}\n${result.stderr}`)
            : { source: 'not-applicable', status: 'not-applicable' }
    const cacheValidation = evaluateWarmCacheReuse({
        cacheState,
        id,
        repository,
        environment,
        args,
        observedCache,
        expectedCacheTasks: specification.expectedCacheTasks,
        allowlist: context.warmCacheMissAllowlist
    })
    if (cacheValidation.status === 'failed') {
        validationError ??= `Warm cache reuse validation failed: ${cacheValidation.failures.join('; ')}`
    }
    for (const target of cacheValidation.allowedMisses) context.usedWarmCacheMisses.add(`${environment}/${target}`)
    const status = result.spawnError || result.signal || result.exitCode !== 0 || validationError ? 'failed' : 'passed'
    const record = {
        id: `${environment}/${repository}/${phase}/${id}`,
        environment,
        repository,
        phase,
        cacheState,
        command: sanitizeCommandText([command, ...args], context.replacements, context.secrets),
        cwd: relativeCwd,
        logPath,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
        durationMs: Math.round(result.durationMs),
        exitCode: result.exitCode,
        signal: result.signal,
        status,
        revisions: context.revisions,
        node: context.versions.node,
        pnpm: context.versions.pnpm,
        observedCache,
        cacheValidation
    }
    if (id === 'verify-revision') record.observedRevision = result.stdout.trim()
    if (result.coverage) record.coverage = result.coverage
    if (validationError) record.error = sanitizeText(validationError, context.replacements, context.secrets)
    if (result.spawnError) record.error = sanitizeText(result.spawnError.message, context.replacements, context.secrets)
    context.commands.push(record)
    return record
}

const git = (repo, args) =>
    execFileSync('git', args, {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' }
    })

const inspectSource = (repository, sourcePath) => {
    let root
    try {
        root = realpathSync(sourcePath)
    } catch {
        throw new MeasurementError('SOURCE_PATH_INVALID', `${repository} repository path does not exist`)
    }
    const topLevel = git(root, ['rev-parse', '--show-toplevel']).trim()
    if (realpathSync(topLevel) !== root) throw new MeasurementError('SOURCE_NOT_REPOSITORY_ROOT', `${repository} must be a repository root`)
    try {
        assertCleanWorktree(git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']), repository)
    } catch (error) {
        throw new MeasurementError('DIRTY_WORKTREE', error.message)
    }
    const revision = validateImmutableRevision(git(root, ['rev-parse', 'HEAD^{commit}']).trim(), `${repository} revision`)
    if (git(root, ['cat-file', '-t', revision]).trim() !== 'commit') {
        throw new MeasurementError('REVISION_NOT_COMMIT', `${repository} revision is not a commit object`)
    }
    return { repository, revision, sourcePath: root }
}

const resolveProspectivePath = (value) => {
    const missing = []
    let current = value
    while (path.dirname(current) !== current) {
        try {
            return path.join(realpathSync(current), ...missing.reverse())
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error
            missing.push(path.basename(current))
            current = path.dirname(current)
        }
    }
    return realpathSync(current)
}

const prepareOutput = async (output) => {
    let exists = true
    try {
        const existing = await lstat(output)
        if (!existing.isDirectory() || existing.isSymbolicLink())
            throw new MeasurementError('OUTPUT_INVALID', '--output must be a real directory')
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error
        exists = false
    }
    if (!exists) await mkdir(output, { recursive: false, mode: 0o700 })
    if ((await readdir(output)).length > 0) throw new MeasurementError('OUTPUT_NOT_EMPTY', '--output must be empty')
    return output
}

const createEnvironment = async (output, name) => {
    const root = path.join(output, 'environments', name)
    const directories = {
        root,
        platformo: path.join(root, 'platformo'),
        mmoomm: path.join(root, 'mmoomm'),
        contracts: path.join(root, 'contracts'),
        pnpmStore: path.join(root, 'cache', 'pnpm-store'),
        xdgCache: path.join(root, 'cache', 'xdg'),
        turboCache: path.join(root, 'cache', 'turbo'),
        home: path.join(root, 'home')
    }
    await mkdir(directories.root, { recursive: true })
    await mkdir(directories.home, { recursive: true })
    await mkdir(directories.xdgCache, { recursive: true })
    return directories
}

const environmentVariables = (directories) => {
    const env = {}
    for (const [key, value] of Object.entries(process.env)) {
        if (SAFE_ENV_KEYS.has(key) && !SENSITIVE_ENV_PATTERN.test(key)) env[key] = value
    }
    return {
        ...env,
        HOME: directories.home,
        XDG_CACHE_HOME: path.join(directories.xdgCache, 'cache'),
        XDG_CONFIG_HOME: path.join(directories.xdgCache, 'config'),
        XDG_DATA_HOME: path.join(directories.xdgCache, 'data'),
        XDG_STATE_HOME: path.join(directories.xdgCache, 'state'),
        PNPM_HOME: path.join(directories.home, 'pnpm'),
        PNPM_STORE_DIR: directories.pnpmStore,
        TURBO_CACHE_DIR: directories.turboCache,
        HUSKY: '0',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: os.devNull
    }
}

const cloneRepositories = async (context, sources, directories) => {
    for (const source of sources) {
        const destination = directories[source.repository]
        const clone = await runMeasuredCommand(context, {
            id: 'clone',
            environment: directories.name,
            repository: source.repository,
            phase: 'setup',
            cacheState: 'not-applicable',
            command: 'git',
            args: ['clone', '--no-hardlinks', '--no-checkout', source.sourcePath, destination],
            cwd: directories.root,
            env: context.baseEnv
        })
        if (clone.status === 'passed') {
            await runMeasuredCommand(context, {
                id: 'checkout',
                environment: directories.name,
                repository: source.repository,
                phase: 'setup',
                cacheState: 'not-applicable',
                command: 'git',
                args: ['checkout', '--detach', source.revision],
                cwd: destination,
                env: context.baseEnv
            })
            const verified = await runMeasuredCommand(context, {
                id: 'verify-revision',
                environment: directories.name,
                repository: source.repository,
                phase: 'setup',
                cacheState: 'not-applicable',
                command: 'git',
                args: ['rev-parse', '--verify', 'HEAD^{commit}'],
                cwd: destination,
                env: context.baseEnv
            })
            if (verified.observedRevision !== source.revision) {
                verified.status = 'failed'
                verified.error = 'Cloned revision does not match the recorded immutable source revision'
            }
        }
    }
}

const pnpm = (args, cacheState) => ({ command: 'pnpm', args, cacheState })
const install = (cacheState) => pnpm(['install', '--frozen-lockfile', '--store-dir', '{store}', '--reporter=append-only'], cacheState)
export const buildTurboArgs = (task, { cacheState, focused = false, json = false } = {}) => {
    const tasks = Array.isArray(task) ? task : [task]
    const args = ['exec', 'turbo', 'run', ...tasks, '--cache-dir', '{turbo}']
    if (focused) args.push(...FOCUSED_FILTERS.map((filter) => `--filter=${filter}`), '--fail-if-no-match')
    if (json) args.push('--dry=json')
    if (cacheState === 'cold') args.push('--force')
    return args
}
const turbo = (task, cacheState, focused = false, json = false) => ({
    command: 'pnpm',
    args: buildTurboArgs(task, { cacheState, focused, json }),
    cacheState,
    json,
    focused
})

const runRepositoryPhase = async (context, directories, phase) => {
    const cacheState = phase
    const env = context.baseEnv
    const common = { environment: directories.name, phase, cacheState, env }
    for (const repository of ['contracts', 'mmoomm', 'platformo']) {
        const cwd = directories[repository]
        const store = directories.pnpmStore
        const installSpec = install(cacheState)
        await runMeasuredCommand(context, {
            ...common,
            ...installSpec,
            id: 'install',
            repository,
            cwd,
            args: installSpec.args.map((argument) => argument.replace('{store}', store))
        })
    }
    await runMeasuredCommand(context, {
        ...common,
        id: 'check',
        repository: 'contracts',
        cwd: directories.contracts,
        ...pnpm(['check'], cacheState)
    })
    await runMeasuredCommand(context, {
        ...common,
        id: 'build',
        repository: 'mmoomm',
        cwd: directories.mmoomm,
        ...pnpm(['build'], cacheState)
    })
    await runMeasuredCommand(context, {
        ...common,
        id: 'focused-tests',
        repository: 'mmoomm',
        cwd: directories.mmoomm,
        ...pnpm(['test:fast'], cacheState)
    })
    const full = turbo(['build', 'test'], cacheState, false, true)
    const fullRecord = await runMeasuredCommand(context, {
        ...common,
        id: 'dry-run-full',
        repository: 'platformo',
        cwd: directories.platformo,
        ...full,
        args: full.args.map((argument) => argument.replace('{turbo}', directories.turboCache)),
        coverage: { filters: [], requiredPackages: [] }
    })
    const buildPlan = turbo('build', cacheState, false, true)
    const buildPlanRecord = await runMeasuredCommand(context, {
        ...common,
        id: 'dry-run-build',
        repository: 'platformo',
        cwd: directories.platformo,
        ...buildPlan,
        args: buildPlan.args.map((argument) => argument.replace('{turbo}', directories.turboCache)),
        coverage: { filters: [], requiredPackages: [] }
    })
    const build = turbo('build', cacheState)
    await runMeasuredCommand(context, {
        ...common,
        id: 'build-full',
        repository: 'platformo',
        cwd: directories.platformo,
        ...build,
        args: build.args.map((argument) => argument.replace('{turbo}', directories.turboCache)),
        expectedCacheTasks: buildPlanRecord.coverage?.tasks
    })
    const focused = turbo(['build', 'test'], cacheState, true, true)
    const focusedRecord = await runMeasuredCommand(context, {
        ...common,
        id: 'dry-run-focused',
        repository: 'platformo',
        cwd: directories.platformo,
        ...focused,
        args: focused.args.map((argument) => argument.replace('{turbo}', directories.turboCache)),
        coverage: { filters: FOCUSED_FILTERS, requiredPackages: FOCUSED_PACKAGES }
    })
    if (fullRecord.coverage && focusedRecord.coverage) {
        const outsideFull = focusedRecord.coverage.packages.filter((name) => !fullRecord.coverage.packages.includes(name))
        if (outsideFull.length > 0) {
            focusedRecord.status = 'failed'
            focusedRecord.error = `Focused coverage contains packages outside full coverage: ${outsideFull.join(', ')}`
        }
        focusedRecord.coverage.subsetOfFull = outsideFull.length === 0
    }
    const testPlan = turbo('test', cacheState, true, true)
    const testPlanRecord = await runMeasuredCommand(context, {
        ...common,
        id: 'dry-run-tests',
        repository: 'platformo',
        cwd: directories.platformo,
        ...testPlan,
        args: testPlan.args.map((argument) => argument.replace('{turbo}', directories.turboCache)),
        coverage: { filters: FOCUSED_FILTERS, requiredPackages: FOCUSED_PACKAGES }
    })
    const tests = turbo('test', cacheState, true)
    await runMeasuredCommand(context, {
        ...common,
        id: 'focused-tests',
        repository: 'platformo',
        cwd: directories.platformo,
        ...tests,
        args: tests.args.map((argument) => argument.replace('{turbo}', directories.turboCache)),
        expectedCacheTasks: testPlanRecord.coverage?.tasks
    })
}

const runIntegrationMeasurement = async (context, directories) => {
    const integration = await runMeasuredCommand(context, {
        environment: directories.name,
        phase: 'warm',
        cacheState: 'warm',
        id: 'integration',
        repository: 'platformo',
        cwd: directories.platformo,
        command: context.integrationCommand[0],
        args: context.integrationCommand.slice(1),
        env: { ...context.baseEnv, MMOOMM_PRODUCT_REPO_PATH: directories.mmoomm }
    })
    if (integration.status !== 'passed') integration.integrationMeasurement = 'failed'
}

const ensureRequiredMeasurements = (commands) => {
    const byId = new Map(commands.map((command) => [command.id, command]))
    const require = (environment, repository, phase, id) => {
        const fullId = `${environment}/${repository}/${phase}/${id}`
        if (!byId.has(fullId)) {
            commands.push({
                id: fullId,
                environment,
                repository,
                phase,
                status: 'blocked',
                command: null,
                cwd: null,
                startedAt: null,
                finishedAt: null,
                exitCode: null,
                durationMs: 0,
                logPath: null,
                revisions: {},
                node: null,
                pnpm: null,
                cacheState: phase === 'setup' ? 'not-applicable' : phase,
                error: 'Required measurement was not recorded'
            })
        }
    }
    for (const environment of ENVIRONMENT_NAMES) {
        for (const repository of REPOSITORY_NAMES) {
            for (const id of ['clone', 'checkout', 'verify-revision']) require(environment, repository, 'setup', id)
        }
        for (const phase of ['cold', 'warm']) {
            for (const repository of REPOSITORY_NAMES) require(environment, repository, phase, 'install')
            require(environment, 'contracts', phase, 'check')
            require(environment, 'mmoomm', phase, 'build')
            require(environment, 'mmoomm', phase, 'focused-tests')
            require(environment, 'platformo', phase, 'dry-run-full')
            require(environment, 'platformo', phase, 'dry-run-build')
            require(environment, 'platformo', phase, 'build-full')
            require(environment, 'platformo', phase, 'dry-run-focused')
            require(environment, 'platformo', phase, 'dry-run-tests')
            require(environment, 'platformo', phase, 'focused-tests')
        }
        require(environment, 'platformo', 'warm', 'integration')
    }
    const integration = commands.filter((command) => command.id.endsWith('/integration'))
    if (integration.length !== 2 || integration.some((command) => command.status !== 'passed')) {
        for (const command of integration) {
            if (command.status === 'passed') command.status = 'blocked'
            command.integrationMeasurement = command.status
        }
    } else {
        for (const command of integration) command.integrationMeasurement = 'passed'
    }
}

const assertWarmCacheMissAllowancesUsed = (context, environment) => {
    const unused = findUnusedWarmCacheMissAllowances(context.warmCacheMissAllowlist, environment, context.usedWarmCacheMisses)
    if (unused.length > 0) {
        throw new MeasurementError('UNUSED_WARM_CACHE_MISS_ALLOWLIST', `Warm cache-miss allowances were not needed: ${unused.join(', ')}`)
    }
}

const runMeasurement = async (options) => {
    const resolvedOutput = resolveProspectivePath(options.output)
    const sourceRoots = REPOSITORY_NAMES.map((repository) => realpathSync(options[repository]))
    if (new Set(sourceRoots).size !== REPOSITORY_NAMES.length) {
        throw new MeasurementError(
            'SOURCE_REPOSITORIES_NOT_DISTINCT',
            '--platformo, --mmoomm and --contracts must be distinct repositories'
        )
    }
    if (sourceRoots.some((source) => isInside(source, resolvedOutput) || isInside(resolvedOutput, source))) {
        throw new MeasurementError('OUTPUT_OVERLAPS_SOURCE', '--output must be outside all source repositories')
    }
    const output = await prepareOutput(resolvedOutput)
    const startedAt = new Date().toISOString()
    const replacements = [
        ...REPOSITORY_NAMES.flatMap((repository, index) => [
            [options[repository], `<${repository}-source>`],
            [sourceRoots[index], `<${repository}-source>`]
        ]),
        [options.output, '<output>'],
        [output, '<output>']
    ]
    const secrets = sensitiveEnvironmentSecrets()
    const report = {
        schemaVersion: REPORT_SCHEMA_VERSION,
        reportType: 'mmoomm-extraction-performance',
        requirementIds: ['RQ-01', 'RQ-06'],
        measurementProfile: {
            environments: ENVIRONMENT_NAMES.length,
            coldRepetitions: 1,
            warmRepetitions: 1,
            integrationRunsPerEnvironment: 1,
            execution: 'sequential'
        },
        startedAt,
        finishedAt: null,
        status: 'blocked',
        revisions: {},
        versions: {},
        integrationCommand: sanitizeCommandText(options.integrationCommand, replacements, secrets),
        warmCacheMissAllowlist: [...options.warmCacheMissAllowlist],
        environments: [],
        commands: [],
        limitations: [
            'Full cold/warm measurements are opt-in and are not run by unit tests.',
            'Warm installs/builds/tests fail unless pnpm/Turbo output proves cache reuse; exact cache misses require --allow-warm-cache-miss and unused allowances fail the run.',
            'Turbo tasks marked cache: false are accepted only when the matching warm dry-run reports bypass, or an exact task allowance is supplied.',
            'Contracts check and integration are not Turbo cache phases and are recorded as not-applicable.',
            'Child commands inherit only allowlisted non-sensitive environment variables; integration wrappers must load dedicated test configuration themselves.'
        ]
    }
    try {
        const sources = REPOSITORY_NAMES.map((repository) => inspectSource(repository, options[repository]))
        for (const source of sources) report.revisions[source.repository] = source.revision
        report.versions.node = execFileSync(process.execPath, ['--version'], { encoding: 'utf8' }).trim()
        report.versions.pnpm = execFileSync('pnpm', ['--version'], { encoding: 'utf8' }).trim()
        for (const source of sources) {
            const current = inspectSource(source.repository, source.sourcePath)
            if (current.revision !== source.revision)
                throw new MeasurementError('SOURCE_REVISION_CHANGED', `${source.repository} changed during preflight`)
        }
        for (const name of ENVIRONMENT_NAMES) {
            const directories = { ...(await createEnvironment(output, name)), name }
            const baseEnv = environmentVariables(directories)
            report.environments.push({
                name,
                repositories: Object.fromEntries(
                    REPOSITORY_NAMES.map((repository) => [repository, path.posix.join('environments', name, repository)])
                ),
                caches: {
                    pnpmStore: path.posix.join('environments', name, 'cache', 'pnpm-store'),
                    xdg: path.posix.join('environments', name, 'cache', 'xdg'),
                    turbo: path.posix.join('environments', name, 'cache', 'turbo')
                }
            })
            const context = {
                output,
                replacements,
                secrets,
                revisions: report.revisions,
                versions: report.versions,
                integrationCommand: options.integrationCommand,
                commands: report.commands,
                baseEnv,
                warmCacheMissAllowlist: options.warmCacheMissAllowlist,
                usedWarmCacheMisses: new Set()
            }
            await cloneRepositories(context, sources, directories)
            await runRepositoryPhase(context, directories, 'cold')
            await runRepositoryPhase(context, directories, 'warm')
            await runIntegrationMeasurement(context, directories)
            assertWarmCacheMissAllowancesUsed(context, name)
        }
        for (const source of sources) {
            const current = inspectSource(source.repository, source.sourcePath)
            if (current.revision !== source.revision)
                throw new MeasurementError('SOURCE_REVISION_CHANGED', `${source.repository} changed during measurement`)
        }
    } catch (error) {
        report.error = {
            code: error?.code ?? 'MEASUREMENT_FAILED',
            message: sanitizeText(error?.message ?? String(error), replacements, secrets)
        }
        await writeFile(path.join(output, 'preflight-error.log'), `${report.error.message}\n`, { mode: 0o600 })
    }
    ensureRequiredMeasurements(report.commands)
    report.status = report.commands.some((command) => command.status === 'blocked')
        ? 'blocked'
        : report.error || report.commands.some((command) => command.status === 'failed')
        ? 'failed'
        : 'passed'
    report.finishedAt = new Date().toISOString()
    const suffix = report.startedAt.replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z')
    const reportPath = path.join(output, `mmoomm-extraction-performance-v${REPORT_SCHEMA_VERSION}-${suffix}.json`)
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
    return { report, reportPath }
}

const isInside = (parent, candidate) => {
    const relative = path.relative(parent, candidate)
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

const usage = `Usage: node tools/testing/mmoommExtractionPerformance.mjs \\
  --platformo <repository> --mmoomm <repository> --contracts <repository> \\
  --output <empty-directory> --integration-command '<JSON argument array>' \\
  [--allow-warm-cache-miss <repository/install|repository/package#task>]

Runs two isolated cold/warm measurements sequentially. Warm install/build/test
phases require cache-reuse evidence from pnpm/Turbo output. The repeatable allowance
names one exact legitimate miss (optionally prefixed with environment-1/ or
environment-2/); wildcards and unused allowances are rejected. The integration
command is never interpreted by a shell. Source repositories must be clean and
their HEADs must resolve to commit objects. Reports and logs are written only to
--output.`

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        const options = parsePerformanceArguments(process.argv.slice(2))
        if (options.help) {
            process.stdout.write(`${usage}\n`)
        } else {
            const { report, reportPath } = await runMeasurement(options)
            process.stdout.write(`${JSON.stringify({ status: report.status, reportPath: path.relative(options.output, reportPath) })}\n`)
            process.exitCode = report.status === 'passed' ? 0 : 1
        }
    } catch (error) {
        process.stderr.write(`${error?.message ?? String(error)}\n`)
        process.exitCode = 1
    }
}
