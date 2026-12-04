import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import {
    FOCUSED_FILTERS,
    FOCUSED_PACKAGES,
    assertCleanWorktree,
    buildTurboArgs,
    evaluateWarmCacheReuse,
    findDirtyWorktreeEntries,
    findUnusedWarmCacheMissAllowances,
    parseIntegrationCommand,
    parsePerformanceArguments,
    parsePnpmInstallCache,
    parseTurboLogCache,
    summarizeTurboDryRun,
    validateImmutableRevision,
    validateWarmCacheMissTarget
} from './mmoommExtractionPerformance.mjs'

const revision = '62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2'
const validArguments = [
    '--platformo',
    '/repos/platformo',
    '--mmoomm',
    '/repos/mmoomm',
    '--contracts',
    '/repos/contracts',
    '--output',
    '/measurements/run-1',
    '--integration-command',
    JSON.stringify(['pnpm', 'test:mmoomm-extraction:integration:local-supabase'])
]

test('argument parsing resolves explicit paths and preserves integration arguments', () => {
    const parsed = parsePerformanceArguments(validArguments)
    assert.equal(parsed.platformo, path.resolve('/repos/platformo'))
    assert.equal(parsed.mmoomm, path.resolve('/repos/mmoomm'))
    assert.equal(parsed.contracts, path.resolve('/repos/contracts'))
    assert.equal(parsed.output, path.resolve('/measurements/run-1'))
    assert.deepEqual(parsed.integrationCommand, ['pnpm', 'test:mmoomm-extraction:integration:local-supabase'])
})

test('argument parsing supports equals syntax and help without running a measurement', () => {
    const parsed = parsePerformanceArguments([
        '--platformo=/repos/platformo',
        '--mmoomm=/repos/mmoomm',
        '--contracts=/repos/contracts',
        '--output=/measurements/run-1',
        '--integration-command=["node","scripts/integration.mjs","--grep","flight"]'
    ])
    assert.deepEqual(parsed.integrationCommand, ['node', 'scripts/integration.mjs', '--grep', 'flight'])
    assert.deepEqual(parsePerformanceArguments(['--help']), { help: true })
})

test('argument parsing rejects missing, duplicate, unknown and valueless flags', () => {
    assert.throws(() => parsePerformanceArguments([]), /Missing required argument: --platformo/u)
    assert.throws(() => parsePerformanceArguments([...validArguments, '--output', '/other']), /Duplicate argument/u)
    assert.throws(() => parsePerformanceArguments([...validArguments, '--shell']), /Unknown argument/u)
    assert.throws(() => parsePerformanceArguments(validArguments.slice(0, -2)), /Missing required argument: --integration-command/u)
    assert.throws(() => parsePerformanceArguments(['--platformo']), /requires a value/u)
})

test('integration command parsing requires structured argument arrays', () => {
    assert.deepEqual(parseIntegrationCommand('["pnpm","test:fast","--","a b"]'), ['pnpm', 'test:fast', '--', 'a b'])
    for (const value of ['pnpm test:fast', '{}', '[]', '["pnpm",42]', '["pnpm",""]', '["pnpm","bad\\u0000argument"]']) {
        assert.throws(() => parseIntegrationCommand(value), undefined, value)
    }
})

test('integration command parsing rejects shell executables instead of relying on shell quoting', () => {
    assert.throws(() => parseIntegrationCommand('["bash","-c","pnpm test:fast"]'), /not a shell/u)
    assert.throws(() => parseIntegrationCommand('["/bin/sh","script.sh"]'), /not a shell/u)
    assert.doesNotThrow(() => parseIntegrationCommand('["pnpm","test:fast","--filter","a | b"]'))
})

test('immutable revisions accept only full lowercase commit SHAs', () => {
    assert.equal(validateImmutableRevision(revision), revision)
    for (const value of [undefined, '', 'main', 'HEAD', revision.slice(0, 7), revision.toUpperCase(), `${revision}\n`, 'g'.repeat(40)]) {
        assert.throws(() => validateImmutableRevision(value, 'Platformo revision'), /immutable 40-character/u)
    }
})

test('clean worktree validation accepts an empty porcelain stream', () => {
    assert.deepEqual(assertCleanWorktree('', 'Platformo'), [])
    assert.deepEqual(findDirtyWorktreeEntries('\0\0'), [])
})

test('dirty tracked, staged and untracked files are all rejected', () => {
    const porcelain = ' M package.json\0M  pnpm-lock.yaml\0?? tools/new-test.mjs\0'
    const dirty = findDirtyWorktreeEntries(porcelain)
    assert.deepEqual(dirty, [
        { status: ' M', path: 'package.json' },
        { status: 'M ', path: 'pnpm-lock.yaml' },
        { status: '??', path: 'tools/new-test.mjs' }
    ])
    assert.throws(() => assertCleanWorktree(porcelain, 'Platformo'), /dirty or has untracked files/u)
})

test('porcelain rename and copy records consume both NUL-delimited paths', () => {
    const dirty = findDirtyWorktreeEntries('R  new.ts\0old.ts\0C  copied.ts\0source.ts\0')
    assert.deepEqual(dirty, [
        { status: 'R ', path: 'new.ts <- old.ts' },
        { status: 'C ', path: 'copied.ts <- source.ts' }
    ])
    assert.throws(() => findDirtyWorktreeEntries('R  new.ts\0'), /missing its source path/u)
    assert.throws(() => findDirtyWorktreeEntries('not-porcelain\0'), /Invalid Git porcelain entry/u)
})

const turboDocument = (packages, tasks) => ({
    packages: packages.map((name) => ({ name })),
    tasks: tasks.map(([taskId, task, packageName, status]) => ({
        taskId,
        task,
        package: packageName,
        cache: { status }
    }))
})

test('Turbo dry-run summarization records task/package coverage and cache states', () => {
    const summary = summarizeTurboDryRun(
        turboDocument(
            ['@universo-react/types', '@universo-react/apps-template-mui'],
            [
                ['@universo-react/types#build', 'build', '@universo-react/types', 'miss'],
                ['@universo-react/apps-template-mui#build', 'build', '@universo-react/apps-template-mui', 'hit'],
                ['@universo-react/apps-template-mui#test', 'test', '@universo-react/apps-template-mui', 'bypass']
            ]
        )
    )
    assert.equal(summary.packageCount, 2)
    assert.equal(summary.taskCount, 3)
    assert.deepEqual(summary.cache, { hit: 1, miss: 1, bypassed: 1, unknown: 0, total: 3 })
    assert.deepEqual(summary.packages, ['@universo-react/apps-template-mui', '@universo-react/types'])
    assert.deepEqual(summary.tasks[0], {
        taskId: '@universo-react/apps-template-mui#build',
        task: 'build',
        package: '@universo-react/apps-template-mui',
        cacheStatus: 'hit'
    })
})

test('Turbo command building keeps multiple tasks as separate arguments and applies cold/focused flags', () => {
    assert.deepEqual(buildTurboArgs(['build', 'test'], { cacheState: 'cold', focused: true, json: true }), [
        'exec',
        'turbo',
        'run',
        'build',
        'test',
        '--cache-dir',
        '{turbo}',
        ...FOCUSED_FILTERS.map((filter) => `--filter=${filter}`),
        '--fail-if-no-match',
        '--dry=json',
        '--force'
    ])
    assert.equal(buildTurboArgs('build', { cacheState: 'warm' }).includes('--force'), false)
})

test('focused Turbo coverage requires all dependent seed packages and exact ... filters', () => {
    assert.deepEqual(FOCUSED_FILTERS, [
        '...@universo-react/playcanvas-host',
        '...@universo-react/applications-backend',
        '...@universo-react/apps-template-mui'
    ])
    const complete = summarizeTurboDryRun(turboDocument(FOCUSED_PACKAGES, []), {
        filters: FOCUSED_FILTERS,
        requiredPackages: FOCUSED_PACKAGES
    })
    assert.deepEqual(complete.coverage.missingPackages, [])
    assert.deepEqual(complete.coverage.requestedFilters, FOCUSED_FILTERS)

    const incomplete = summarizeTurboDryRun(turboDocument([FOCUSED_PACKAGES[1]], []), {
        filters: FOCUSED_FILTERS,
        requiredPackages: FOCUSED_PACKAGES
    })
    assert.deepEqual(incomplete.coverage.missingPackages, [FOCUSED_PACKAGES[0], FOCUSED_PACKAGES[2]])
})

test('Turbo summarization deduplicates packages and validates malformed or empty coverage', () => {
    const document = turboDocument(['pkg', 'pkg'], [['pkg#build', 'build', 'pkg', undefined]])
    document.tasks[0].cache = {}
    const summary = summarizeTurboDryRun(document)
    assert.equal(summary.packageCount, 1)
    assert.equal(summary.cache.unknown, 1)
    for (const malformed of [null, {}, { packages: [], tasks: {} }, { packages: [], tasks: [] }]) {
        if (malformed?.tasks?.length === 0) assert.equal(summarizeTurboDryRun(malformed).taskCount, 0)
        else assert.throws(() => summarizeTurboDryRun(malformed), /packages and tasks arrays/u)
    }
    assert.throws(() => summarizeTurboDryRun({ packages: [{}], tasks: [] }), /package entries must have names/u)
    assert.throws(() => summarizeTurboDryRun(turboDocument(['pkg'], [['pkg#build', 'build', 'other', 'hit']])), /reference valid packages/u)
    assert.throws(
        () =>
            summarizeTurboDryRun(
                turboDocument(
                    ['pkg'],
                    [
                        ['pkg#build', 'build', 'pkg', 'hit'],
                        ['pkg#build', 'test', 'pkg', 'hit']
                    ]
                )
            ),
        /Duplicate Turbo taskId/u
    )
})

test('pnpm install cache parsing requires actual reuse evidence', () => {
    assert.equal(parsePnpmInstallCache('Already up to date\nDone in 200ms\n').status, 'hit')
    assert.equal(parsePnpmInstallCache('Lockfile is up to date, resolution step is skipped\n').status, 'unknown')
    assert.equal(
        parsePnpmInstallCache(
            'Lockfile is up to date, resolution step is skipped\nProgress: resolved 12, reused 12, downloaded 0, added 0\n'
        ).status,
        'hit'
    )
    assert.equal(parsePnpmInstallCache('Progress: resolved 12, reused 11, downloaded 1, added 1\n').status, 'miss')
    assert.equal(parsePnpmInstallCache('Progress: resolved 12, reused 0, downloaded 0, added 12\n').status, 'miss')
    assert.equal(parsePnpmInstallCache('Done in 200ms\n').status, 'unknown')
})

test('Turbo log parsing records per-task evidence and rejects generic cache wording', () => {
    const parsed = parseTurboLogCache(
        '\u001b[32mpkg#build:\u001b[0m cache hit, 1/1 logs shown\npkg#test: cache miss, 0/1 logs shown\npkg#lint: cache bypass\nCached: 1/2, 50.0%\n'
    )
    assert.equal(parsed.source, 'turbo-log')
    assert.deepEqual(
        { hit: parsed.hit, miss: parsed.miss, bypassed: parsed.bypassed, unknown: parsed.unknown },
        { hit: 1, miss: 1, bypassed: 1, unknown: 0 }
    )
    assert.deepEqual(parsed.tasks, [
        { taskId: 'pkg#build', status: 'hit' },
        { taskId: 'pkg#lint', status: 'bypassed' },
        { taskId: 'pkg#test', status: 'miss' }
    ])
    assert.deepEqual(parsed.summary, { cached: 1, total: 2, percent: 50 })
    assert.equal(parseTurboLogCache('cache hit\nCached: 1/1, 100.0%\n').source, 'unavailable')
    assert.equal(parseTurboLogCache('pkg#build: cache hit\npkg#build: cache miss\n').tasks[0].status, 'unknown')
})

const warmEvaluation = (overrides = {}) => ({
    cacheState: 'warm',
    id: 'build-full',
    repository: 'platformo',
    environment: 'environment-1',
    args: ['exec', 'turbo', 'run', 'build'],
    observedCache: parseTurboLogCache('pkg#build: cache hit\n'),
    expectedCacheTasks: [{ taskId: 'pkg#build', cacheStatus: 'hit' }],
    allowlist: [],
    ...overrides
})

test('warm Turbo cache decisions require hits, exact dry-run coverage and explicit misses', () => {
    assert.equal(evaluateWarmCacheReuse(warmEvaluation()).status, 'passed')
    assert.equal(evaluateWarmCacheReuse(warmEvaluation({ cacheState: 'cold' })).status, 'not-required')
    assert.equal(evaluateWarmCacheReuse(warmEvaluation({ observedCache: parseTurboLogCache('pkg#build: cache miss\n') })).status, 'failed')
    assert.equal(
        evaluateWarmCacheReuse(
            warmEvaluation({ observedCache: parseTurboLogCache('pkg#build: cache miss\n'), allowlist: ['platformo/pkg#build'] })
        ).status,
        'passed'
    )
    assert.equal(
        evaluateWarmCacheReuse(
            warmEvaluation({
                observedCache: parseTurboLogCache('pkg#build: cache miss\n'),
                allowlist: ['environment-2/platformo/pkg#build']
            })
        ).status,
        'failed'
    )
    assert.equal(evaluateWarmCacheReuse(warmEvaluation({ observedCache: parseTurboLogCache('') })).status, 'failed')
    assert.equal(evaluateWarmCacheReuse(warmEvaluation({ observedCache: parseTurboLogCache('other#build: cache hit\n') })).status, 'failed')
})

test('warm Turbo decisions accept only corroborated or explicitly allowed bypasses', () => {
    const bypass = parseTurboLogCache('pkg#build: cache bypass\n')
    assert.equal(
        evaluateWarmCacheReuse(
            warmEvaluation({ observedCache: bypass, expectedCacheTasks: [{ taskId: 'pkg#build', cacheStatus: 'bypass' }] })
        ).status,
        'passed'
    )
    assert.equal(evaluateWarmCacheReuse(warmEvaluation({ observedCache: bypass })).status, 'failed')
    assert.equal(evaluateWarmCacheReuse(warmEvaluation({ observedCache: bypass, allowlist: ['platformo/pkg#build'] })).status, 'passed')
})

test('warm install decisions distinguish proven hits, legitimate misses and absent evidence', () => {
    const install = (observedCache, allowlist = []) =>
        evaluateWarmCacheReuse({
            cacheState: 'warm',
            id: 'install',
            repository: 'mmoomm',
            environment: 'environment-1',
            args: ['install'],
            observedCache,
            allowlist
        })
    assert.equal(install(parsePnpmInstallCache('Already up to date\n')).status, 'passed')
    assert.equal(install(parsePnpmInstallCache('Progress: resolved 2, reused 2, downloaded 0, added 0\n')).status, 'passed')
    assert.equal(install(parsePnpmInstallCache('Progress: resolved 2, reused 1, downloaded 1, added 1\n')).status, 'failed')
    assert.equal(
        install(parsePnpmInstallCache('Progress: resolved 2, reused 1, downloaded 1, added 1\n'), ['mmoomm/install']).status,
        'passed'
    )
    assert.equal(install(parsePnpmInstallCache('Done in 100ms\n'), ['mmoomm/install']).status, 'failed')
    assert.equal(evaluateWarmCacheReuse(warmEvaluation({ id: 'integration', args: ['node', 'integration.mjs'] })).status, 'not-applicable')
})

test('warm cache-miss allowances are exact, repeatable and reject wildcards or command-wide exceptions', () => {
    assert.equal(validateWarmCacheMissTarget('platformo/install'), 'platformo/install')
    assert.equal(validateWarmCacheMissTarget('environment-2/platformo/@scope/pkg#build'), 'environment-2/platformo/@scope/pkg#build')
    for (const target of ['platformo', 'platformo/*', 'platformo/build-full', 'other/install', 'platformo/pkg#build/extra']) {
        assert.throws(() => validateWarmCacheMissTarget(target), /exact repository/u, target)
    }
    const parsed = parsePerformanceArguments([
        ...validArguments,
        '--allow-warm-cache-miss',
        'platformo/install',
        '--allow-warm-cache-miss=environment-1/mmoomm/@scope/pkg#test'
    ])
    assert.deepEqual(parsed.warmCacheMissAllowlist, ['environment-1/mmoomm/@scope/pkg#test', 'platformo/install'])
})

test('unused warm cache-miss allowances fail closed after environment-specific expansion', () => {
    const allowlist = ['platformo/install', 'environment-1/mmoomm/pkg#build', 'environment-2/contracts/install']
    assert.deepEqual(findUnusedWarmCacheMissAllowances(allowlist, 'environment-1', new Set(['environment-1/platformo/install'])), [
        'environment-1/mmoomm/pkg#build'
    ])
    assert.deepEqual(findUnusedWarmCacheMissAllowances(allowlist, 'environment-2', new Set(['environment-2/platformo/install'])), [
        'environment-2/contracts/install'
    ])
})
