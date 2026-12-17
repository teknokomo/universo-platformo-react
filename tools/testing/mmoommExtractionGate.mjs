import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const MMOOMM_EXTRACTION_GATE_MODES = ['affected', 'integration', 'docs', 'full']
const MAX_PNPM_FILTERS = 200
const PNPM_FILTER_PATTERN = /^\.\.\.@[a-z0-9][a-z0-9._~-]*\/[a-z0-9][a-z0-9._~-]*$/u
const PACKAGE_GATE_COMMANDS = new Set(['test', 'build', 'lint'])
const CONTROL_CHARACTER_PATTERN = new RegExp(String.raw`[\u0000-\u001f\u007f]+`, 'gu')

const singleLine = (value, fallback) => {
    const normalized = String(value ?? '')
        .replace(CONTROL_CHARACTER_PATTERN, ' ')
        .trim()
        .slice(0, 1000)
    return normalized || fallback
}

/** Validate and normalize workspace filters before passing them to PNPM. */
const normalizeMmoommPnpmFilters = (value) => {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PNPM_FILTERS) return null
    const filters = value.map((filter) => String(filter))
    if (filters.some((filter) => !PNPM_FILTER_PATTERN.test(filter))) return null
    return [...new Set(filters)].sort()
}

/** Select a supported gate and fail closed to full for invalid classifier output. */
export const resolveMmoommExtractionGate = (decision) => {
    const mode = decision?.mode
    const reason = singleLine(decision?.reason, 'unspecified')
    if (!MMOOMM_EXTRACTION_GATE_MODES.includes(mode)) {
        return { mode: 'full', reason: `invalid-mode:${singleLine(mode, 'missing')}`, pnpmFilters: [] }
    }
    if (mode === 'docs' || mode === 'full') return { mode, reason, pnpmFilters: [] }
    const pnpmFilters = normalizeMmoommPnpmFilters(decision?.pnpmFilters)
    if (!pnpmFilters) return { mode: 'full', reason: 'invalid-or-missing-pnpm-filters', pnpmFilters: [] }
    return { mode, reason, pnpmFilters }
}

/** Serialize validated gate values as single-line GitHub Actions outputs. */
export const formatMmoommGateOutputs = (gate) =>
    [`mode=${gate.mode}`, `reason=${gate.reason}`, `filters=${JSON.stringify(gate.pnpmFilters)}`].join('\n')

/** Run a package script across the selected dependency/dependent closure, excluding the workspace root. */
export const runMmoommPackageGate = (filters, command, executor = spawnSync) => {
    if (!PACKAGE_GATE_COMMANDS.has(command)) throw new Error(`Unsupported package gate command: ${command}`)
    const selectedFilters = normalizeMmoommPnpmFilters(typeof filters === 'string' ? JSON.parse(filters) : filters)
    if (!selectedFilters) throw new Error('Package gate requires valid classifier PNPM filters')
    const selectors = [...new Set(selectedFilters.map((filter) => `${filter}...`))]
    const args = selectors.flatMap((selector) => ['--filter', selector])
    args.push('--filter', '!.')
    args.push(command)
    const result = executor('pnpm', args, { stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) {
        throw new Error(`Package gate ${command} failed for ${selectedFilters.join(', ')} with status ${result.status ?? 'unknown'}`)
    }
}

const run = () => {
    const command = process.argv[2]
    runMmoommPackageGate(process.env.PNPM_FILTERS, command)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    run()
}
