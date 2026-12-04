import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import {
    EVIDENCE_RELATIVE_PATH,
    buildIntegrationEnvironment,
    compareSourceFingerprints,
    findDestructiveCommandSemantics,
    findDirtyWorktreeEntries,
    normalizeRollbackOptions,
    parseIntegrationCommand,
    parseRollbackArguments,
    validateImmutableRevision,
    validateIntegrationEvidence,
    validatePreserveRunId,
    validateSha256
} from './mmoommExtractionRollback.mjs'

const revision = '62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2'
const fixtureSha256 = 'a'.repeat(64)
const validArguments = [
    '--platformo',
    '/repos/platformo',
    '--mmoomm',
    '/repos/mmoomm',
    '--contracts',
    '/repos/contracts',
    '--platformo-revision',
    revision,
    '--mmoomm-revision',
    'b'.repeat(40),
    '--contracts-revision',
    'c'.repeat(40),
    '--fixture',
    '/fixtures/previous.json',
    '--output',
    '/rollback/run-1',
    '--preserve-run-id',
    'p6.6-rollback_1',
    '--integration-command',
    JSON.stringify(['pnpm', 'test:mmoomm-extraction:rollback:local-supabase'])
]

const fingerprint = (commit = revision, tree = 'd'.repeat(40)) => ({
    revision: commit,
    trackedTreeHash: tree,
    dirtyStatus: 'clean',
    dirtyStatusSha256: 'e'.repeat(64),
    dirtyEntries: []
})

const sourceFingerprints = () => ({
    platformo: fingerprint(),
    mmoomm: fingerprint('b'.repeat(40), '1'.repeat(40)),
    contracts: fingerprint('c'.repeat(40), '2'.repeat(40))
})

const sentinelProof = () => ({
    rows: { before: ['row-existing-1'], after: ['row-existing-1'] },
    metahubs: { before: ['metahub-existing-1'], after: ['metahub-existing-1'] },
    applications: { before: ['application-existing-1'], after: ['application-existing-1'] }
})

const validEvidence = () => ({
    schemaVersion: 1,
    status: 'passed',
    fixtureSha256,
    sourceFingerprints: sourceFingerprints(),
    dataSentinels: sentinelProof()
})

test('argument parsing resolves explicit local paths, revisions, run ID and structured command', () => {
    const parsed = parseRollbackArguments(validArguments)
    assert.equal(parsed.platformo, path.resolve('/repos/platformo'))
    assert.equal(parsed.mmoomm, path.resolve('/repos/mmoomm'))
    assert.equal(parsed.contracts, path.resolve('/repos/contracts'))
    assert.equal(parsed.fixture, path.resolve('/fixtures/previous.json'))
    assert.equal(parsed.output, path.resolve('/rollback/run-1'))
    assert.equal(parsed.platformoRevision, revision)
    assert.equal(parsed.mmoommRevision, 'b'.repeat(40))
    assert.equal(parsed.contractsRevision, 'c'.repeat(40))
    assert.equal(parsed.preserveRunId, 'p6.6-rollback_1')
    assert.deepEqual(parsed.integrationCommand, ['pnpm', 'test:mmoomm-extraction:rollback:local-supabase'])
})

test('argument parsing supports equals syntax and help without executing rollback', () => {
    const equalsArguments = validArguments.map((argument, index) => {
        if (index % 2 !== 0 || !argument.startsWith('--')) return argument
        return `${argument}=${validArguments[index + 1]}`
    })
    const filtered = equalsArguments.filter((_, index) => index % 2 === 0 || !equalsArguments[index - 1].startsWith('--'))
    const parsed = parseRollbackArguments(filtered)
    assert.deepEqual(parsed.integrationCommand, ['pnpm', 'test:mmoomm-extraction:rollback:local-supabase'])
    assert.deepEqual(parseRollbackArguments(['--help']), { help: true })
})

test('argument parsing rejects missing, duplicate, unknown and valueless flags', () => {
    assert.throws(() => parseRollbackArguments([]), /Missing required argument: --platformo/u)
    assert.throws(() => parseRollbackArguments([...validArguments, '--output', '/other']), /Duplicate argument/u)
    assert.throws(() => parseRollbackArguments([...validArguments, '--shell']), /Unknown argument/u)
    assert.throws(() => parseRollbackArguments(validArguments.slice(0, -2)), /Missing required argument: --integration-command/u)
    assert.throws(() => parseRollbackArguments(['--platformo']), /requires a value/u)
})

test('non-local and relative output paths are rejected', () => {
    for (const output of ['relative/output', 'https://example.test/rollback', 'file:///tmp/rollback', 'git@example.test:repo.git']) {
        const args = [...validArguments]
        args[args.indexOf('--output') + 1] = output
        assert.throws(() => parseRollbackArguments(args), /local|absolute/u, output)
    }
})

test('immutable revisions accept only full lowercase commit SHAs', () => {
    assert.equal(validateImmutableRevision(revision), revision)
    for (const value of [undefined, '', 'main', 'HEAD', revision.slice(0, 7), revision.toUpperCase(), `${revision}\n`, 'g'.repeat(40)]) {
        assert.throws(() => validateImmutableRevision(value, 'Platformo revision'), /immutable 40-character/u)
    }
    for (const flag of ['--platformo-revision', '--mmoomm-revision', '--contracts-revision']) {
        const args = [...validArguments]
        args[args.indexOf(flag) + 1] = 'main'
        assert.throws(() => parseRollbackArguments(args), /immutable 40-character/u)
    }
})

test('preserve run IDs reject traversal, separators, whitespace and unsafe prefixes', () => {
    assert.equal(validatePreserveRunId('P6.6_rollback-1'), 'P6.6_rollback-1')
    for (const value of ['../escape', 'nested/run', 'nested\\run', 'with space', '-leading', 'a'.repeat(129)]) {
        assert.throws(() => validatePreserveRunId(value), /preserve-run-id/u)
    }
    const args = [...validArguments]
    args[args.indexOf('--preserve-run-id') + 1] = '../escape'
    assert.throws(() => parseRollbackArguments(args), /preserve-run-id/u)
})

test('integration commands require direct structured executable arguments', () => {
    assert.deepEqual(parseIntegrationCommand('["pnpm","test:fast","--","a b"]'), ['pnpm', 'test:fast', '--', 'a b'])
    assert.doesNotThrow(() => parseIntegrationCommand('["pnpm","test","--grep","a | b"]'))
    for (const value of ['pnpm test:fast', '{}', '[]', '["pnpm",42]', '["pnpm",""]', '["pnpm","bad\\u0000argument"]']) {
        assert.throws(() => parseIntegrationCommand(value), undefined, value)
    }
    for (const value of ['["bash","-c","pnpm test"]', '["/bin/sh","script.sh"]', '["env","bash","-c","pnpm test"]']) {
        assert.throws(() => parseIntegrationCommand(value), /not a shell/u)
    }
})

test('destructive reset, nuke, forced-reset and recursive removal commands are rejected', () => {
    const destructiveCommands = [
        ['pnpm', 'supabase:e2e:nuke'],
        ['node', 'tools/local-supabase/supabase.mjs', '--action', 'nuke'],
        ['git', 'reset', '--hard', 'HEAD'],
        ['git', 'clean', '-fdx'],
        ['supabase', 'db', 'reset'],
        ['pnpm', 'start:allclean'],
        ['pnpm', 'clean:all'],
        ['cross-env', 'E2E_FULL_RESET_MODE=strict', 'pnpm', 'test'],
        ['node', 'script.mjs', '--full-reset'],
        ['node', 'script.mjs', '_FORCE_DATABASE_RESET=true'],
        ['psql', '-c', 'DROP SCHEMA public CASCADE'],
        ['rm', '-rf', 'database']
    ]
    for (const command of destructiveCommands) {
        assert.ok(findDestructiveCommandSemantics(command).length > 0, command.join(' '))
        assert.throws(() => parseIntegrationCommand(JSON.stringify(command)), /forbidden destructive semantics/u, command.join(' '))
    }
    assert.doesNotThrow(() => parseIntegrationCommand('["pnpm","test:reset-policy-unit"]'))
    assert.doesNotThrow(() => parseIntegrationCommand('["cross-env","E2E_FULL_RESET_MODE=off","pnpm","test"]'))
})

test('source fingerprint comparison detects revision, tree, dirty-status and repository drift', () => {
    const before = sourceFingerprints()
    assert.deepEqual(compareSourceFingerprints(before, structuredClone(before)), { matches: true, differences: [] })
    const changedRevision = structuredClone(before)
    changedRevision.platformo.revision = 'f'.repeat(40)
    const changedTree = structuredClone(before)
    changedTree.mmoomm.trackedTreeHash = '3'.repeat(40)
    const changedDirtyStatus = structuredClone(before)
    changedDirtyStatus.contracts.dirtyStatus = 'dirty'
    changedDirtyStatus.contracts.dirtyEntries = [{ status: '??', path: 'new-file.ts' }]
    const missingRepository = structuredClone(before)
    delete missingRepository.contracts
    for (const after of [changedRevision, changedTree, changedDirtyStatus, missingRepository]) {
        const comparison = compareSourceFingerprints(before, after)
        assert.equal(comparison.matches, false)
        assert.ok(comparison.differences.length > 0)
    }
    assert.equal(compareSourceFingerprints(null, before).matches, false)
})

test('dirty worktree parsing covers tracked, staged, untracked and rename entries', () => {
    assert.deepEqual(findDirtyWorktreeEntries(''), [])
    const porcelain = ' M package.json\0M  pnpm-lock.yaml\0?? tools/new-test.mjs\0R  new.ts\0old.ts\0'
    assert.deepEqual(findDirtyWorktreeEntries(porcelain), [
        { status: ' M', path: 'package.json' },
        { status: 'M ', path: 'pnpm-lock.yaml' },
        { status: '??', path: 'tools/new-test.mjs' },
        { status: 'R ', path: 'new.ts <- old.ts' }
    ])
    assert.throws(() => findDirtyWorktreeEntries('R  new.ts\0'), /missing its source path/u)
    assert.throws(() => findDirtyWorktreeEntries('not-porcelain\0'), /Invalid Git porcelain entry/u)
})

test('evidence validation accepts matching fixture, fingerprints and command-provided sentinels', () => {
    const evidence = validateIntegrationEvidence(validEvidence(), { fixtureSha256, sourceFingerprints: sourceFingerprints() })
    assert.equal(evidence.status, 'passed')
    assert.equal(evidence.fixtureSha256, fixtureSha256)
    assert.deepEqual(evidence.dataSentinels, sentinelProof())
})

test('evidence validation fails closed on status, fixture and source fingerprint mismatches', () => {
    const expected = { fixtureSha256, sourceFingerprints: sourceFingerprints() }
    assert.throws(() => validateIntegrationEvidence(undefined, expected), /expected an object/u)
    assert.throws(() => validateIntegrationEvidence({ ...validEvidence(), status: 'blocked' }, expected), /expected 'passed'/u)
    assert.throws(
        () => validateIntegrationEvidence({ ...validEvidence(), fixtureSha256: 'b'.repeat(64) }, expected),
        /does not match the original fixture/u
    )
    assert.throws(
        () => validateIntegrationEvidence({ ...validEvidence(), fixtureSha256: fixtureSha256.toUpperCase() }, expected),
        /64 lowercase/u
    )
    const drifted = validEvidence()
    drifted.sourceFingerprints.platformo.trackedTreeHash = '9'.repeat(40)
    assert.throws(() => validateIntegrationEvidence(drifted, expected), /does not match the before-state/u)
    const dirty = validEvidence()
    dirty.sourceFingerprints.platformo.dirtyStatus = 'dirty'
    assert.throws(() => validateIntegrationEvidence(dirty, expected), /clean source worktree/u)
})

test('evidence validation requires non-empty matching sentinel arrays for all three data categories', () => {
    const expected = { fixtureSha256, sourceFingerprints: sourceFingerprints() }
    for (const category of ['rows', 'metahubs', 'applications']) {
        const missing = validEvidence()
        delete missing.dataSentinels[category]
        assert.throws(() => validateIntegrationEvidence(missing, expected), new RegExp(`dataSentinels.${category}`, 'u'))
        const empty = validEvidence()
        empty.dataSentinels[category].before = []
        assert.throws(() => validateIntegrationEvidence(empty, expected), /non-empty array/u)
        const changed = validEvidence()
        changed.dataSentinels[category].after = ['different-sentinel']
        assert.throws(() => validateIntegrationEvidence(changed, expected), /did not survive unchanged/u)
        const duplicate = validEvidence()
        duplicate.dataSentinels[category].before = ['same', 'same']
        duplicate.dataSentinels[category].after = ['same', 'same']
        assert.throws(() => validateIntegrationEvidence(duplicate, expected), /must be unique/u)
    }
})

test('SHA-256 validation rejects mutable or malformed hashes', () => {
    assert.equal(validateSha256(fixtureSha256), fixtureSha256)
    for (const value of [undefined, '', fixtureSha256.slice(0, -1), fixtureSha256.toUpperCase(), 'g'.repeat(64)]) {
        assert.throws(() => validateSha256(value), /64 lowercase/u)
    }
})

test('programmatic option normalization applies the same fail-closed command and revision policy', () => {
    const options = parseRollbackArguments(validArguments)
    assert.deepEqual(normalizeRollbackOptions(options), options)
    assert.throws(
        () => normalizeRollbackOptions({ ...options, integrationCommand: ['git', 'reset', '--hard'] }),
        /forbidden destructive semantics/u
    )
    assert.throws(() => normalizeRollbackOptions({ ...options, platformoRevision: 'HEAD' }), /immutable 40-character/u)
    assert.throws(() => normalizeRollbackOptions({ ...options, preserveRunId: '../escape' }), /preserve-run-id/u)
})

test('integration environment forces preserve policy, local dedicated Supabase and rollback paths', () => {
    const output = path.resolve('/rollback/run-1')
    const env = buildIntegrationEnvironment({
        output,
        preserveRunId: 'p6.6-rollback_1',
        mmoommPath: path.join(output, 'repositories', 'mmoomm'),
        fixturePath: path.join(output, 'fixture', 'previous.json'),
        fixtureSha256,
        environment: {}
    })
    assert.equal(env.E2E_CLEANUP_MODE, 'preserve')
    assert.equal(env.E2E_FULL_RESET_MODE, 'off')
    assert.equal(env.E2E_PRESERVE_RUN_ID, 'p6.6-rollback_1')
    assert.equal(env.UNIVERSO_ENV_TARGET, 'e2e')
    assert.equal(env.E2E_SUPABASE_PROVIDER, 'local')
    assert.equal(env.E2E_SUPABASE_ISOLATION, 'dedicated')
    assert.equal(env.E2E_LOCAL_SUPABASE_INSTANCE, 'dedicated')
    assert.equal(env.E2E_ALLOW_MAIN_SUPABASE, 'false')
    assert.equal(env._FORCE_DATABASE_RESET, 'false')
    assert.equal(env.MMOOMM_PRODUCT_REPO_PATH, path.join(output, 'repositories', 'mmoomm'))
    assert.equal(env.MMOOMM_ROLLBACK_FIXTURE_SHA256, fixtureSha256)
    assert.equal(env.MMOOMM_ROLLBACK_EVIDENCE_PATH, path.join(output, EVIDENCE_RELATIVE_PATH))
})

test('integration environment rejects hosted database endpoints and non-local Supabase env profiles', () => {
    const options = {
        output: path.resolve('/rollback/run-1'),
        preserveRunId: 'p6.6-rollback_1',
        mmoommPath: '/rollback/run-1/repositories/mmoomm',
        fixturePath: '/rollback/run-1/fixture/previous.json',
        fixtureSha256
    }
    assert.doesNotThrow(() =>
        buildIntegrationEnvironment({
            ...options,
            environment: { SUPABASE_URL: 'http://127.0.0.1:54321', UNIVERSO_ENV_FILE: '.env.e2e.local-supabase' }
        })
    )
    assert.throws(
        () => buildIntegrationEnvironment({ ...options, environment: { SUPABASE_URL: 'https://project.supabase.co' } }),
        /must point to loopback/u
    )
    assert.throws(
        () => buildIntegrationEnvironment({ ...options, environment: { UNIVERSO_ENV_FILE: '/secrets/.env' } }),
        /local-supabase profile/u
    )
})
