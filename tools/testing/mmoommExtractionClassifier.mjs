import { execFileSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { formatMmoommGateOutputs, resolveMmoommExtractionGate } from './mmoommExtractionGate.mjs'

const MAX_DIFF_FILES = 3000
const MAX_COMMITS = 1000
const DEFAULT_DIFF_TIMEOUT_MS = 120_000

const FULL_ROOT_PATHS = new Set([
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'turbo.json',
    'tsconfig.json',
    'tsconfig.base.json',
    'AGENTS.md',
    'CLAUDE.md',
    '.gitignore',
    '.npmrc'
])

const MMOOMM_INTEGRATION_PACKAGES = [
    '@universo-react/types',
    '@universo-react/utils',
    '@universo-react/apps-template-mui',
    '@universo-react/applications-backend',
    '@universo-react/metahubs-backend',
    '@universo-react/playcanvas-editor-backend',
    '@universo-react/playcanvas-editor-frontend'
]

const isFullRootPath = (file) =>
    FULL_ROOT_PATHS.has(file) || /^tsconfig\..+\.json$/u.test(file) || file.startsWith('.github/') || file === '.gitignore'

const isMmoommPath = (file) => file.toLowerCase().includes('mmoomm')

const isDocsPath = (file) => file.startsWith('docs/') || file.startsWith('README') || /^packages\/[^/]+\/README/u.test(file)

const readWorkspacePackages = async (repoRoot) => {
    const packagesRoot = path.join(repoRoot, 'packages')
    const entries = await readdir(packagesRoot, { withFileTypes: true })
    const manifests = new Map()
    for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const manifestPath = path.join(packagesRoot, entry.name, 'package.json')
        try {
            const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
            if (typeof manifest.name === 'string') {
                manifests.set(manifest.name, {
                    directory: entry.name,
                    dependencies: {
                        ...(manifest.dependencies ?? {}),
                        ...(manifest.devDependencies ?? {}),
                        ...(manifest.optionalDependencies ?? {}),
                        ...(manifest.peerDependencies ?? {})
                    }
                })
            }
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error
        }
    }
    return manifests
}

const expandDependents = (directPackages, manifests) => {
    const expanded = new Set(directPackages)
    const queue = [...directPackages]
    while (queue.length > 0) {
        const dependency = queue.shift()
        for (const [candidate, manifest] of manifests) {
            if (expanded.has(candidate) || !Object.prototype.hasOwnProperty.call(manifest.dependencies, dependency)) continue
            expanded.add(candidate)
            queue.push(candidate)
        }
    }
    return [...expanded].sort()
}

const packageNameFromPath = async (repoRoot, file, manifests) => {
    const relative = file.match(/^packages\/([^/]+)\//u)?.[1]
    if (!relative) return null
    for (const [name, manifest] of manifests) {
        if (manifest.directory === relative) return name
    }
    return null
}

export const classifyMmoommExtractionChanges = async (repoRoot, changedFiles, options = {}) => {
    const files = [...new Set(changedFiles.filter(Boolean))].sort()
    const maxDiffFiles = options.maxDiffFiles ?? MAX_DIFF_FILES
    if (files.length === 0) {
        return { mode: 'full', packages: [], pnpmFilters: [], changedFiles: files, reason: 'no-changed-files' }
    }
    if (options.changedFilesTruncated === true || files.length > maxDiffFiles) {
        return {
            mode: 'full',
            packages: [],
            pnpmFilters: [],
            changedFiles: files,
            reason: options.changedFilesTruncated === true ? 'changed-files-truncated' : 'diff-too-large'
        }
    }
    if (files.some(isFullRootPath)) {
        return { mode: 'full', packages: [], pnpmFilters: [], changedFiles: files, reason: 'root-or-ci-change' }
    }
    if (files.every(isDocsPath)) {
        return { mode: 'docs', packages: [], pnpmFilters: [], changedFiles: files, reason: 'docs-only' }
    }

    const manifests = await readWorkspacePackages(repoRoot)
    const directPackages = new Set()
    let integration = false
    for (const file of files) {
        const packageName = await packageNameFromPath(repoRoot, file, manifests)
        if (packageName) directPackages.add(packageName)
        if (isMmoommPath(file) || file.startsWith('tools/testing/e2e/')) integration = true
        if (!packageName && !isDocsPath(file) && !isMmoommPath(file)) {
            return { mode: 'full', packages: [], pnpmFilters: [], changedFiles: files, reason: `unknown-path:${file}` }
        }
    }

    if (integration) {
        for (const packageName of MMOOMM_INTEGRATION_PACKAGES) directPackages.add(packageName)
    }
    if (directPackages.size === 0) {
        return { mode: 'full', packages: [], pnpmFilters: [], changedFiles: files, reason: 'no-package-match' }
    }

    const packages = expandDependents(directPackages, manifests)
    return {
        mode: integration ? 'integration' : 'affected',
        packages,
        pnpmFilters: [...directPackages].sort().map((name) => `...${name}`),
        changedFiles: files,
        reason: integration ? 'mmoomm-or-e2e-change' : 'package-change'
    }
}

const gitOutput = (repoRoot, args, timeoutMs = DEFAULT_DIFF_TIMEOUT_MS) =>
    execFileSync('git', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024
    })

const gitDiffNames = (repoRoot, base, head, diffMode, timeoutMs) => {
    const range = diffMode === 'merge-base' ? `${base}...${head}` : `${base} ${head}`
    return gitOutput(repoRoot, ['diff', '--name-only', ...range.split(' '), '--'], timeoutMs)
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
}

const dirtyWorktreeNames = (repoRoot, timeoutMs) => {
    const output = gitOutput(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], timeoutMs)
    const entries = output.split('\0')
    const files = []
    for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]
        if (!entry) continue
        const status = entry.slice(0, 2)
        let file = entry.slice(3)
        if (status.includes('R') || status.includes('C')) {
            // Porcelain -z emits the destination path first and the source path
            // second for renames/copies; classification follows the destination.
            index += 1
        }
        if (file) files.push(file)
    }
    return files
}

const commitCount = (repoRoot, base, head, timeoutMs) => {
    const output = gitOutput(repoRoot, ['rev-list', '--count', `${base}..${head}`], timeoutMs)
    const count = Number(output.trim())
    return Number.isInteger(count) && count >= 0 ? count : null
}

const fullDecision = (changedFiles, reason) => ({
    mode: 'full',
    packages: [],
    pnpmFilters: [],
    changedFiles: [...new Set(changedFiles.filter(Boolean))].sort(),
    reason
})

export const collectMmoommExtractionDecision = async (options = {}) => {
    const repoRoot = options.repoRoot ?? process.cwd()
    const base = options.base ?? 'origin/main'
    const head = options.head ?? 'HEAD'
    const diffMode = options.diffMode ?? 'tree'
    const timeoutMs = options.diffTimeoutMs ?? DEFAULT_DIFF_TIMEOUT_MS
    const includeDirty = options.includeDirty ?? true
    const maxCommits = options.maxCommits ?? MAX_COMMITS
    const maxDiffFiles = options.maxDiffFiles ?? MAX_DIFF_FILES

    let committedFiles = []
    let dirtyFiles = []
    try {
        committedFiles = gitDiffNames(repoRoot, base, head, diffMode, timeoutMs)
        dirtyFiles = includeDirty ? dirtyWorktreeNames(repoRoot, timeoutMs) : []
    } catch (error) {
        return fullDecision([...committedFiles, ...dirtyFiles], `git-read-failed:${error?.message ?? String(error)}`)
    }

    const changedFiles = [...new Set([...committedFiles, ...dirtyFiles])].sort()
    if (changedFiles.length > maxDiffFiles) return fullDecision(changedFiles, 'diff-too-large')
    try {
        const count = commitCount(repoRoot, base, head, timeoutMs)
        if (count !== null && count > maxCommits) return fullDecision(changedFiles, 'too-many-commits')
    } catch (error) {
        return fullDecision(changedFiles, `commit-count-failed:${error?.message ?? String(error)}`)
    }
    return classifyMmoommExtractionChanges(repoRoot, changedFiles, { maxDiffFiles })
}

const run = async () => {
    const args = process.argv.slice(2)
    const value = (flag) => {
        const index = args.indexOf(flag)
        return index >= 0 ? args[index + 1] : undefined
    }
    const number = (flag, fallback) => {
        const raw = value(flag)
        if (raw === undefined) return fallback
        const parsed = Number(raw)
        if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${flag} must be a positive integer`)
        return parsed
    }
    const base = value('--base') ?? 'origin/main'
    const head = value('--head') ?? 'HEAD'
    const repoRoot = value('--repo') ?? process.cwd()
    const diffMode = value('--diff-mode') ?? 'tree'
    if (diffMode !== 'tree' && diffMode !== 'merge-base') throw new Error('--diff-mode must be tree or merge-base')
    const includeDirty = !args.includes('--no-dirty')
    const decision = await collectMmoommExtractionDecision({
        repoRoot,
        base,
        head,
        diffMode,
        includeDirty,
        diffTimeoutMs: number('--diff-timeout-ms', DEFAULT_DIFF_TIMEOUT_MS),
        maxCommits: number('--max-commits', MAX_COMMITS),
        maxDiffFiles: number('--max-files', MAX_DIFF_FILES)
    })
    process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`)
    if (process.env.GITHUB_OUTPUT) {
        const { appendFile } = await import('node:fs/promises')
        const gate = resolveMmoommExtractionGate(decision)
        await appendFile(process.env.GITHUB_OUTPUT, `${formatMmoommGateOutputs(gate)}\n`, 'utf8')
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    void run()
}
