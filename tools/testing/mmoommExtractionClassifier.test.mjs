import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { classifyMmoommExtractionChanges, collectMmoommExtractionDecision } from './mmoommExtractionClassifier.mjs'
import { formatMmoommGateOutputs, resolveMmoommExtractionGate, runMmoommPackageGate } from './mmoommExtractionGate.mjs'

const repoRoot = path.resolve('.')

const createFixtureRepo = async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'mmoomm-classifier-'))
    await mkdir(path.join(root, 'packages', 'universo-react-types'), { recursive: true })
    await mkdir(path.join(root, 'packages', 'universo-react-utils'), { recursive: true })
    await mkdir(path.join(root, 'packages', 'universo-react-apps-template-mui'), { recursive: true })
    await mkdir(path.join(root, 'docs'), { recursive: true })
    await writeFile(path.join(root, 'packages', 'universo-react-types', 'package.json'), JSON.stringify({ name: '@universo-react/types' }))
    await writeFile(
        path.join(root, 'packages', 'universo-react-utils', 'package.json'),
        JSON.stringify({ name: '@universo-react/utils', dependencies: { '@universo-react/types': 'workspace:*' } })
    )
    await writeFile(
        path.join(root, 'packages', 'universo-react-apps-template-mui', 'package.json'),
        JSON.stringify({ name: '@universo-react/apps-template-mui', dependencies: { '@universo-react/utils': 'workspace:*' } })
    )
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    git('init', '-q')
    git('config', 'user.email', 'classifier@example.test')
    git('config', 'user.name', 'Classifier Test')
    git('add', '.')
    git('commit', '-qm', 'base')
    return { root, git }
}

test('root, lockfile, workspace, Turbo, CI and unknown changes use the full gate', async () => {
    for (const file of [
        'package.json',
        'pnpm-lock.yaml',
        'pnpm-workspace.yaml',
        'turbo.json',
        'tsconfig.build.json',
        '.github/workflows/main.yml',
        '.gitignore',
        'unknown/new-file.ts',
        'packages/not-a-workspace/src/index.ts'
    ]) {
        const result = await classifyMmoommExtractionChanges(repoRoot, [file])
        assert.equal(result.mode, 'full', file)
    }
})

test('ordinary package changes select the changed package and transitive dependents', async () => {
    const result = await classifyMmoommExtractionChanges(repoRoot, ['packages/universo-react-types/src/index.ts'])
    assert.equal(result.mode, 'affected')
    assert.ok(result.packages.includes('@universo-react/types'))
    assert.ok(result.packages.includes('@universo-react/utils'))
    assert.ok(result.packages.includes('@universo-react/apps-template-mui'))
    assert.deepEqual(result.pnpmFilters, ['...@universo-react/types'])
})

test('MMOOMM generator changes select the integration package set and dependents', async () => {
    const result = await classifyMmoommExtractionChanges(repoRoot, ['tools/testing/e2e/support/mmoomm-shadow/run-shadow-plan.ts'])
    assert.equal(result.mode, 'integration')
    assert.ok(result.packages.includes('@universo-react/applications-backend'))
    assert.ok(result.packages.includes('@universo-react/apps-template-mui'))
    assert.ok(result.pnpmFilters.includes('...@universo-react/types'))
})

test('docs-only changes do not run package suites', async () => {
    const result = await classifyMmoommExtractionChanges(repoRoot, ['docs/en/guides/mmoomm-flight-simulator.md'])
    assert.equal(result.mode, 'docs')
    assert.deepEqual(result.packages, [])
})

test('empty, truncated and over-3000-file change sets fail closed to full', async () => {
    const empty = await classifyMmoommExtractionChanges(repoRoot, [])
    assert.equal(empty.mode, 'full')
    const truncated = await classifyMmoommExtractionChanges(repoRoot, ['docs/en/a.md'], { changedFilesTruncated: true })
    assert.equal(truncated.mode, 'full')
    const files = Array.from({ length: 3001 }, (_, index) =>
        index === 3000 ? 'tools/testing/e2e/support/mmoomm-shadow/run-shadow-plan.ts' : `docs/en/${index}.md`
    )
    const large = await classifyMmoommExtractionChanges(repoRoot, files)
    assert.equal(large.mode, 'full')
    assert.equal(large.reason, 'diff-too-large')
})

test('dirty tracked and untracked files are included and renames follow the destination', async () => {
    const { root, git } = await createFixtureRepo()
    try {
        await writeFile(path.join(root, 'packages', 'universo-react-types', 'src.ts'), 'export const changed = true\n')
        await writeFile(path.join(root, 'docs', 'new.md'), 'new\n')
        const decision = await collectMmoommExtractionDecision({
            repoRoot: root,
            base: 'HEAD',
            head: 'HEAD',
            includeDirty: true,
            maxCommits: 1000
        })
        assert.equal(decision.mode, 'affected')
        assert.ok(decision.changedFiles.includes('packages/universo-react-types/src.ts'))
        assert.ok(decision.changedFiles.includes('docs/new.md'))

        git('add', '.')
        git('commit', '-qm', 'tracked')
        const base = git('rev-parse', 'HEAD').trim()
        git('mv', 'docs/new.md', 'docs/renamed.md')
        const renamed = await collectMmoommExtractionDecision({
            repoRoot: root,
            base,
            head: 'HEAD',
            includeDirty: true,
            maxCommits: 1000
        })
        assert.ok(renamed.changedFiles.includes('docs/renamed.md'))
        assert.ok(!renamed.changedFiles.includes('docs/new.md'))
    } finally {
        await rm(root, { recursive: true, force: true })
    }
})

test('tree and merge-base diff modes are explicit and reproducible', async () => {
    const { root, git } = await createFixtureRepo()
    try {
        const base = git('rev-parse', 'HEAD').trim()
        const defaultBranch = git('symbolic-ref', '--short', 'HEAD').trim()
        git('checkout', '-qb', 'feature')
        await writeFile(path.join(root, 'docs', 'feature.md'), 'feature\n')
        git('add', '.')
        git('commit', '-qm', 'feature')
        git('checkout', '-q', defaultBranch)
        await mkdir(path.join(root, 'docs'), { recursive: true })
        await writeFile(path.join(root, 'docs', 'main.md'), 'main\n')
        git('add', '.')
        git('commit', '-qm', 'main')
        const tree = await collectMmoommExtractionDecision({
            repoRoot: root,
            base,
            head: 'feature',
            diffMode: 'tree',
            includeDirty: false
        })
        const mergeBase = await collectMmoommExtractionDecision({
            repoRoot: root,
            base,
            head: 'feature',
            diffMode: 'merge-base',
            includeDirty: false
        })
        assert.deepEqual(tree.changedFiles, ['docs/feature.md'])
        assert.deepEqual(mergeBase.changedFiles, ['docs/feature.md'])
    } finally {
        await rm(root, { recursive: true, force: true })
    }
})

test('too many commits and git read failures fall back to full', async () => {
    const { root, git } = await createFixtureRepo()
    try {
        const base = git('rev-parse', 'HEAD').trim()
        await writeFile(path.join(root, 'docs', 'one.md'), 'one\n')
        git('add', '.')
        git('commit', '-qm', 'one')
        const many = await collectMmoommExtractionDecision({
            repoRoot: root,
            base,
            head: 'HEAD',
            includeDirty: false,
            maxCommits: 0
        })
        assert.equal(many.mode, 'full')
        assert.equal(many.reason, 'too-many-commits')

        const failed = await collectMmoommExtractionDecision({
            repoRoot: root,
            base: 'missing-ref',
            head: 'HEAD',
            includeDirty: false
        })
        assert.equal(failed.mode, 'full')
        assert.match(failed.reason, /^git-read-failed:/u)
    } finally {
        await rm(root, { recursive: true, force: true })
    }
})

test('gate resolver preserves valid selections and fails closed for invalid output', () => {
    const filters = ['...@universo-react/types', '...@universo-react/utils']
    for (const mode of ['affected', 'integration']) {
        assert.deepEqual(resolveMmoommExtractionGate({ mode, reason: 'package-change', pnpmFilters: filters }), {
            mode,
            reason: 'package-change',
            pnpmFilters: filters
        })
    }
    for (const mode of ['docs', 'full']) {
        assert.deepEqual(resolveMmoommExtractionGate({ mode, reason: 'selected', pnpmFilters: filters }), {
            mode,
            reason: 'selected',
            pnpmFilters: []
        })
    }
    for (const mode of [undefined, null, '', 'FULL', 'unknown']) {
        const gate = resolveMmoommExtractionGate({ mode, reason: 'bad' })
        assert.equal(gate.mode, 'full')
        assert.match(gate.reason, /^invalid-mode:/u)
    }
    for (const pnpmFilters of [undefined, [], ['...@universo-react/types; echo unsafe'], ['...@scope/name\nmode=docs']]) {
        const gate = resolveMmoommExtractionGate({ mode: 'affected', reason: 'package-change', pnpmFilters })
        assert.equal(gate.mode, 'full')
        assert.equal(gate.reason, 'invalid-or-missing-pnpm-filters')
    }
})

test('gate outputs are single-line and package gates execute validated argument arrays', () => {
    const gate = resolveMmoommExtractionGate({
        mode: 'integration',
        reason: 'mmoomm\nextraction=unsafe',
        pnpmFilters: ['...@universo-react/types']
    })
    const output = formatMmoommGateOutputs(gate)
    assert.match(output, /^mode=integration\nreason=mmoomm extraction=unsafe\nfilters=/u)
    assert.equal(output.split('\n').length, 3)

    const calls = []
    runMmoommPackageGate(JSON.stringify(['...@universo-react/types', '...@universo-react/utils']), 'test', (...args) => {
        calls.push(args)
        return { status: 0 }
    })
    assert.deepEqual(calls, [
        [
            'pnpm',
            [
                '--filter',
                '...@universo-react/types',
                '--filter',
                '@universo-react/types...',
                '--filter',
                '...@universo-react/utils',
                '--filter',
                '@universo-react/utils...',
                'test'
            ],
            { stdio: 'inherit' }
        ]
    ])
    assert.throws(() => runMmoommPackageGate(['...@universo-react/types'], 'test', () => ({ status: 1 })), /failed for .* status 1/u)
    assert.throws(() => runMmoommPackageGate([], 'test'), /requires valid classifier PNPM filters/u)
    assert.throws(() => runMmoommPackageGate(['...@universo-react/types'], 'shell'), /Unsupported package gate command/u)
})

test('classifier CLI emits validated full fallback outputs for an empty diff', async () => {
    const { root } = await createFixtureRepo()
    const outputPath = path.join(root, 'github-output')
    try {
        execFileSync(
            process.execPath,
            [
                path.resolve('tools/testing/mmoommExtractionClassifier.mjs'),
                '--repo',
                root,
                '--base',
                'HEAD',
                '--head',
                'HEAD',
                '--no-dirty'
            ],
            { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: outputPath } }
        )
        assert.equal(await readFile(outputPath, 'utf8'), 'mode=full\nreason=no-changed-files\nfilters=[]\n')
    } finally {
        await rm(root, { recursive: true, force: true })
    }
})

test('classifier workflow statically wires every mode to a real safe gate', async () => {
    const workflow = await readFile(path.resolve('.github/workflows/mmoomm-extraction-classifier.yml'), 'utf8')
    const jobs = new Map()
    let currentJob = null
    for (const line of workflow.split('\n')) {
        const jobMatch = line.match(/^ {4}([a-z][a-z0-9-]*):$/u)
        if (jobMatch) {
            currentJob = jobMatch[1]
            jobs.set(currentJob, [])
        } else if (currentJob && /^\s+\S/u.test(line)) {
            jobs.get(currentJob).push(line)
        }
    }

    assert.match(jobs.get('classify').join('\n'), /mode: \$\{\{ steps\.classify\.outputs\.mode \}\}/u)
    assert.match(jobs.get('classify').join('\n'), /filters: \$\{\{ steps\.classify\.outputs\.filters \}\}/u)
    const expectedCommands = {
        affected: ['mmoommExtractionGate.mjs test', 'mmoommExtractionGate.mjs build'],
        integration: ['mmoommExtractionGate.mjs test', 'check:mmoomm-app-fixture-contract', 'test:mmoomm-extraction:performance'],
        docs: ['docs:i18n:check', 'docs:gitbook-screenshot-assets:check'],
        full: [
            'pnpm build',
            'pnpm exec turbo run test',
            'check:mmoomm-app-fixture-contract',
            'test:mmoomm-extraction:performance',
            'docs:i18n:check'
        ]
    }
    for (const [mode, commands] of Object.entries(expectedCommands)) {
        const job = jobs.get(mode).join('\n')
        assert.match(job, /^ {8}needs: classify$/mu, mode)
        if (mode === 'full') {
            assert.match(
                job,
                /^ {8}if: always\(\) && needs\.classify\.result == 'success' && \(needs\.classify\.outputs\.mode == 'full' \|\| needs\.classify\.outputs\.mode == ''\)$/mu
            )
        } else {
            assert.match(job, new RegExp(`^        if: needs\\.classify\\.outputs\\.mode == '${mode}'$`, 'mu'), mode)
        }
        if (mode === 'affected' || mode === 'integration') {
            assert.match(job, /PNPM_FILTERS: \$\{\{ needs\.classify\.outputs\.filters \}\}/u, mode)
        }
        for (const command of commands) assert.ok(job.includes(command), `${mode} must run ${command}`)
    }
    assert.doesNotMatch(workflow, /secrets\.|local-supabase|pnpm dev/u)
    for (const action of workflow.matchAll(/uses:\s*(\S+)/gu)) {
        assert.match(action[1], /^[^@]+@[0-9a-f]{40}$/u, `action must be pinned: ${action[1]}`)
    }
    for (const install of workflow.matchAll(/run: pnpm install[^\n]*/gu)) {
        assert.equal(install[0], 'run: pnpm install --frozen-lockfile')
    }
    for (const job of jobs.values()) {
        const text = job.join('\n')
        if (!text.includes('actions/checkout@')) continue
        assert.match(text, /persist-credentials: false/u)
    }
})
