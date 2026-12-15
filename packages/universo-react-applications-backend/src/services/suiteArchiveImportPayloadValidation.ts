import { createHash } from 'node:crypto'
import {
    PLAYCANVAS_PROJECT_FILE_BASE64_MAX_CHARS,
    PLAYCANVAS_PROJECT_FILE_MAX_BYTES,
    decodeLayoutConfigEnvelope,
    isWorkspaceModePolicy,
    parseApplicationLayoutConfig,
    uuidV7Schema
} from '@universo-react/types'
import { applicationReleaseBundleSchema } from '../routes/sync/syncTypes'
import type { ApplicationReleaseBundle } from './applicationReleaseBundle'
import type { SuiteArchiveImportBlocker } from './suiteArchiveImportSchema'
import { SuiteArchiveImportValidationError, type JsonRecord } from './suiteArchiveImportContracts'
import { addBlocker, asRecord, stableJson } from './suiteArchiveImportValidationUtils'

const MAX_RELEASE_JSON_BYTES = 64 * 1024 * 1024

const MAX_RELEASE_JSON_DEPTH = 64

const MAX_RELEASE_JSON_NODES = 250_000
const MAX_LAYOUT_NAME_CHARACTERS = 256
const MAX_LAYOUT_DESCRIPTION_CHARACTERS = 4_096
const MAX_LAYOUT_LOCALES = 16

export const SHA256_PATTERN = /^[a-f0-9]{64}$/u

const UNSAFE_JSON_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

export const NESTED_ARCHIVE_MEDIA_TYPES = new Set([
    'application/zip',
    'application/x-zip-compressed',
    'application/x-tar',
    'application/gzip',
    'application/x-gzip',
    'application/x-7z-compressed',
    'application/vnd.rar',
    'application/x-bzip2',
    'application/x-xz',
    'application/zstd'
])

const EXECUTABLE_OR_PRODUCT_KEYS = new Set([
    'action',
    'actions',
    'artifacthash',
    'browseradapter',
    'browserui',
    'clientbundle',
    'code',
    'eventbindings',
    'executable',
    'module',
    'modules',
    'packageimports',
    'packages',
    'playcanvas',
    'playcanvasprojects',
    'playcanvasruntimemanifests',
    'productid',
    'productversion',
    'runtimepolicy',
    'scene',
    'scenes',
    'schemafingerprint',
    'script',
    'scripts',
    'serverbundle',
    'sourcecode'
])

const BINARY_OR_ARCHIVE_KEYS = new Set(['asset', 'assets', 'archive', 'base64', 'binary', 'blob', 'bytes', 'filecontent', 'wasm', 'zip'])

const SECRET_KEY_PATTERN = /(?:accesskey|apikey|authorization|credential|password|privatekey|secret|token)/u

const APPLICATION_SNAPSHOT_KEYS = new Set([
    'constants',
    'defaultLayoutId',
    'elements',
    'entities',
    'entityTypeDefinitions',
    'fixedValues',
    'layoutWidgetOverrides',
    'layoutZoneWidgets',
    'layouts',
    'optionValues',
    'scopedLayouts',
    'settings',
    'sharedComponents',
    'sharedEntityOverrides',
    'sharedFixedValues',
    'sharedOptionValues',
    'systemFields',
    'versionEnvelope'
])

const PLAYCANVAS_SNAPSHOT_ROOT_SECTIONS = new Set(['playcanvasprojects', 'playcanvasruntimemanifests'])

const isCanonicalMetahubRuntimePolicy = (value: unknown): boolean => {
    const policy = asRecord(value)
    return policy !== null && Object.keys(policy).length === 1 && isWorkspaceModePolicy(policy.workspaceMode)
}

const hasUnsupportedControlCharacter = (text: string): boolean => {
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index)
        if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) return true
    }
    return false
}

const isSafeArchiveLayoutLocalizedText = (value: unknown, maxCharacters: number): boolean => {
    const localizedText = asRecord(value)
    if (!localizedText || Object.keys(localizedText).length > MAX_LAYOUT_LOCALES) return false

    return Object.entries(localizedText).every(
        ([locale, text]) =>
            /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/u.test(locale) &&
            typeof text === 'string' &&
            text.length <= maxCharacters &&
            !hasUnsupportedControlCharacter(text)
    )
}

const PLAYCANVAS_SNAPSHOT_DATA_KEYS = new Set([
    'artifacthash',
    'asset',
    'assets',
    'playcanvas',
    'playcanvasprojects',
    'playcanvasruntimemanifests',
    'scene',
    'scenes',
    'script',
    'scripts'
])

const PLAYCANVAS_EXECUTABLE_DATA_KEYS = new Set([
    'code',
    'dataurl',
    'ecmascript',
    'javascript',
    'module',
    'modules',
    'package',
    'packages',
    'scriptcode',
    'scripttext',
    'source',
    'sourcecode',
    'sourcecontent',
    'sourcecontentbase64',
    'sourcefilecontent',
    'wasm'
])

const PLAYCANVAS_SNAPSHOT_IMAGE_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp'
}

type VerifiedPlayCanvasInlineContent = { kind: 'json'; value: unknown } | { kind: 'image' }

/** JSON.parse accepts duplicate object keys and silently keeps the last value; reject that ambiguity. */
export const assertNoDuplicateJsonObjectKeys = (
    jsonText: string,
    duplicateKeyCode: string,
    complexityCode: string,
    invalidJsonCode = 'INVALID_RELEASE_BUNDLE_JSON'
): void => {
    let offset = 0
    let nodeCount = 0
    const skipWhitespace = (): void => {
        while (offset < jsonText.length && /\s/u.test(jsonText[offset] ?? '')) offset += 1
    }
    const readString = (): string => {
        const start = offset
        offset += 1
        let escaped = false
        while (offset < jsonText.length) {
            const character = jsonText[offset++]
            if (escaped) escaped = false
            else if (character === '\\') escaped = true
            else if (character === '"') return JSON.parse(jsonText.slice(start, offset)) as string
        }
        throw new SuiteArchiveImportValidationError(422, invalidJsonCode)
    }
    const scanValue = (depth: number): void => {
        nodeCount += 1
        if (depth > MAX_RELEASE_JSON_DEPTH || nodeCount > MAX_RELEASE_JSON_NODES) {
            throw new SuiteArchiveImportValidationError(422, complexityCode)
        }
        skipWhitespace()
        const token = jsonText[offset]
        if (token === '{') {
            offset += 1
            skipWhitespace()
            const keys = new Set<string>()
            if (jsonText[offset] === '}') {
                offset += 1
                return
            }
            while (offset < jsonText.length) {
                skipWhitespace()
                if (jsonText[offset] !== '"') throw new SuiteArchiveImportValidationError(422, invalidJsonCode)
                const key = readString()
                if (keys.has(key)) throw new SuiteArchiveImportValidationError(422, duplicateKeyCode)
                keys.add(key)
                skipWhitespace()
                offset += 1 // JSON.parse has already validated the required colon.
                scanValue(depth + 1)
                skipWhitespace()
                const delimiter = jsonText[offset++]
                if (delimiter === '}') return
                if (delimiter !== ',') throw new SuiteArchiveImportValidationError(422, invalidJsonCode)
            }
            throw new SuiteArchiveImportValidationError(422, invalidJsonCode)
        }
        if (token === '[') {
            offset += 1
            skipWhitespace()
            if (jsonText[offset] === ']') {
                offset += 1
                return
            }
            while (offset < jsonText.length) {
                scanValue(depth + 1)
                skipWhitespace()
                const delimiter = jsonText[offset++]
                if (delimiter === ']') return
                if (delimiter !== ',') throw new SuiteArchiveImportValidationError(422, invalidJsonCode)
            }
            throw new SuiteArchiveImportValidationError(422, invalidJsonCode)
        }
        if (token === '"') {
            readString()
            return
        }
        const primitiveStart = offset
        while (offset < jsonText.length && !/[\s,\]}]/u.test(jsonText[offset] ?? '')) offset += 1
        if (offset === primitiveStart) throw new SuiteArchiveImportValidationError(422, invalidJsonCode)
    }

    scanValue(0)
    skipWhitespace()
    if (offset !== jsonText.length) throw new SuiteArchiveImportValidationError(422, invalidJsonCode)
}

const verifyPlayCanvasInlineContent = (reference: unknown, encodedContent: unknown): VerifiedPlayCanvasInlineContent | null => {
    const file = asRecord(reference)
    if (
        !file ||
        (file.provider !== 'local' && file.provider !== 's3') ||
        file.root !== 'playcanvas-projects' ||
        typeof file.path !== 'string' ||
        file.path.length > 512 ||
        file.path.includes('\\') ||
        file.path.includes('%') ||
        !Number.isSafeInteger(file.size) ||
        (file.size as number) < 1 ||
        (file.size as number) > PLAYCANVAS_PROJECT_FILE_MAX_BYTES ||
        typeof file.hash !== 'string' ||
        !SHA256_PATTERN.test(file.hash) ||
        typeof encodedContent !== 'string' ||
        encodedContent.length === 0 ||
        encodedContent.length > PLAYCANVAS_PROJECT_FILE_BASE64_MAX_CHARS ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encodedContent)
    ) {
        return null
    }

    const pathSegments = file.path.split('/')
    if (
        pathSegments.length < 4 ||
        pathSegments[0] !== 'playcanvas-projects' ||
        !uuidV7Schema.safeParse(pathSegments[1]).success ||
        pathSegments.slice(2).some((segment) => segment.length === 0 || segment === '.' || segment === '..')
    ) {
        return null
    }

    const mime = file.mime
    const extension = file.path.slice(file.path.lastIndexOf('.')).toLowerCase()
    const isJson = mime === 'application/json' && extension === '.json'
    const isImage = typeof mime === 'string' && PLAYCANVAS_SNAPSHOT_IMAGE_MIME_BY_EXTENSION[extension] === mime
    if (!isJson && !isImage) return null

    const bytes = Buffer.from(encodedContent, 'base64')
    if (
        bytes.byteLength !== file.size ||
        bytes.toString('base64') !== encodedContent ||
        createHash('sha256').update(bytes).digest('hex') !== file.hash
    ) {
        return null
    }
    if (isImage) return { kind: 'image' }

    let jsonText: string
    let jsonValue: unknown
    try {
        jsonText = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        assertNoDuplicateJsonObjectKeys(
            jsonText,
            'DUPLICATE_PLAYCANVAS_SNAPSHOT_FILE_KEY',
            'RELEASE_BUNDLE_COMPLEXITY_LIMIT_EXCEEDED',
            'INVALID_PLAYCANVAS_SNAPSHOT_FILE_JSON'
        )
        jsonValue = JSON.parse(jsonText) as unknown
    } catch (error) {
        if (error instanceof SuiteArchiveImportValidationError) throw error
        throw new SuiteArchiveImportValidationError(422, 'INVALID_PLAYCANVAS_SNAPSHOT_FILE_JSON')
    }
    if (!jsonValue || typeof jsonValue !== 'object') {
        throw new SuiteArchiveImportValidationError(422, 'INVALID_PLAYCANVAS_SNAPSHOT_FILE_JSON')
    }
    return { kind: 'json', value: jsonValue }
}

export const validatePlayCanvasRestoreFileReferences = (snapshot: JsonRecord, blockers: SuiteArchiveImportBlocker[]): void => {
    const playCanvasProjects = asRecord(snapshot.playcanvasProjects)
    if (!playCanvasProjects) return

    const pending: unknown[] = [playCanvasProjects]
    while (pending.length > 0) {
        const current = pending.pop()
        if (!current || typeof current !== 'object') continue

        const entries = Array.isArray(current) ? current.map((value) => [null, value] as const) : Object.entries(current as JsonRecord)
        const currentRecord = Array.isArray(current) ? {} : asRecord(current) ?? {}
        const expectedProjectId = typeof currentRecord.projectId === 'string' ? currentRecord.projectId : null
        for (const [key, value] of entries) {
            if (key === 'file' || key === 'payloadFile') {
                const file = asRecord(value)
                const pathSegments = typeof file?.path === 'string' ? file.path.split('/') : []
                const pathIsSafe =
                    typeof file?.path === 'string' &&
                    file.path.length <= 512 &&
                    !file.path.includes('\\') &&
                    !file.path.includes('%') &&
                    !file.path.includes('\0') &&
                    pathSegments.length >= 4 &&
                    pathSegments[0] === 'playcanvas-projects' &&
                    uuidV7Schema.safeParse(pathSegments[1]).success &&
                    pathSegments.slice(2).every((segment) => segment.length > 0 && !segment.startsWith('.')) &&
                    (!expectedProjectId || pathSegments[1] === expectedProjectId)
                const hasRequiredContent = file?.status === 'missing' || typeof file?.snapshotContentBase64 === 'string'
                if (
                    value !== null &&
                    value !== undefined &&
                    (!file || file.provider !== 'local' || file.root !== 'playcanvas-projects' || !pathIsSafe || !hasRequiredContent)
                ) {
                    addBlocker(
                        blockers,
                        'ARCHIVED_BINARY_CONTENT_UNSUPPORTED',
                        'Every PlayCanvas restore file must use a safe local path and include required bytes because the target host cannot resolve external storage references.'
                    )
                }
                continue
            }
            if (value && typeof value === 'object') pending.push(value)
        }
    }
}

export const assertJsonPayloadComplexity = (root: unknown): void => {
    const pending: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }]
    let nodeCount = 0
    while (pending.length > 0) {
        const current = pending.pop()!
        nodeCount += 1
        if (nodeCount > MAX_RELEASE_JSON_NODES || current.depth > MAX_RELEASE_JSON_DEPTH) {
            throw new SuiteArchiveImportValidationError(422, 'RELEASE_BUNDLE_COMPLEXITY_LIMIT_EXCEEDED')
        }
        if (!current.value || typeof current.value !== 'object') continue
        const entries = Array.isArray(current.value)
            ? current.value.map((item, index) => [String(index), item] as const)
            : Object.entries(current.value as JsonRecord)
        for (const [key, value] of entries) {
            if (UNSAFE_JSON_KEYS.has(key)) throw new SuiteArchiveImportValidationError(422, 'UNSAFE_RELEASE_BUNDLE_KEY')
            pending.push({ value, depth: current.depth + 1 })
        }
    }
}

export const scanJsonPayload = (
    root: unknown,
    blockers: SuiteArchiveImportBlocker[],
    snapshotRoot = false,
    allowPlayCanvasSnapshotSections = false,
    trustedProductRootSections: ReadonlySet<string> = new Set(),
    allowTrustedPackageCollection = false,
    trustedProductContentPaths: ReadonlySet<string> = new Set(),
    trustedProductIds: ReadonlySet<string> = new Set()
): void => {
    const pending: Array<{
        value: unknown
        depth: number
        path: readonly (string | number)[]
        inPlayCanvasSection: boolean
        inElementsSection: boolean
        parentKey: string | null
    }> = [
        {
            value: root,
            depth: 0,
            path: [],
            inPlayCanvasSection: false,
            inElementsSection: false,
            parentKey: null
        }
    ]
    let nodeCount = 0
    let sawProductMarker = false
    let sawExecutableMarker = false
    let sawBinaryMarker = false
    let sawSecretMarker = false
    let sawUnknownSnapshotKey = false

    while (pending.length > 0) {
        const current = pending.pop()!
        nodeCount += 1
        if (nodeCount > MAX_RELEASE_JSON_NODES || current.depth > MAX_RELEASE_JSON_DEPTH) {
            throw new SuiteArchiveImportValidationError(422, 'RELEASE_BUNDLE_COMPLEXITY_LIMIT_EXCEEDED')
        }

        if (typeof current.value === 'string') {
            if (!trustedProductContentPaths.has(JSON.stringify(current.path))) {
                if (/^data:(?:text|application)\/(?:javascript|ecmascript);base64,/iu.test(current.value)) sawExecutableMarker = true
                if (/^data:[^,]*;base64,/iu.test(current.value)) sawBinaryMarker = true
                if (current.value.length >= 1024 && current.value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/u.test(current.value)) {
                    sawBinaryMarker = true
                }
            }
            continue
        }
        if (!current.value || typeof current.value !== 'object') continue

        const entries = Array.isArray(current.value)
            ? current.value.map((item, index) => [index, item] as const)
            : Object.entries(current.value as JsonRecord)
        for (const [key, value] of entries) {
            const pathKey = JSON.stringify([...current.path, key])
            const normalizedKey = String(key).toLowerCase().replace(/[-_]/gu, '')
            if (UNSAFE_JSON_KEYS.has(String(key))) throw new SuiteArchiveImportValidationError(422, 'UNSAFE_RELEASE_BUNDLE_KEY')
            const isPlayCanvasRootSection =
                allowPlayCanvasSnapshotSections && current.depth === 0 && PLAYCANVAS_SNAPSHOT_ROOT_SECTIONS.has(normalizedKey)
            const isTrustedProductRootSection = current.depth === 0 && trustedProductRootSections.has(normalizedKey)
            const inPlayCanvasSection = current.inPlayCanvasSection || isPlayCanvasRootSection
            const inElementsSection = current.inElementsSection || (current.depth === 0 && normalizedKey === 'elements')
            const isPlayCanvasDataKey = inPlayCanvasSection && PLAYCANVAS_SNAPSHOT_DATA_KEYS.has(normalizedKey)
            const isTrustedProductContentPath = trustedProductContentPaths.has(pathKey)
            const isTrustedPackageCollection = allowTrustedPackageCollection && current.depth === 0 && normalizedKey === 'packages'
            const isCanonicalRuntimePolicy =
                allowPlayCanvasSnapshotSections &&
                current.depth === 0 &&
                normalizedKey === 'runtimepolicy' &&
                isCanonicalMetahubRuntimePolicy(value)
            const isSchemaSemanticControlKey =
                (current.parentKey === 'capabilities' && (normalizedKey === 'actions' || normalizedKey === 'modules')) ||
                (current.parentKey === 'lifecyclecontract' && normalizedKey === 'archive')
            const isDomainElementCodeKey = current.inElementsSection && current.parentKey === 'data' && normalizedKey === 'code'
            const isPlayCanvasEditorSourceFlag =
                inPlayCanvasSection && current.parentKey === 'editordocument' && normalizedKey === 'source' && typeof value === 'boolean'
            const isTrustedPlayCanvasProductId =
                inPlayCanvasSection &&
                String(current.path[0] ?? '')
                    .toLowerCase()
                    .replace(/[-_]/gu, '') === 'playcanvasprojects' &&
                trustedProductRootSections.has('playcanvasprojects') &&
                current.parentKey === 'metadata' &&
                normalizedKey === 'productid' &&
                typeof value === 'string' &&
                trustedProductIds.has(value)
            if (
                inPlayCanvasSection &&
                PLAYCANVAS_EXECUTABLE_DATA_KEYS.has(normalizedKey) &&
                !isTrustedProductContentPath &&
                !isPlayCanvasEditorSourceFlag
            )
                sawExecutableMarker = true
            if (normalizedKey === 'snapshotcontentbase64') {
                if (isTrustedProductContentPath) continue
                const inlineContent = inPlayCanvasSection ? verifyPlayCanvasInlineContent(current.value, value) : null
                if (!inlineContent) sawBinaryMarker = true
                else if (inlineContent.kind === 'json') {
                    pending.push({
                        value: inlineContent.value,
                        depth: current.depth + 1,
                        path: [...current.path, key, '__decodedInlineJson'],
                        inPlayCanvasSection: true,
                        inElementsSection,
                        parentKey: normalizedKey
                    })
                }
                continue
            }
            if (snapshotRoot && current.depth === 0 && !APPLICATION_SNAPSHOT_KEYS.has(String(key))) sawUnknownSnapshotKey = true
            if (
                (!inPlayCanvasSection &&
                    !isTrustedProductRootSection &&
                    (normalizedKey.includes('product') ||
                        normalizedKey.includes('browseradapter') ||
                        normalizedKey.includes('browserui') ||
                        normalizedKey.includes('schemafingerprint'))) ||
                (normalizedKey.includes('playcanvas') &&
                    !inPlayCanvasSection &&
                    !isPlayCanvasRootSection &&
                    !isTrustedProductRootSection) ||
                (normalizedKey.includes('artifacthash') && !isPlayCanvasDataKey && !isTrustedProductRootSection)
            ) {
                sawProductMarker = true
            }
            if (
                EXECUTABLE_OR_PRODUCT_KEYS.has(normalizedKey) &&
                !isPlayCanvasDataKey &&
                !isTrustedProductRootSection &&
                !isTrustedProductContentPath &&
                !isSchemaSemanticControlKey &&
                !isDomainElementCodeKey &&
                !isTrustedPlayCanvasProductId &&
                !isTrustedPackageCollection &&
                !isCanonicalRuntimePolicy
            ) {
                sawExecutableMarker = true
            }
            if (
                BINARY_OR_ARCHIVE_KEYS.has(normalizedKey) &&
                !isPlayCanvasDataKey &&
                !isTrustedProductRootSection &&
                !isTrustedProductContentPath &&
                !isSchemaSemanticControlKey
            )
                sawBinaryMarker = true
            if (SECRET_KEY_PATTERN.test(normalizedKey)) sawSecretMarker = true
            pending.push({
                value,
                depth: current.depth + 1,
                path: [...current.path, key],
                inPlayCanvasSection,
                inElementsSection,
                parentKey: normalizedKey
            })
        }
    }

    if (sawUnknownSnapshotKey) {
        addBlocker(
            blockers,
            'UNSUPPORTED_APPLICATION_SNAPSHOT_SECTION',
            'The application release contains snapshot sections this importer cannot preserve.'
        )
    }
    if (sawProductMarker) {
        addBlocker(
            blockers,
            'PRODUCT_SNAPSHOT_IMPORT_UNSUPPORTED',
            'Product-specific snapshot sections are outside this schema-only import path; host artifact locks are analyzed separately and archived product code is never executed.'
        )
    }
    if (sawExecutableMarker) {
        addBlocker(
            blockers,
            'ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED',
            'This importer does not accept archived modules, scripts, packages, scenes, or executable data URLs.'
        )
    }
    if (sawBinaryMarker) {
        addBlocker(
            blockers,
            'ARCHIVED_BINARY_CONTENT_UNSUPPORTED',
            'This importer accepts no inline binary, nested archive, or undeclared asset payloads.'
        )
    }
    if (sawSecretMarker) {
        addBlocker(
            blockers,
            'ARCHIVED_SECRET_CONTENT_UNSUPPORTED',
            'The release bundle contains fields that may carry credentials or secrets.'
        )
    }
}

const releaseBundleForCanonicalComparison = (candidate: unknown, parsed: unknown): unknown => {
    const candidateRecord = asRecord(candidate)
    const parsedRecord = asRecord(parsed)
    const candidateLayoutState = asRecord(candidateRecord?.applicationLayoutState)
    const parsedLayoutState = asRecord(parsedRecord?.applicationLayoutState)
    if (!candidateRecord || !parsedRecord || !candidateLayoutState || !parsedLayoutState) return parsed

    const comparableLayoutState: JsonRecord = { ...parsedLayoutState }
    for (const collectionKey of ['layouts', 'scopedLayouts'] as const) {
        const candidateLayouts = candidateLayoutState[collectionKey]
        const parsedLayouts = parsedLayoutState[collectionKey]
        if (!Array.isArray(candidateLayouts) || !Array.isArray(parsedLayouts)) continue

        comparableLayoutState[collectionKey] = parsedLayouts.map((parsedLayout, index) => {
            const candidateLayout = asRecord(candidateLayouts[index])
            const parsedLayoutRecord = asRecord(parsedLayout)
            if (!candidateLayout || !parsedLayoutRecord) return parsedLayout

            const comparableLayout: JsonRecord = { ...parsedLayoutRecord }
            for (const optionalKey of ['name', 'description'] as const) {
                if (!Object.prototype.hasOwnProperty.call(candidateLayout, optionalKey)) delete comparableLayout[optionalKey]
            }
            return comparableLayout
        })
    }

    return { ...parsedRecord, applicationLayoutState: comparableLayoutState }
}

export const parseReleaseBundle = (bytes: Uint8Array, blockers: SuiteArchiveImportBlocker[]): ApplicationReleaseBundle => {
    if (bytes.byteLength > MAX_RELEASE_JSON_BYTES) {
        throw new SuiteArchiveImportValidationError(413, 'RELEASE_BUNDLE_SIZE_LIMIT_EXCEEDED')
    }

    let jsonText: string
    let candidate: unknown
    try {
        jsonText = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        let depth = 0
        let inString = false
        let escaped = false
        for (const char of jsonText) {
            if (inString) {
                if (escaped) escaped = false
                else if (char === '\\') escaped = true
                else if (char === '"') inString = false
            } else if (char === '"') inString = true
            else if (char === '{' || char === '[') {
                depth += 1
                if (depth > MAX_RELEASE_JSON_DEPTH)
                    throw new SuiteArchiveImportValidationError(422, 'RELEASE_BUNDLE_COMPLEXITY_LIMIT_EXCEEDED')
            } else if (char === '}' || char === ']') depth -= 1
        }
        candidate = JSON.parse(jsonText) as unknown
    } catch (error) {
        if (error instanceof SuiteArchiveImportValidationError) throw error
        throw new SuiteArchiveImportValidationError(422, 'INVALID_RELEASE_BUNDLE_JSON')
    }

    assertNoDuplicateJsonObjectKeys(jsonText, 'DUPLICATE_RELEASE_BUNDLE_KEY', 'RELEASE_BUNDLE_COMPLEXITY_LIMIT_EXCEEDED')
    const candidateRecord = asRecord(candidate)
    if (!candidateRecord) {
        scanJsonPayload(candidate, blockers)
    } else {
        for (const [key, value] of Object.entries(candidateRecord)) {
            if (key !== 'snapshot' && key !== 'applicationLayoutState') scanJsonPayload({ [key]: value }, blockers)
        }
    }
    const parsed = applicationReleaseBundleSchema.safeParse(candidate)
    if (!parsed.success) {
        throw new SuiteArchiveImportValidationError(422, 'INVALID_OR_NONCANONICAL_RELEASE_BUNDLE')
    }
    if (stableJson(candidate) !== stableJson(releaseBundleForCanonicalComparison(candidate, parsed.data))) {
        throw new SuiteArchiveImportValidationError(422, 'INVALID_OR_NONCANONICAL_RELEASE_BUNDLE')
    }

    const bundle = parsed.data as unknown as ApplicationReleaseBundle
    scanJsonPayload(bundle.snapshot, blockers, true, false)
    if (bundle.applicationLayoutState) {
        for (const layout of [...bundle.applicationLayoutState.layouts, ...(bundle.applicationLayoutState.scopedLayouts ?? [])]) {
            if (
                layout.sourceKind !== 'application' ||
                layout.sourceLayoutId !== null ||
                layout.compositionMode !== 'independent' ||
                layout.baseLayoutId !== null
            ) {
                throw new SuiteArchiveImportValidationError(422, 'INVALID_APPLICATION_LAYOUT_ARCHIVE_STATE')
            }
            if (
                (layout.name !== undefined && !isSafeArchiveLayoutLocalizedText(layout.name, MAX_LAYOUT_NAME_CHARACTERS)) ||
                (layout.description !== undefined &&
                    layout.description !== null &&
                    !isSafeArchiveLayoutLocalizedText(layout.description, MAX_LAYOUT_DESCRIPTION_CHARACTERS))
            ) {
                throw new SuiteArchiveImportValidationError(422, 'INVALID_APPLICATION_LAYOUT_ARCHIVE_STATE')
            }
            scanJsonPayload(
                {
                    ...(layout.name !== undefined ? { name: layout.name } : {}),
                    ...(layout.description !== undefined ? { description: layout.description } : {})
                },
                blockers
            )
            try {
                const decoded = decodeLayoutConfigEnvelope(layout.config ?? {}, { templateKey: layout.templateKey })
                parseApplicationLayoutConfig(layout.templateKey, decoded.rendererConfig)
            } catch {
                throw new SuiteArchiveImportValidationError(422, 'INVALID_APPLICATION_LAYOUT_ARCHIVE_STATE')
            }
        }
    }
    return bundle
}
