import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, createWriteStream, realpathSync } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { finished } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { parseIntegrationCommandArguments } from './mmoommCommandPolicy.mjs'
import { assertCleanWorktree, findDirtyWorktreeEntries, validateImmutableRevision } from './mmoommGitPreflight.mjs'
import { createStreamingSanitizer, sanitizeCommandText, sanitizeText, sensitiveEnvironmentSecrets } from './redactSensitiveText.mjs'

export const REPORT_SCHEMA_VERSION = 1
export const EVIDENCE_SCHEMA_VERSION = 1
export const REPOSITORY_NAMES = ['platformo', 'mmoomm', 'contracts']
export const EVIDENCE_RELATIVE_PATH = path.posix.join('evidence', 'integration-evidence.json')
export const FIXTURE_RELATIVE_DIRECTORY = 'fixture'
export { assertCleanWorktree, findDirtyWorktreeEntries, validateImmutableRevision }

const VALUE_FLAGS = [
    '--platformo',
    '--mmoomm',
    '--contracts',
    '--platformo-revision',
    '--mmoomm-revision',
    '--contracts-revision',
    '--fixture',
    '--output',
    '--preserve-run-id',
    '--integration-command'
]
const MAX_EVIDENCE_BYTES = 4 * 1024 * 1024
const GIT_TIMEOUT_MS = 120_000
const DESTRUCTIVE_PATTERNS = [
    {
        reason: 'nuke script or command',
        pattern: /\b(?:supabase(?::[a-z0-9_-]+)*:nuke|(?:test:)?e2e:reset|start:allclean|clean:all|nuke)\b/iu
    },
    { reason: 'git reset or clean', pattern: /\bgit\s+(?:reset|clean)\b/iu },
    { reason: 'Supabase reset', pattern: /\bsupabase\s+(?:db\s+reset|start\s+--reset)\b/iu },
    { reason: 'full or database reset', pattern: /\b(?:full|database|db)[-_ ]reset\b/iu },
    { reason: 'reset flag', pattern: /(?:^|\s)--(?:reset|hard-reset|full-reset|db-reset|nuke)(?:=|\s|$)/iu },
    { reason: 'forced database reset', pattern: /_FORCE_DATABASE_RESET\s*=\s*(?:true|1)\b/iu },
    { reason: 'enabled full reset', pattern: /E2E_FULL_RESET_MODE\s*=\s*(?!off\b)[a-z_-]+/iu },
    { reason: 'destructive SQL reset', pattern: /\b(?:drop\s+(?:database|schema)|truncate\s+table|delete\s+from)\b/iu },
    { reason: 'recursive forced removal', pattern: /\brm\s+(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive)\b/iu }
]

const fail = (field, message) => {
    throw new Error(`Invalid MMOOMM rollback ${field}: ${message}`)
}

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const resolveLocalPath = (value, label, { requireAbsolute = false } = {}) => {
    if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) {
        throw new Error(`${label} must be a non-empty local path without NUL bytes`)
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(value) || /^git@/iu.test(value) || /^[a-z]:[\\/]/iu.test(value)) {
        throw new Error(`${label} must be a local filesystem path`)
    }
    const resolved = path.resolve(value)
    if (requireAbsolute && !path.isAbsolute(value)) throw new Error(`${label} must be an absolute local path`)
    return resolved
}

export const validatePreserveRunId = (value) => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value)) {
        throw new Error(
            '--preserve-run-id must contain 1-128 letters, digits, dots, underscores or hyphens and start with a letter or digit'
        )
    }
    return value
}

export const validateSha256 = (value, label = 'SHA-256') => {
    if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value)) fail(label, 'expected 64 lowercase hexadecimal characters')
    return value
}

export const findDestructiveCommandSemantics = (command) => {
    if (!Array.isArray(command) || command.length === 0 || command.some((argument) => typeof argument !== 'string')) return []
    const joined = command.join(' ')
    return DESTRUCTIVE_PATTERNS.filter(({ pattern }) => pattern.test(joined)).map(({ reason }) => reason)
}

export const parseIntegrationCommand = (value) => {
    const command = parseIntegrationCommandArguments(value)
    const destructive = findDestructiveCommandSemantics(command)
    if (destructive.length > 0) throw new Error(`--integration-command contains forbidden destructive semantics: ${destructive.join(', ')}`)
    return command
}

export const normalizeRollbackOptions = (options) => {
    if (!isRecord(options)) throw new Error('Rollback options must be an object')
    return {
        platformo: resolveLocalPath(options.platformo, '--platformo'),
        mmoomm: resolveLocalPath(options.mmoomm, '--mmoomm'),
        contracts: resolveLocalPath(options.contracts, '--contracts'),
        platformoRevision: validateImmutableRevision(options.platformoRevision, '--platformo-revision'),
        mmoommRevision: validateImmutableRevision(options.mmoommRevision, '--mmoomm-revision'),
        contractsRevision: validateImmutableRevision(options.contractsRevision, '--contracts-revision'),
        fixture: resolveLocalPath(options.fixture, '--fixture'),
        output: resolveLocalPath(options.output, '--output', { requireAbsolute: true }),
        preserveRunId: validatePreserveRunId(options.preserveRunId),
        integrationCommand:
            typeof options.integrationCommand === 'string'
                ? parseIntegrationCommand(options.integrationCommand)
                : parseIntegrationCommand(JSON.stringify(options.integrationCommand))
    }
}

export const parseRollbackArguments = (args) => {
    const values = new Map()
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index]
        if (argument === '--help' || argument === '-h') return { help: true }
        const equalsIndex = argument.indexOf('=')
        const flag = equalsIndex >= 0 ? argument.slice(0, equalsIndex) : argument
        if (!VALUE_FLAGS.includes(flag)) throw new Error(`Unknown argument: ${argument}`)
        if (values.has(flag)) throw new Error(`Duplicate argument: ${flag}`)
        const value = equalsIndex >= 0 ? argument.slice(equalsIndex + 1) : args[++index]
        if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${flag} requires a value`)
        values.set(flag, value)
    }
    for (const flag of VALUE_FLAGS) {
        if (!values.has(flag)) throw new Error(`Missing required argument: ${flag}`)
    }
    return normalizeRollbackOptions({
        platformo: values.get('--platformo'),
        mmoomm: values.get('--mmoomm'),
        contracts: values.get('--contracts'),
        platformoRevision: values.get('--platformo-revision'),
        mmoommRevision: values.get('--mmoomm-revision'),
        contractsRevision: values.get('--contracts-revision'),
        fixture: values.get('--fixture'),
        output: values.get('--output'),
        preserveRunId: values.get('--preserve-run-id'),
        integrationCommand: values.get('--integration-command')
    })
}

export const compareSourceFingerprints = (before, after) => {
    if (!isRecord(before) || !isRecord(after))
        return { matches: false, differences: [{ repository: '*', before: before ?? null, after: after ?? null }] }
    const repositories = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    const differences = repositories
        .filter((repository) => !isDeepStrictEqual(before[repository], after[repository]))
        .map((repository) => ({ repository, before: before[repository] ?? null, after: after[repository] ?? null }))
    return { matches: differences.length === 0, differences }
}

export const assertSourceFingerprintsMatch = (before, after) => {
    const comparison = compareSourceFingerprints(before, after)
    if (!comparison.matches) {
        throw new Error(
            `Source fingerprint drift detected: ${comparison.differences.map((difference) => difference.repository).join(', ')}`
        )
    }
    return comparison
}

const sentinelArray = (value, field) => {
    if (!Array.isArray(value) || value.length === 0) fail(field, 'expected a non-empty array of command-provided sentinel identifiers')
    if (value.some((entry) => typeof entry !== 'string' || entry.trim() === ''))
        fail(field, 'sentinel identifiers must be non-empty strings')
    if (new Set(value).size !== value.length) fail(field, 'sentinel identifiers must be unique')
    return value
}

const validateFingerprintMap = (fingerprints, field) => {
    if (!isRecord(fingerprints)) fail(field, 'expected an object')
    const keys = Object.keys(fingerprints).sort()
    if (!isDeepStrictEqual(keys, [...REPOSITORY_NAMES].sort())) fail(field, `expected exactly ${REPOSITORY_NAMES.join(', ')} repositories`)
    for (const repository of REPOSITORY_NAMES) {
        const fingerprint = fingerprints[repository]
        if (!isRecord(fingerprint)) fail(`${field}.${repository}`, 'expected an object')
        validateImmutableRevision(fingerprint.revision, `${field}.${repository}.revision`)
        if (typeof fingerprint.trackedTreeHash !== 'string' || !/^[0-9a-f]{40}$/u.test(fingerprint.trackedTreeHash)) {
            fail(`${field}.${repository}.trackedTreeHash`, 'expected a 40-character lowercase Git tree SHA')
        }
        if (fingerprint.dirtyStatus !== 'clean')
            fail(`${field}.${repository}.dirtyStatus`, 'rollback proof requires a clean source worktree')
        validateSha256(fingerprint.dirtyStatusSha256, `${field}.${repository}.dirtyStatusSha256`)
        if (!Array.isArray(fingerprint.dirtyEntries) || fingerprint.dirtyEntries.length !== 0) {
            fail(`${field}.${repository}.dirtyEntries`, 'rollback proof requires no dirty or untracked entries')
        }
    }
    return fingerprints
}

export const validateIntegrationEvidence = (input, expected) => {
    if (!isRecord(input)) fail('evidence', 'expected an object')
    if (input.schemaVersion !== EVIDENCE_SCHEMA_VERSION) fail('evidence.schemaVersion', `expected ${EVIDENCE_SCHEMA_VERSION}`)
    if (input.status !== 'passed') fail('evidence.status', "expected 'passed'")
    const fixtureSha256 = validateSha256(input.fixtureSha256, 'evidence.fixtureSha256')
    const expectedFixtureSha256 = validateSha256(expected?.fixtureSha256, 'expected.fixtureSha256')
    if (fixtureSha256 !== expectedFixtureSha256) fail('evidence.fixtureSha256', 'does not match the original fixture')
    const expectedFingerprints = validateFingerprintMap(expected?.sourceFingerprints, 'expected.sourceFingerprints')
    const sourceFingerprints = validateFingerprintMap(input.sourceFingerprints, 'evidence.sourceFingerprints')
    if (!isDeepStrictEqual(sourceFingerprints, expectedFingerprints)) fail('evidence.sourceFingerprints', 'does not match the before-state')
    if (!isRecord(input.dataSentinels)) fail('evidence.dataSentinels', 'expected an object')
    const dataSentinels = {}
    for (const category of ['rows', 'metahubs', 'applications']) {
        const proof = input.dataSentinels[category]
        if (!isRecord(proof)) fail(`evidence.dataSentinels.${category}`, 'expected before and after arrays')
        const before = sentinelArray(proof.before, `evidence.dataSentinels.${category}.before`)
        const after = sentinelArray(proof.after, `evidence.dataSentinels.${category}.after`)
        if (!isDeepStrictEqual(before, after))
            fail(`evidence.dataSentinels.${category}`, 'pre-existing sentinels did not survive unchanged')
        dataSentinels[category] = { before, after }
    }
    return { schemaVersion: EVIDENCE_SCHEMA_VERSION, status: 'passed', fixtureSha256, sourceFingerprints, dataSentinels }
}

const LOCAL_DATABASE_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

const assertLocalDatabaseEndpoints = (environment) => {
    for (const key of ['SUPABASE_URL', 'POSTGRES_URL', 'DATABASE_URL']) {
        const value = environment[key]
        if (!value) continue
        let endpoint
        try {
            endpoint = new URL(value)
        } catch {
            throw new Error(`${key} must be a valid loopback URL for the dedicated local E2E Supabase profile`)
        }
        if (!LOCAL_DATABASE_HOSTNAMES.has(endpoint.hostname)) {
            throw new Error(`${key} must point to loopback for the dedicated local E2E Supabase profile`)
        }
    }
    for (const key of ['UNIVERSO_ENV_FILE', 'UNIVERSO_FRONTEND_ENV_FILE']) {
        const value = environment[key]
        if (value && !String(value).includes('local-supabase')) {
            throw new Error(`${key} must use the dedicated .env.e2e.local-supabase profile`)
        }
    }
}

export const buildIntegrationEnvironment = ({
    output,
    preserveRunId,
    mmoommPath,
    fixturePath,
    fixtureSha256,
    environment = process.env
}) => {
    const env = { ...environment }
    assertLocalDatabaseEndpoints(env)
    for (const key of ['UNIVERSO_E2E_RUN_LOCK_TOKEN', 'UNIVERSO_E2E_RUN_LOCK_OWNER_PID']) delete env[key]
    Object.assign(env, {
        HOME: path.join(output, 'home'),
        HOST: '127.0.0.1',
        PORT: '3100',
        E2E_BASE_URL: 'http://127.0.0.1:3100',
        UNIVERSO_ENV_TARGET: 'e2e',
        E2E_CLEANUP_MODE: 'preserve',
        E2E_FULL_RESET_MODE: 'off',
        E2E_PRESERVE_RUN_ID: preserveRunId,
        E2E_SUPABASE_PROVIDER: 'local',
        E2E_SUPABASE_ISOLATION: 'dedicated',
        E2E_LOCAL_SUPABASE_STACK: 'minimal',
        E2E_LOCAL_SUPABASE_INSTANCE: 'dedicated',
        E2E_ALLOW_MAIN_SUPABASE: 'false',
        E2E_ALLOW_REUSE_SERVER: 'false',
        _FORCE_DATABASE_RESET: 'false',
        MMOOMM_PRODUCT_REPO_PATH: mmoommPath,
        MMOOMM_ROLLBACK_WORKSPACE: output,
        MMOOMM_ROLLBACK_FIXTURE_PATH: fixturePath,
        MMOOMM_ROLLBACK_FIXTURE_SHA256: fixtureSha256,
        MMOOMM_ROLLBACK_EVIDENCE_PATH: path.join(output, EVIDENCE_RELATIVE_PATH),
        MMOOMM_ROLLBACK_CONTEXT_PATH: path.join(output, 'rollback-context.json'),
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: os.devNull,
        HUSKY: '0'
    })
    return env
}

export const environmentPolicy = ({ preserveRunId }) => ({
    shell: false,
    envTarget: 'e2e',
    cleanupMode: 'preserve',
    fullResetMode: 'off',
    preserveRunId,
    supabase: { provider: 'local', isolation: 'dedicated', instance: 'dedicated', stack: 'minimal' },
    baseURL: 'http://127.0.0.1:3100',
    forcedDatabaseReset: false,
    productRepoPath: path.posix.join('repositories', 'mmoomm'),
    workspace: '<rollback-output>',
    inheritedEnvironment: 'caller environment with rollback policy overrides; values are not recorded',
    endpointPolicy: 'inherited database URLs must use loopback and env files must use the local-supabase profile',
    logs: 'sanitized for known source/output paths, sensitive environment values, credentials and JWTs'
})

const gitEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_NO_REPLACE_OBJECTS: '1'
}

const gitOutput = (repository, args) =>
    execFileSync('git', args, {
        cwd: repository,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: gitEnv
    })

const resolveRepositoryRoot = (repository, sourcePath) => {
    let root
    try {
        root = realpathSync(sourcePath)
    } catch {
        throw new Error(`${repository} repository path does not exist`)
    }
    const topLevel = gitOutput(root, ['rev-parse', '--show-toplevel']).trim()
    if (realpathSync(topLevel) !== root) throw new Error(`${repository} must be a repository root`)
    return root
}

const readSourceFingerprint = (repository, root) => {
    const revision = gitOutput(root, ['rev-parse', '--verify', 'HEAD^{commit}']).trim()
    validateImmutableRevision(revision, `${repository} revision`)
    const trackedTreeHash = gitOutput(root, ['rev-parse', '--verify', 'HEAD^{tree}']).trim()
    if (!/^[0-9a-f]{40}$/u.test(trackedTreeHash)) throw new Error(`${repository} tracked tree hash is invalid`)
    const porcelain = gitOutput(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'])
    const dirtyEntries = findDirtyWorktreeEntries(porcelain)
    return {
        revision,
        trackedTreeHash,
        dirtyStatus: dirtyEntries.length === 0 ? 'clean' : 'dirty',
        dirtyStatusSha256: createHash('sha256').update(porcelain).digest('hex'),
        dirtyEntries
    }
}

const inspectSource = (repository, root, requestedRevision) => {
    const objectType = gitOutput(root, ['cat-file', '-t', requestedRevision]).trim()
    if (objectType !== 'commit') throw new Error(`${repository} requested revision is not a commit object`)
    const fingerprint = readSourceFingerprint(repository, root)
    if (fingerprint.revision !== requestedRevision) {
        throw new Error(`${repository} HEAD ${fingerprint.revision} does not match requested revision ${requestedRevision}`)
    }
    if (fingerprint.dirtyEntries.length > 0) {
        throw new Error(
            `${repository} worktree is dirty or has untracked files: ${fingerprint.dirtyEntries.map((entry) => entry.path).join(', ')}`
        )
    }
    return fingerprint
}

const isInside = (parent, candidate) => {
    const relative = path.relative(parent, candidate)
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

const assertDirectoryWithoutSymlinks = async (directory) => {
    const parsed = path.parse(directory)
    let current = parsed.root
    for (const part of directory.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
        current = path.join(current, part)
        try {
            const stat = await lstat(current)
            if (stat.isSymbolicLink()) throw new Error('Symbolic links are not allowed in --output or its parent directories')
            if (!stat.isDirectory()) throw new Error('--output parent path contains a non-directory')
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error
            throw new Error('--output parent directory must already exist')
        }
    }
}

const prepareOutput = async (output, sourceRoots) => {
    await assertDirectoryWithoutSymlinks(path.dirname(output))
    try {
        await lstat(output)
        throw new Error('--output must not already exist; a new rollback workspace is required')
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error
    }
    const canonicalOutput = path.join(await realpath(path.dirname(output)), path.basename(output))
    for (const sourceRoot of sourceRoots) {
        if (isInside(sourceRoot, canonicalOutput) || isInside(canonicalOutput, sourceRoot)) {
            throw new Error('--output must be outside all source repositories')
        }
    }
    await mkdir(canonicalOutput, { mode: 0o700 })
    return realpath(canonicalOutput)
}

const hashFile = async (filePath) => {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(filePath)) hash.update(chunk)
    return hash.digest('hex')
}

const relativeReportPath = (output, target) => path.relative(output, target).split(path.sep).join('/') || '.'

const runCommand = ({ id, phase, repository, command, args, cwd, env, output, replacements, secrets, commands }) =>
    new Promise((resolve) => {
        const startedAt = new Date().toISOString()
        const started = process.hrtime.bigint()
        const stdoutPath = path.join(output, 'logs', `${id}.stdout.log`)
        const stderrPath = path.join(output, 'logs', `${id}.stderr.log`)
        const stdoutLog = createWriteStream(stdoutPath, { flags: 'wx', mode: 0o600 })
        const stderrLog = createWriteStream(stderrPath, { flags: 'wx', mode: 0o600 })
        const header = `${JSON.stringify({
            command: sanitizeCommandText([command, ...args], replacements, secrets),
            cwd: relativeReportPath(output, cwd),
            startedAt,
            shell: false
        })}\n`
        stdoutLog.write(header)
        const child = spawn(command, args, { cwd, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
        let spawnError = null
        let logError = null
        const handleLogError = (error) => {
            logError ??= error
            child.kill('SIGTERM')
        }
        stdoutLog.on('error', handleLogError)
        stderrLog.on('error', handleLogError)
        child.stdout.pipe(createStreamingSanitizer(replacements, secrets)).pipe(stdoutLog)
        child.stderr.pipe(createStreamingSanitizer(replacements, secrets)).pipe(stderrLog)
        child.once('error', (error) => {
            spawnError = error
        })
        child.once('close', async (exitCode, signal) => {
            try {
                await Promise.all([finished(stdoutLog), finished(stderrLog)])
            } catch (error) {
                logError ??= error
            }
            const finishedAt = new Date().toISOString()
            const error = spawnError ?? logError
            const record = {
                id,
                phase,
                repository,
                command: sanitizeCommandText([command, ...args], replacements, secrets),
                cwd: relativeReportPath(output, cwd),
                startedAt,
                finishedAt,
                durationMs: Math.round(Number(process.hrtime.bigint() - started) / 1_000_000),
                exitCode,
                signal,
                status: error || signal || exitCode !== 0 ? 'failed' : 'passed',
                logPaths: { stdout: relativeReportPath(output, stdoutPath), stderr: relativeReportPath(output, stderrPath) }
            }
            if (error) record.error = sanitizeText(error.message, replacements, secrets)
            commands.push(record)
            resolve(record)
        })
    })

const cloneRepositories = async ({ output, sources, replacements, secrets, commands }) => {
    const directories = {}
    const fingerprints = {}
    for (const source of sources) {
        const destination = path.join(output, 'repositories', source.repository)
        directories[source.repository] = destination
        const clone = await runCommand({
            id: `${source.repository}-clone`,
            phase: 'setup',
            repository: source.repository,
            command: 'git',
            args: [
                'clone',
                '--no-hardlinks',
                '--no-checkout',
                '--template',
                path.join(output, 'git-template'),
                '--',
                source.root,
                destination
            ],
            cwd: output,
            env: gitEnv,
            output,
            replacements,
            secrets,
            commands
        })
        if (clone.status !== 'passed') throw new Error(`${source.repository} clone failed`)
        const checkout = await runCommand({
            id: `${source.repository}-checkout`,
            phase: 'setup',
            repository: source.repository,
            command: 'git',
            args: ['-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', source.revision],
            cwd: destination,
            env: gitEnv,
            output,
            replacements,
            secrets,
            commands
        })
        if (checkout.status !== 'passed') throw new Error(`${source.repository} checkout failed`)
        const clonedFingerprint = readSourceFingerprint(source.repository, destination)
        if (clonedFingerprint.dirtyEntries.length > 0) throw new Error(`${source.repository} clone is dirty or has untracked files`)
        if (!isDeepStrictEqual(clonedFingerprint, source.fingerprint))
            throw new Error(`${source.repository} clone fingerprint does not match its source`)
        fingerprints[source.repository] = clonedFingerprint
    }
    return { directories, fingerprints }
}

const readEvidence = async (output, expected) => {
    const evidencePath = path.join(output, EVIDENCE_RELATIVE_PATH)
    try {
        const stat = await lstat(evidencePath)
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Integration evidence must be a regular file, not a symlink')
        if (stat.size > MAX_EVIDENCE_BYTES) throw new Error('Integration evidence exceeds the 4 MiB bound')
        const resolved = await realpath(evidencePath)
        if (!isInside(output, resolved)) throw new Error('Integration evidence must remain inside the rollback output')
        const evidence = validateIntegrationEvidence(JSON.parse(await readFile(evidencePath, 'utf8')), expected)
        return { status: 'passed', path: EVIDENCE_RELATIVE_PATH, evidence }
    } catch (error) {
        if (error?.code === 'ENOENT')
            return {
                status: 'missing',
                path: EVIDENCE_RELATIVE_PATH,
                error: 'Integration command did not produce the required evidence file'
            }
        return { status: 'invalid', path: EVIDENCE_RELATIVE_PATH, error: error.message }
    }
}

const writeJson = async (filePath, value) => {
    await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
}

export const runRollback = async (inputOptions) => {
    const options = normalizeRollbackOptions(inputOptions)
    const sourceRoots = Object.fromEntries(
        REPOSITORY_NAMES.map((repository) => [repository, resolveRepositoryRoot(repository, options[repository])])
    )
    if (new Set(Object.values(sourceRoots)).size !== REPOSITORY_NAMES.length)
        throw new Error('--platformo, --mmoomm and --contracts must be distinct repository roots')
    const output = await prepareOutput(options.output, Object.values(sourceRoots))
    const startedAt = new Date().toISOString()
    const report = {
        schemaVersion: REPORT_SCHEMA_VERSION,
        reportType: 'mmoomm-extraction-rollback',
        requirementIds: ['RQ-09', 'R-02'],
        startedAt,
        finishedAt: null,
        status: 'blocked',
        preserveRunId: options.preserveRunId,
        requestedRevisions: {
            platformo: options.platformoRevision,
            mmoomm: options.mmoommRevision,
            contracts: options.contractsRevision
        },
        environmentPolicy: environmentPolicy({ preserveRunId: options.preserveRunId }),
        sourceFingerprints: { before: null, after: null, comparison: null },
        clonedFingerprints: null,
        fixture: null,
        integrationCommand: null,
        commands: [],
        evidence: { status: 'missing', path: EVIDENCE_RELATIVE_PATH },
        errors: [],
        limitations: [
            'The integration command owns dedicated local Supabase setup, fixture import/recreate, runtime verification and sentinel values.',
            'Evidence validation proves the command reported matching before/after sentinels; this tool does not independently query the database.',
            'The integration command is trusted and runs with caller privileges in the rollback clone; no operating-system sandbox is applied.',
            'Destructive-command rejection is syntactic; trusted integration scripts must not conceal reset or nuke behavior.',
            'Focused unit tests exercise pure helpers only and do not clone repositories or run real E2E.'
        ]
    }
    const replacements = [
        ...Object.values(sourceRoots).map((root, index) => [root, `<${REPOSITORY_NAMES[index]}-source>`]),
        [output, '<rollback-output>']
    ]
    const secrets = sensitiveEnvironmentSecrets()
    let directories = null
    let fixtureSha256 = null
    let integrationRecord = null
    report.integrationCommand = sanitizeCommandText(options.integrationCommand, replacements, secrets)
    try {
        await mkdir(path.join(output, 'logs'), { mode: 0o700 })
        await mkdir(path.join(output, 'home'), { mode: 0o700 })
        await mkdir(path.join(output, 'git-template'), { mode: 0o700 })
        await mkdir(path.join(output, 'repositories'), { mode: 0o700 })
        await mkdir(path.join(output, FIXTURE_RELATIVE_DIRECTORY), { mode: 0o700 })
        await mkdir(path.join(output, 'evidence'), { mode: 0o700 })

        const sources = REPOSITORY_NAMES.map((repository) => {
            const revision = options[`${repository}Revision`]
            return {
                repository,
                root: sourceRoots[repository],
                revision,
                fingerprint: inspectSource(repository, sourceRoots[repository], revision)
            }
        })
        report.sourceFingerprints.before = Object.fromEntries(sources.map((source) => [source.repository, source.fingerprint]))

        const fixtureStat = await lstat(options.fixture)
        if (!fixtureStat.isFile() || fixtureStat.isSymbolicLink()) throw new Error('--fixture must be a regular file, not a symlink')
        fixtureSha256 = await hashFile(options.fixture)
        const fixturePath = path.join(output, FIXTURE_RELATIVE_DIRECTORY, path.basename(options.fixture))
        await copyFile(options.fixture, fixturePath, constants.COPYFILE_EXCL)
        await chmod(fixturePath, 0o444)
        const copiedFixtureSha256 = await hashFile(fixturePath)
        if (copiedFixtureSha256 !== fixtureSha256) throw new Error('Fixture copy hash does not match the original')
        report.fixture = {
            source: '<fixture-source>',
            workspacePath: relativeReportPath(output, fixturePath),
            mode: 'copy',
            sha256Before: fixtureSha256,
            workspaceSha256BeforeIntegration: copiedFixtureSha256,
            sha256After: null,
            workspaceSha256After: null
        }

        const context = {
            schemaVersion: REPORT_SCHEMA_VERSION,
            preserveRunId: options.preserveRunId,
            fixture: { path: fixturePath, sha256: fixtureSha256 },
            sourceFingerprints: report.sourceFingerprints.before,
            evidencePath: path.join(output, EVIDENCE_RELATIVE_PATH),
            evidenceContract: {
                schemaVersion: EVIDENCE_SCHEMA_VERSION,
                status: 'passed',
                fixtureSha256,
                sourceFingerprints: 'must equal rollback-context.json sourceFingerprints exactly',
                dataSentinels: {
                    requiredCategories: ['rows', 'metahubs', 'applications'],
                    shape: 'each category must contain non-empty, unique string arrays named before and after',
                    comparison:
                        'before and after arrays must match exactly; the integration command must provide the real sentinel identifiers'
                }
            }
        }
        await writeJson(path.join(output, 'rollback-context.json'), context)

        const cloneResult = await cloneRepositories({ output, sources, replacements, secrets, commands: report.commands })
        directories = cloneResult.directories
        report.clonedFingerprints = cloneResult.fingerprints
        const integrationEnv = buildIntegrationEnvironment({
            output,
            preserveRunId: options.preserveRunId,
            mmoommPath: directories.mmoomm,
            fixturePath,
            fixtureSha256
        })
        integrationRecord = await runCommand({
            id: 'integration',
            phase: 'verification',
            repository: 'platformo',
            command: options.integrationCommand[0],
            args: options.integrationCommand.slice(1),
            cwd: directories.platformo,
            env: integrationEnv,
            output,
            replacements,
            secrets,
            commands: report.commands
        })
    } catch (error) {
        report.errors.push({
            code: error?.code ?? 'ROLLBACK_FAILED',
            message: sanitizeText(error?.message ?? String(error), replacements, secrets)
        })
    }

    try {
        report.sourceFingerprints.after = Object.fromEntries(
            REPOSITORY_NAMES.map((repository) => [repository, readSourceFingerprint(repository, sourceRoots[repository])])
        )
        report.sourceFingerprints.comparison = compareSourceFingerprints(report.sourceFingerprints.before, report.sourceFingerprints.after)
        if (!report.sourceFingerprints.comparison.matches)
            report.errors.push({ code: 'SOURCE_DRIFT', message: 'Source repository fingerprints changed during rollback' })
    } catch (error) {
        report.errors.push({
            code: 'SOURCE_AFTER_CAPTURE_FAILED',
            message: sanitizeText(error?.message ?? String(error), replacements, secrets)
        })
    }

    if (fixtureSha256) {
        try {
            const sourceSha256After = await hashFile(options.fixture)
            const workspaceFixturePath = path.join(output, FIXTURE_RELATIVE_DIRECTORY, path.basename(options.fixture))
            const workspaceSha256After = await hashFile(workspaceFixturePath)
            if (report.fixture) {
                report.fixture.sha256After = sourceSha256After
                report.fixture.workspaceSha256After = workspaceSha256After
            }
            if (sourceSha256After !== fixtureSha256 || workspaceSha256After !== fixtureSha256) {
                report.errors.push({ code: 'FIXTURE_DRIFT', message: 'Original or rollback-workspace fixture changed during rollback' })
            }
        } catch (error) {
            report.errors.push({
                code: 'FIXTURE_AFTER_CAPTURE_FAILED',
                message: sanitizeText(error?.message ?? String(error), replacements, secrets)
            })
        }
    }

    if (report.sourceFingerprints.before && fixtureSha256) {
        report.evidence = await readEvidence(output, {
            fixtureSha256,
            sourceFingerprints: report.sourceFingerprints.before
        })
        if (report.evidence.status !== 'passed') {
            report.errors.push({
                code: report.evidence.status === 'missing' ? 'EVIDENCE_MISSING' : 'EVIDENCE_INVALID',
                message: report.evidence.error
            })
        }
    }

    const commandFailed = report.commands.some((command) => command.status === 'failed')
    const integrationPassed = integrationRecord?.status === 'passed'
    if (integrationRecord && !integrationPassed)
        report.errors.push({ code: 'INTEGRATION_FAILED', message: 'Integration command did not exit successfully' })
    if (!integrationRecord) report.errors.push({ code: 'INTEGRATION_NOT_RUN', message: 'Integration command was not executed' })

    report.status =
        report.errors.length === 0 && commandFailed === false && integrationPassed && report.evidence.status === 'passed'
            ? 'passed'
            : 'failed'
    if (report.errors.length === 1 && report.errors[0].code === 'EVIDENCE_MISSING' && integrationPassed) report.status = 'blocked'
    report.finishedAt = new Date().toISOString()
    const reportPath = path.join(output, 'rollback-report.json')
    await writeJson(reportPath, report)
    return { report, reportPath }
}

const usage = `Usage: node tools/testing/mmoommExtractionRollback.mjs \\
  --platformo <repository> --mmoomm <repository> --contracts <repository> \\
  --platformo-revision <40-hex> --mmoomm-revision <40-hex> --contracts-revision <40-hex> \\
  --fixture <generated-fixture.json> --output <new-absolute-directory> \\
  --preserve-run-id <safe-id> --integration-command '<JSON argument array>'

The command runs without a shell in the detached Platformo clone. It must import
or recreate the previous fixture, verify runtime behavior, and write passing
integration evidence to MMOOMM_ROLLBACK_EVIDENCE_PATH. Evidence must contain the
original fixture SHA-256, exact before-state source fingerprints, and matching
before/after sentinel identifier arrays for rows, metahubs and applications.`

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        const options = parseRollbackArguments(process.argv.slice(2))
        if (options.help) {
            process.stdout.write(`${usage}\n`)
        } else {
            const { report, reportPath } = await runRollback(options)
            process.stdout.write(`${JSON.stringify({ status: report.status, reportPath })}\n`)
            process.exitCode = report.status === 'passed' ? 0 : 1
        }
    } catch (error) {
        process.stderr.write(`${error?.message ?? String(error)}\n`)
        process.exitCode = 1
    }
}
