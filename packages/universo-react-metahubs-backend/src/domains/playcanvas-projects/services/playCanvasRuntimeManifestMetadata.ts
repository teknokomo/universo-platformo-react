import type { PlayCanvasRuntimeManifest } from '@universo-react/types'
import { computePlayCanvasRuntimeManifestChecksum } from '@universo-react/utils/serialization/playCanvasRuntimeManifest'

import { MetahubValidationError } from '../../shared/domainErrors'

export type PlayCanvasRuntimeManifestMetadataNormalizer = (metadata: unknown) => Record<string, unknown> | undefined

export interface PlayCanvasEditorSceneMetadataProjectionInput {
    metadata: unknown
    entities: readonly unknown[]
}

export type PlayCanvasEditorSceneMetadataProjector = (input: PlayCanvasEditorSceneMetadataProjectionInput) => unknown

export interface PlayCanvasRuntimeManifestSnapshotProjection<TSnapshot> {
    snapshot: TSnapshot
    originalToProjectedChecksums: ReadonlyMap<string, string>
}

const HOST_METADATA_FIELDS = new Set(['generatedFrom', 'sourceProjectChecksum'])
const SOURCE_CHECKSUM_PATTERN = /^[a-f0-9]{64}$/u
const MAX_JSON_DEPTH = 32
const MAX_JSON_NODES = 10000

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

export const createPlayCanvasRuntimeManifestMetadataProjectionError = (reason: string): MetahubValidationError =>
    new MetahubValidationError('PlayCanvas runtime manifest metadata could not be safely projected', {
        messageCode: 'playcanvas.runtime.metadataProjectionInvalid',
        reason
    })

const validateHostMetadataFields = (metadata: Record<string, unknown>): void => {
    if (Object.prototype.hasOwnProperty.call(metadata, 'generatedFrom') && metadata.generatedFrom !== 'playcanvasProjectStorageModel') {
        throw createPlayCanvasRuntimeManifestMetadataProjectionError('generatedFrom is not a recognized host value')
    }
    if (Object.prototype.hasOwnProperty.call(metadata, 'sourceProjectChecksum')) {
        const checksum = metadata.sourceProjectChecksum
        if (typeof checksum !== 'string' || !SOURCE_CHECKSUM_PATTERN.test(checksum)) {
            throw createPlayCanvasRuntimeManifestMetadataProjectionError('sourceProjectChecksum is not a lowercase SHA-256 digest')
        }
    }
}

const validateJsonValue = (value: unknown, seen: WeakSet<object>, state: { nodes: number }, depth: number): void => {
    state.nodes += 1
    if (state.nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) {
        throw createPlayCanvasRuntimeManifestMetadataProjectionError('projected metadata exceeds supported JSON limits')
    }
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return
    if (typeof value === 'number') {
        if (!Number.isFinite(value))
            throw createPlayCanvasRuntimeManifestMetadataProjectionError('projected metadata contains a non-finite number')
        return
    }
    if (typeof value !== 'object')
        throw createPlayCanvasRuntimeManifestMetadataProjectionError('projected metadata contains a non-JSON value')
    if (seen.has(value)) throw createPlayCanvasRuntimeManifestMetadataProjectionError('projected metadata contains a cycle')
    seen.add(value)
    if (Array.isArray(value)) {
        for (const item of value) validateJsonValue(item, seen, state, depth + 1)
    } else {
        if (!isPlainRecord(value))
            throw createPlayCanvasRuntimeManifestMetadataProjectionError('projected metadata contains a non-plain object')
        for (const key of Reflect.ownKeys(value)) {
            if (typeof key !== 'string')
                throw createPlayCanvasRuntimeManifestMetadataProjectionError('projected metadata contains a symbol key')
            const descriptor = Object.getOwnPropertyDescriptor(value, key)
            if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value') || descriptor.enumerable !== true) {
                throw createPlayCanvasRuntimeManifestMetadataProjectionError('projected metadata contains a non-JSON property')
            }
            validateJsonValue(descriptor.value, seen, state, depth + 1)
        }
    }
    seen.delete(value)
}

const cloneValidatedJsonValue = <T>(value: T): T => {
    validateJsonValue(value, new WeakSet(), { nodes: 0 }, 0)
    return JSON.parse(JSON.stringify(value)) as T
}

const createPlayCanvasEditorSceneMetadataProjectionError = (reason: string): MetahubValidationError =>
    new MetahubValidationError('PlayCanvas Editor scene metadata could not be safely projected', {
        messageCode: 'playcanvas.runtime.metadataProjectionInvalid',
        reason
    })

/** Runs only a trusted, optional product projector over metadata and script-free Editor entity summaries. */
export const projectPlayCanvasEditorSceneMetadata = (
    metadata: unknown,
    entities: readonly unknown[],
    projector?: PlayCanvasEditorSceneMetadataProjector
): Record<string, unknown> | undefined => {
    if (!projector) return metadata as Record<string, unknown> | undefined

    let safeMetadata: unknown
    try {
        safeMetadata = metadata === undefined ? undefined : cloneValidatedJsonValue(metadata)
    } catch {
        throw createPlayCanvasEditorSceneMetadataProjectionError('scene metadata is not bounded JSON data')
    }

    const safeEntities = entities.map((entity) => {
        if (!isPlainRecord(entity)) {
            throw createPlayCanvasEditorSceneMetadataProjectionError('scene entity summary is not a plain object')
        }
        try {
            return cloneValidatedJsonValue(entity)
        } catch {
            throw createPlayCanvasEditorSceneMetadataProjectionError('scene entity summary is not bounded JSON data')
        }
    })

    let projected: unknown
    try {
        projected = projector({ metadata: safeMetadata, entities: safeEntities })
    } catch {
        throw createPlayCanvasEditorSceneMetadataProjectionError('trusted product scene metadata projector failed')
    }
    if (projected === undefined) return undefined
    if (!isPlainRecord(projected)) {
        throw createPlayCanvasEditorSceneMetadataProjectionError('trusted product scene metadata projector returned no valid object')
    }
    try {
        return cloneValidatedJsonValue(projected)
    } catch {
        throw createPlayCanvasEditorSceneMetadataProjectionError('projected scene metadata is not bounded JSON data')
    }
}

/** Projects untrusted manifest metadata through a verified product callback or the strict host-only allowlist. */
export const projectPlayCanvasRuntimeManifestMetadata = (
    metadata: unknown,
    normalizer?: PlayCanvasRuntimeManifestMetadataNormalizer
): Record<string, unknown> | undefined => {
    if (metadata === undefined) return undefined

    const sourceRecord = isPlainRecord(metadata) ? metadata : undefined
    validateJsonValue(metadata, new WeakSet(), { nodes: 0 }, 0)
    if (sourceRecord) validateHostMetadataFields(sourceRecord)

    if (!normalizer) {
        if (!sourceRecord) throw createPlayCanvasRuntimeManifestMetadataProjectionError('host-only metadata must be a plain object')
        const unknownFields = Object.keys(sourceRecord).filter((key) => !HOST_METADATA_FIELDS.has(key))
        if (unknownFields.length > 0)
            throw createPlayCanvasRuntimeManifestMetadataProjectionError('product metadata requires a trusted product adapter')
        const hostMetadata = Object.fromEntries(Object.entries(sourceRecord))
        validateJsonValue(hostMetadata, new WeakSet(), { nodes: 0 }, 0)
        return hostMetadata
    }

    let projected: Record<string, unknown> | undefined
    try {
        projected = normalizer(metadata)
    } catch {
        throw createPlayCanvasRuntimeManifestMetadataProjectionError('trusted product metadata normalizer failed')
    }
    if (!isPlainRecord(projected))
        throw createPlayCanvasRuntimeManifestMetadataProjectionError('trusted product metadata normalizer returned no valid object')
    validateHostMetadataFields(projected)
    if (sourceRecord) {
        for (const key of HOST_METADATA_FIELDS) {
            if (key in sourceRecord && projected[key] !== sourceRecord[key]) {
                throw createPlayCanvasRuntimeManifestMetadataProjectionError(
                    `trusted product metadata normalizer changed host field ${key}`
                )
            }
        }
    }
    validateJsonValue(projected, new WeakSet(), { nodes: 0 }, 0)
    return Object.fromEntries(Object.entries(projected))
}

const projectManifest = (
    manifest: Record<string, unknown>,
    normalizer: PlayCanvasRuntimeManifestMetadataNormalizer | undefined,
    checksumProjection: Map<string, string>
): Record<string, unknown> => {
    const projected = { ...manifest }
    if (Object.prototype.hasOwnProperty.call(manifest, 'metadata')) {
        const metadata = projectPlayCanvasRuntimeManifestMetadata(manifest.metadata, normalizer)
        if (metadata === undefined) delete projected.metadata
        else projected.metadata = metadata
    }
    const { checksum: originalChecksum, ...withoutChecksum } = projected
    const checksum = computePlayCanvasRuntimeManifestChecksum(withoutChecksum as Omit<PlayCanvasRuntimeManifest, 'checksum'>)
    if (typeof manifest.checksum === 'string') {
        const previousProjection = checksumProjection.get(manifest.checksum)
        if (previousProjection && previousProjection !== checksum) {
            throw createPlayCanvasRuntimeManifestMetadataProjectionError('identical source checksums produced conflicting projections')
        }
        checksumProjection.set(manifest.checksum, checksum)
    }
    return { ...withoutChecksum, checksum: checksum ?? originalChecksum }
}

/** Projects every PlayCanvas runtime manifest nested in a snapshot and recalculates its checksum. */
export const projectPlayCanvasRuntimeManifestsInSnapshot = <TSnapshot>(
    snapshot: TSnapshot,
    normalizer?: PlayCanvasRuntimeManifestMetadataNormalizer
): PlayCanvasRuntimeManifestSnapshotProjection<TSnapshot> => {
    const checksumProjection = new Map<string, string>()
    const activeDefinitions = new WeakSet<object>()

    const projectDefinitions = (value: unknown): unknown => {
        if (value === null || typeof value !== 'object') return value
        if (activeDefinitions.has(value)) throw createPlayCanvasRuntimeManifestMetadataProjectionError('snapshot contains a cycle')
        activeDefinitions.add(value)
        let result: unknown
        if (Array.isArray(value)) {
            result = value.map(projectDefinitions)
        } else if (isPlainRecord(value)) {
            const entries = Object.entries(value).map(([key, child]) => {
                if ((key === 'runtimeManifests' || key === 'playcanvasRuntimeManifests') && Array.isArray(child)) {
                    return [
                        key,
                        child.map((manifest) => {
                            if (!isPlainRecord(manifest))
                                throw createPlayCanvasRuntimeManifestMetadataProjectionError('runtimeManifests contains an invalid entry')
                            return projectManifest(manifest, normalizer, checksumProjection)
                        })
                    ]
                }
                if (
                    key === 'runtimeManifest' &&
                    isPlainRecord(child) &&
                    typeof child.checksum === 'string' &&
                    typeof child.projectId === 'string' &&
                    Array.isArray(child.assets) &&
                    Array.isArray(child.scripts)
                ) {
                    return [key, projectManifest(child, normalizer, checksumProjection)]
                }
                return [key, projectDefinitions(child)]
            })
            result = Object.fromEntries(entries)
        } else {
            result = value
        }
        activeDefinitions.delete(value)
        return result
    }

    const remapReferences = (value: unknown): unknown => {
        if (value === null || typeof value !== 'object') return value
        if (Array.isArray(value)) return value.map(remapReferences)
        if (!isPlainRecord(value)) return value
        const entries = Object.entries(value).map(([key, child]) => {
            if (key === 'runtimeManifest' && isPlainRecord(child) && typeof child.checksum === 'string') {
                const projectedChecksum = checksumProjection.get(child.checksum)
                if (projectedChecksum) return [key, { ...child, checksum: projectedChecksum }]
            }
            return [key, remapReferences(child)]
        })
        return Object.fromEntries(entries)
    }

    const projectedSnapshot = remapReferences(projectDefinitions(snapshot)) as TSnapshot

    return {
        snapshot: projectedSnapshot,
        originalToProjectedChecksums: checksumProjection
    }
}
