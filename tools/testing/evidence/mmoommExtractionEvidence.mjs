import { randomBytes } from 'node:crypto'
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const STATUSES = new Set(['passed', 'failed', 'skipped', 'blocked'])
const SHA_PATTERN = /^[a-f0-9]{40}$/u
const SHA256_PATTERN = /^[a-f0-9]{64}$/u
const TEST_ID_PATTERN = /^[A-Z]+-\d+$/u
const REQUIREMENT_PATTERN = /^RQ-\d+$/u

const fail = (field, message) => {
    throw new Error(`Invalid MMOOMM extraction evidence at ${field}: ${message}`)
}

const requiredText = (value, field, pattern) => {
    if (typeof value !== 'string' || value.trim().length === 0) fail(field, 'expected a non-empty string')
    if (pattern && !pattern.test(value)) fail(field, 'has an invalid format')
    return value
}

const array = (value, field) => {
    if (!Array.isArray(value)) fail(field, 'expected an array')
    return value
}

const stringArray = (value, field, { nonEmpty = false, pattern } = {}) => {
    if (!Array.isArray(value)) fail(field, 'expected an array')
    if (nonEmpty && value.length === 0) fail(field, 'must not be empty')
    const normalized = value.map((entry, index) => requiredText(entry, `${field}[${index}]`, pattern))
    if (new Set(normalized).size !== normalized.length) fail(field, 'contains duplicate values')
    return normalized
}

const timestamp = (value, field) => {
    requiredText(value, field)
    const parsed = Date.parse(value)
    if (!Number.isFinite(parsed)) fail(field, 'expected an ISO timestamp')
    return new Date(parsed).toISOString()
}

const screenshot = (value, index) => {
    const itemPath = `$.screenshots[${index}]`
    const item = record(value, itemPath)
    const allowed = ['testId', 'command', 'platformoRevision', 'mmoommRevision', 'locale', 'theme', 'viewport', 'artifactPath', 'sha256']
    const unknown = Object.keys(item).find((key) => !allowed.includes(key))
    if (unknown) fail(`${itemPath}.${unknown}`, 'unknown field is not accepted')
    requiredText(item.testId, `${itemPath}.testId`, TEST_ID_PATTERN)
    stringArray(item.command, `${itemPath}.command`, { nonEmpty: true })
    requiredText(item.platformoRevision, `${itemPath}.platformoRevision`, SHA_PATTERN)
    requiredText(item.mmoommRevision, `${itemPath}.mmoommRevision`, SHA_PATTERN)
    requiredText(item.locale, `${itemPath}.locale`)
    requiredText(item.theme, `${itemPath}.theme`)
    const viewport = record(item.viewport, `${itemPath}.viewport`)
    const viewportKeys = Object.keys(viewport)
    if (viewportKeys.some((key) => !['width', 'height'].includes(key))) fail(`${itemPath}.viewport`, 'unknown field is not accepted')
    const width = integer(viewport.width, `${itemPath}.viewport.width`, 1, 7680)
    const height = integer(viewport.height, `${itemPath}.viewport.height`, 1, 4320)
    const artifactPath = requiredText(item.artifactPath, `${itemPath}.artifactPath`)
    if (path.isAbsolute(artifactPath) || artifactPath.split(/[\\/]/u).includes('..'))
        fail(`${itemPath}.artifactPath`, 'expected a relative artifact path')
    requiredText(item.sha256, `${itemPath}.sha256`, SHA256_PATTERN)
    return {
        testId: item.testId,
        command: item.command,
        platformoRevision: item.platformoRevision,
        mmoommRevision: item.mmoommRevision,
        locale: item.locale,
        theme: item.theme,
        viewport: { width, height },
        artifactPath,
        sha256: item.sha256
    }
}

const record = (value, field) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field, 'expected an object')
    return value
}

const integer = (value, field, min, max) => {
    if (!Number.isSafeInteger(value) || value < min || value > max) fail(field, `expected an integer between ${min} and ${max}`)
    return value
}

export const validateMmoommExtractionEvidence = (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('$', 'expected an object')
    const allowed = new Set([
        'schemaVersion',
        'testId',
        'requirementIds',
        'command',
        'platformoRevision',
        'mmoommRevision',
        'contractsRevision',
        'environment',
        'node',
        'pnpm',
        'supabaseMode',
        'cacheState',
        'startedAt',
        'finishedAt',
        'exitCode',
        'status',
        'ciRunUrl',
        'artifactPaths',
        'screenshots',
        'skipReason',
        'limitations'
    ])
    const unknown = Object.keys(input).find((key) => !allowed.has(key))
    if (unknown) fail(`$.${unknown}`, 'unknown field is not accepted')
    if (input.schemaVersion !== 1) fail('$.schemaVersion', 'expected 1')
    const testId = requiredText(input.testId, '$.testId', TEST_ID_PATTERN)
    const requirementIds = stringArray(input.requirementIds, '$.requirementIds', { nonEmpty: true, pattern: REQUIREMENT_PATTERN })
    const command = stringArray(input.command, '$.command', { nonEmpty: true })
    const platformoRevision = requiredText(input.platformoRevision, '$.platformoRevision', SHA_PATTERN)
    const mmoommRevision = requiredText(input.mmoommRevision, '$.mmoommRevision', SHA_PATTERN)
    const contractsRevision = requiredText(input.contractsRevision, '$.contractsRevision', SHA_PATTERN)
    const environment = requiredText(input.environment, '$.environment')
    const node = requiredText(input.node, '$.node')
    const pnpm = requiredText(input.pnpm, '$.pnpm')
    const supabaseMode = requiredText(input.supabaseMode, '$.supabaseMode')
    const cacheState = requiredText(input.cacheState, '$.cacheState')
    const startedAt = timestamp(input.startedAt, '$.startedAt')
    const finishedAt = timestamp(input.finishedAt, '$.finishedAt')
    if (Date.parse(finishedAt) < Date.parse(startedAt)) fail('$.finishedAt', 'must not precede startedAt')
    if (!Number.isInteger(input.exitCode)) fail('$.exitCode', 'expected an integer')
    if (!STATUSES.has(input.status)) fail('$.status', 'expected passed, failed, skipped, or blocked')
    if (input.status === 'passed' && input.exitCode !== 0) fail('$.status', 'passed evidence requires exitCode 0')
    if (input.status === 'failed' && input.exitCode === 0) fail('$.status', 'failed evidence requires a non-zero exitCode')
    if (input.status === 'skipped' || input.status === 'blocked') {
        requiredText(input.skipReason, '$.skipReason')
    } else if (input.skipReason !== undefined) {
        requiredText(input.skipReason, '$.skipReason')
    }
    const artifactPaths = stringArray(input.artifactPaths, '$.artifactPaths')
    const screenshots = input.screenshots === undefined ? undefined : array(input.screenshots, '$.screenshots').map(screenshot)
    const limitations = stringArray(input.limitations, '$.limitations')
    const ciRunUrl = input.ciRunUrl === undefined ? undefined : requiredText(input.ciRunUrl, '$.ciRunUrl')
    return {
        schemaVersion: 1,
        testId,
        requirementIds,
        command,
        platformoRevision,
        mmoommRevision,
        contractsRevision,
        environment,
        node,
        pnpm,
        supabaseMode,
        cacheState,
        startedAt,
        finishedAt,
        exitCode: input.exitCode,
        status: input.status,
        ...(ciRunUrl ? { ciRunUrl } : {}),
        artifactPaths,
        ...(screenshots ? { screenshots } : {}),
        ...(input.skipReason !== undefined ? { skipReason: input.skipReason } : {}),
        limitations
    }
}

export const writeMmoommExtractionEvidence = async (outputPath, input) => {
    const evidence = validateMmoommExtractionEvidence(input)
    const destination = path.resolve(outputPath)
    await mkdir(path.dirname(destination), { recursive: true })
    const temporary = path.join(
        path.dirname(destination),
        `.${path.basename(destination)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
    )
    try {
        await writeFile(temporary, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
        await link(temporary, destination)
        await rm(temporary, { force: true })
    } catch (error) {
        await rm(temporary, { force: true })
        throw error
    }
    return evidence
}

export const readMmoommExtractionEvidence = async (evidencePath) =>
    validateMmoommExtractionEvidence(JSON.parse(await readFile(evidencePath, 'utf8')))
