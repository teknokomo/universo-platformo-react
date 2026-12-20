import { isDeepStrictEqual } from 'node:util'
import type { DbExecutor } from '@universo-react/utils'
import { uuidV7Schema, type ApplicationLayoutSnapshot, type ApplicationPublicationCompositionLock } from '@universo-react/types'
import { buildLocalizedContent } from '@universo-react/utils/vlc'
import { findApplicationCopySource } from '../persistence/applicationsStore'
import { insertConnector, insertConnectorPublicationLink } from '../persistence/connectorsStore'
import { loadApplicationPublicationComposition } from '../routes/sync/syncPublicationCompositionLoader'
import { buildApplicationSyncSourceFromBundle, buildApplicationSyncSourceFromPublication } from '../routes/sync/syncReleaseBundleSources'
import type { ApplicationSchemaSyncSource } from '../routes/sync/syncTypes'
import type { LoadPublishedApplicationSyncContext } from './applicationSyncContracts'
import type {
    SuiteArchiveImportApplicationAnalysis,
    SuiteArchiveMetahubRestoreIdMap,
    SuiteArchiveMetahubRestoreIdMappings
} from './suiteArchiveImportService'
import { createApplicationReleaseBundle } from './applicationReleaseBundle'

export interface SuiteArchiveApplicationCompositionIdMap {
    readonly connectorIdsBySourceLinkId: Readonly<Record<string, string>>
    readonly publicationLinkIds: Readonly<Record<string, string>>
    readonly linkVersionsBySourceLinkId: Readonly<Record<string, number>>
}

export interface RemappedSuiteArchiveApplication extends SuiteArchiveImportApplicationAnalysis {
    readonly compositionIdMap: SuiteArchiveApplicationCompositionIdMap
}

type ScopedApplicationLayoutContract = Extract<NonNullable<ApplicationLayoutSnapshot['scopedLayouts']>[number], { scopeKind: 'entity' }>

const isScopedApplicationLayout = (
    layout: NonNullable<ApplicationLayoutSnapshot['scopedLayouts']>[number]
): layout is ScopedApplicationLayoutContract => layout.scopeKind === 'entity' && typeof layout.scopeEntityId === 'string'

const STAGING_KEY = 'suiteArchiveImportStaging'
const RECEIPT_KEY = 'suiteArchiveImport'

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const exactEntityTargetId = (sourceEntityId: string, idMap: SuiteArchiveMetahubRestoreIdMap | null): string => {
    const mappedTargets = Object.values(idMap?.sources ?? {}).flatMap((source) => {
        const targetId = source.restoreMappings.entityIds[sourceEntityId]
        return targetId ? [targetId] : []
    })
    if (mappedTargets.length > 1) throw new Error('SUITE_ARCHIVE_APPLICATION_LAYOUT_SCOPE_TARGET_ENTITY_AMBIGUOUS')
    if (mappedTargets.length === 1) return mappedTargets[0]!
    throw new Error('SUITE_ARCHIVE_APPLICATION_LAYOUT_SCOPE_TARGET_ENTITY_UNRESOLVED')
}

const exactPlayCanvasRestoreMappings = (
    projectId: string,
    idMap: SuiteArchiveMetahubRestoreIdMap | null
): SuiteArchiveMetahubRestoreIdMappings | null => {
    const matches = Object.values(idMap?.sources ?? {}).filter(
        (source) => source.restoreMappings.playCanvasProjectIds[projectId] !== undefined
    )
    if (matches.length > 1) throw new Error('SUITE_ARCHIVE_APPLICATION_LAYOUT_PLAYCANVAS_MAPPING_AMBIGUOUS')
    return matches[0]?.restoreMappings ?? null
}

const remapPlayCanvasRuntimeManifest = (value: unknown, idMap: SuiteArchiveMetahubRestoreIdMap | null): unknown => {
    const binding = asRecord(value)
    if (!binding || binding.source !== 'publishedManifest') return value
    const projectId = typeof binding.projectId === 'string' ? binding.projectId : null
    const sceneId = typeof binding.sceneId === 'string' ? binding.sceneId : null
    const checksum = typeof binding.checksum === 'string' ? binding.checksum : null
    const widgetId = typeof binding.widgetId === 'string' ? binding.widgetId : null
    if (!projectId || !checksum || !widgetId) {
        throw new Error('SUITE_ARCHIVE_APPLICATION_LAYOUT_PLAYCANVAS_BINDING_INVALID')
    }

    const mappings = exactPlayCanvasRestoreMappings(projectId, idMap)
    if (!mappings) throw new Error('SUITE_ARCHIVE_APPLICATION_LAYOUT_PLAYCANVAS_MAPPING_UNRESOLVED')
    const targetProjectId = mappings.playCanvasProjectIds[projectId]
    const targetSceneId = sceneId ? mappings.playCanvasSceneIds[sceneId] : null
    const targetChecksum = mappings.runtimeManifestChecksums[checksum]
    if (!targetProjectId || (sceneId && !targetSceneId) || !targetChecksum) {
        throw new Error('SUITE_ARCHIVE_APPLICATION_LAYOUT_PLAYCANVAS_MAPPING_INCOMPLETE')
    }
    return {
        ...binding,
        projectId: targetProjectId,
        sceneId: targetSceneId,
        checksum: targetChecksum
    }
}

const remapLayoutConfigRuntimeBindings = <T>(value: T, idMap: SuiteArchiveMetahubRestoreIdMap | null): T => {
    if (Array.isArray(value)) {
        return value.map((item) => remapLayoutConfigRuntimeBindings(item, idMap)) as T
    }
    const record = asRecord(value)
    if (!record) return value
    return Object.fromEntries(
        Object.entries(record).map(([key, item]) => [
            key,
            key === 'runtimeManifest' ? remapPlayCanvasRuntimeManifest(item, idMap) : remapLayoutConfigRuntimeBindings(item, idMap)
        ])
    ) as T
}

export const remapApplicationLayoutSnapshotScopes = (
    layoutState: ApplicationLayoutSnapshot,
    idMap: SuiteArchiveMetahubRestoreIdMap | null = null
): ApplicationLayoutSnapshot => {
    const remapLayout = <TLayout extends ApplicationLayoutSnapshot['layouts'][number]>(layout: TLayout): TLayout =>
        ({
            ...layout,
            config: remapLayoutConfigRuntimeBindings(layout.config, idMap),
            widgets: layout.widgets.map((widget) => ({
                ...widget,
                config: remapLayoutConfigRuntimeBindings(widget.config, idMap)
            }))
        } as TLayout)
    const scopedLayouts = layoutState.scopedLayouts ?? []
    const remappedScopedLayouts = scopedLayouts.map((layout) => {
        if (!isScopedApplicationLayout(layout)) throw new Error('SUITE_ARCHIVE_APPLICATION_LAYOUT_SCOPE_INVALID')
        return {
            ...remapLayout(layout),
            scopeEntityId: exactEntityTargetId(layout.scopeEntityId, idMap)
        }
    })
    return {
        ...layoutState,
        layouts: layoutState.layouts.map(remapLayout),
        ...(scopedLayouts.length > 0 ? { scopedLayouts: remappedScopedLayouts } : {})
    }
}

const failRecovery = (recoveryState: string): never => {
    const error = new Error('SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED') as Error & {
        code?: string
        statusCode?: number
        recoveryState?: string
    }
    error.code = 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED'
    error.statusCode = 409
    error.recoveryState = recoveryState
    throw error
}

const parseCompositionIdMap = (value: unknown, sourceLinkIds: readonly string[]): SuiteArchiveApplicationCompositionIdMap | null => {
    const record = asRecord(value)
    const connectorIds = asRecord(record?.connectorIdsBySourceLinkId)
    const publicationLinkIds = asRecord(record?.publicationLinkIds)
    const linkVersions = asRecord(record?.linkVersionsBySourceLinkId)
    if (!connectorIds || !publicationLinkIds || !linkVersions) return null
    const expected = [...sourceLinkIds].sort()
    if (
        Object.keys(connectorIds).sort().join('\u0000') !== expected.join('\u0000') ||
        Object.keys(publicationLinkIds).sort().join('\u0000') !== expected.join('\u0000') ||
        Object.keys(linkVersions).sort().join('\u0000') !== expected.join('\u0000')
    ) {
        return null
    }
    const connectorIdsBySourceLinkId: Record<string, string> = {}
    const verifiedPublicationLinkIds: Record<string, string> = {}
    const linkVersionsBySourceLinkId: Record<string, number> = {}
    for (const sourceLinkId of expected) {
        const connectorId = connectorIds[sourceLinkId]
        const linkId = publicationLinkIds[sourceLinkId]
        const linkVersion = linkVersions[sourceLinkId]
        if (
            typeof connectorId !== 'string' ||
            !uuidV7Schema.safeParse(connectorId).success ||
            typeof linkId !== 'string' ||
            !uuidV7Schema.safeParse(linkId).success ||
            typeof linkVersion !== 'number' ||
            !Number.isSafeInteger(linkVersion) ||
            linkVersion < 1
        ) {
            return null
        }
        connectorIdsBySourceLinkId[sourceLinkId] = connectorId
        verifiedPublicationLinkIds[sourceLinkId] = linkId
        linkVersionsBySourceLinkId[sourceLinkId] = linkVersion
    }
    if (
        new Set(Object.values(connectorIdsBySourceLinkId)).size !== expected.length ||
        new Set(Object.values(verifiedPublicationLinkIds)).size !== expected.length
    ) {
        return null
    }
    return {
        connectorIdsBySourceLinkId,
        publicationLinkIds: verifiedPublicationLinkIds,
        linkVersionsBySourceLinkId
    }
}

const verifyPersistedCompositionIdMap = async (
    tx: DbExecutor,
    input: {
        applicationId: string
        map: SuiteArchiveApplicationCompositionIdMap
        directSources: readonly { origin: { kind: 'connector'; linkId: string }; sourceId: string }[]
        targetBySourceId: ReadonlyMap<string, NonNullable<SuiteArchiveMetahubRestoreIdMap['sources'][string]>>
    }
): Promise<void> => {
    for (const [sortOrder, source] of input.directSources.entries()) {
        const targetSource = input.targetBySourceId.get(source.sourceId)
        const connectorId = input.map.connectorIdsBySourceLinkId[source.origin.linkId]
        const linkId = input.map.publicationLinkIds[source.origin.linkId]
        const linkVersion = input.map.linkVersionsBySourceLinkId[source.origin.linkId]
        if (!targetSource || !connectorId || !linkId || !linkVersion) return failRecovery('connector-mapping-invalid')
        const rows = await tx.query<{
            connectorId: string
            linkId: string
            linkVersion: number
            connectorSortOrder: number
            linkSortOrder: number
            schemaOptions: Record<string, unknown>
        }>(
            `SELECT connector.id AS "connectorId",
                    link.id AS "linkId",
                    link._upl_version AS "linkVersion",
                    connector.sort_order AS "connectorSortOrder",
                    link.sort_order AS "linkSortOrder",
                    link.schema_options AS "schemaOptions"
             FROM applications.obj_connectors AS connector
             INNER JOIN applications.rel_connector_publications AS link
               ON link.connector_id = connector.id
              AND link.id = $3
              AND link.publication_id = $4
              AND link._upl_deleted = false
              AND link._app_deleted = false
             WHERE connector.id = $1
               AND connector.application_id = $2
               AND connector._upl_deleted = false
               AND connector._app_deleted = false
             LIMIT 1
             FOR SHARE OF connector, link`,
            [connectorId, input.applicationId, linkId, targetSource.publicationId]
        )
        const row = rows[0]
        if (
            !row ||
            row.connectorId !== connectorId ||
            row.linkId !== linkId ||
            row.linkVersion !== linkVersion ||
            row.connectorSortOrder !== sortOrder ||
            row.linkSortOrder !== 0 ||
            !row.schemaOptions ||
            Object.keys(row.schemaOptions).length !== 0
        ) {
            failRecovery('connector-mapping-target-missing-or-changed')
        }
    }
}

/** Recreates target connector links and rebuilds the release bundle with target metahub identities. */
export const remapSuiteArchiveApplication = async (input: {
    executor: DbExecutor
    userId: string
    targetApplicationId: string
    operationId: string
    archiveSha256: string
    source: SuiteArchiveImportApplicationAnalysis
    idMap: SuiteArchiveMetahubRestoreIdMap | null
    loadPublishedApplicationSyncContext?: LoadPublishedApplicationSyncContext
}): Promise<RemappedSuiteArchiveApplication> => {
    const { source } = input
    const sourceLock = source.bundle.manifest.sourceCompositionLock
    const connectorIdsBySourceLinkId: Record<string, string> = {}
    const publicationLinkIds: Record<string, string> = {}
    const linkVersionsBySourceLinkId: Record<string, number> = {}
    let syncSource: ApplicationSchemaSyncSource | null = null

    if (source.sourceKind === 'publication') {
        const graphLock = sourceLock?.sourceGraphLock
        if (!sourceLock || !graphLock || !input.idMap) throw new Error('SUITE_ARCHIVE_SOURCE_ID_MAP_REQUIRED')
        const graphSources = graphLock.sources
        const graphBySourceId = new Map(graphSources.map((entry) => [entry.sourceId, entry]))
        const targetBySourceId = new Map<string, NonNullable<SuiteArchiveMetahubRestoreIdMap['sources'][string]>>()
        for (const entry of graphSources) {
            const target = input.idMap.sources[entry.sourceId]
            if (!target) throw new Error('SUITE_ARCHIVE_SOURCE_ID_MAP_INCOMPLETE')
            targetBySourceId.set(entry.sourceId, target)
            for (const dependency of entry.dependencies) {
                if (!graphBySourceId.has(dependency.sourceId) || !input.idMap.sources[dependency.sourceId]) {
                    throw new Error('SUITE_ARCHIVE_SOURCE_ID_MAP_INCOMPLETE')
                }
            }
        }

        type ConnectorSource = (typeof graphSources)[number] & {
            origin: Extract<(typeof graphSources)[number]['origin'], { kind: 'connector' }>
        }
        const directSources = graphSources
            .filter((entry): entry is ConnectorSource => entry.origin.kind === 'connector')
            .slice()
            .sort((left, right) => {
                if (left.origin.kind !== 'connector' || right.origin.kind !== 'connector') return 0
                return (
                    left.origin.connectorSortOrder - right.origin.connectorSortOrder ||
                    left.origin.publicationSortOrder - right.origin.publicationSortOrder ||
                    left.origin.linkId.localeCompare(right.origin.linkId)
                )
            })
        const graphRootByLinkId = new Map(
            directSources.flatMap((entry) => (entry.origin.kind === 'connector' ? [[entry.origin.linkId, entry] as const] : []))
        )
        if (directSources.length !== sourceLock.sources.length) throw new Error('SUITE_ARCHIVE_SOURCE_ROOT_PROJECTION_INVALID')
        for (const directSource of sourceLock.sources) {
            const graphRoot = graphRootByLinkId.get(directSource.linkId)
            if (
                !graphRoot ||
                graphRoot.origin.kind !== 'connector' ||
                graphRoot.origin.connectorId !== directSource.connectorId ||
                graphRoot.publicationId !== directSource.publicationId ||
                graphRoot.publicationVersionId !== directSource.publicationVersionId ||
                graphRoot.snapshotHash !== directSource.snapshotHash ||
                graphRoot.origin.connectorSortOrder !== directSource.connectorSortOrder ||
                graphRoot.origin.publicationSortOrder !== directSource.publicationSortOrder
            ) {
                throw new Error('SUITE_ARCHIVE_SOURCE_ROOT_PROJECTION_INVALID')
            }
        }

        if (!input.loadPublishedApplicationSyncContext) throw new Error('SUITE_ARCHIVE_PUBLICATION_LOADER_REQUIRED')
        const remappedCompositionLock = await input.executor.transaction(async (tx) => {
            const targetRows = await tx.query<{ settings: unknown; installedReleaseMetadata: unknown }>(
                `SELECT application.settings, application.installed_release_metadata AS "installedReleaseMetadata"
                 FROM applications.obj_applications AS application
                 WHERE application.id = $1
                   AND application._upl_deleted = false
                   AND application._app_deleted = false
                   AND EXISTS (
                       SELECT 1
                       FROM applications.rel_application_users AS membership
                       WHERE membership.application_id = application.id
                         AND membership.user_id = $2
                         AND membership.role IN ('owner', 'admin')
                         AND membership._upl_deleted = false
                         AND membership._app_deleted = false
                   )
                 FOR UPDATE OF application`,
                [input.targetApplicationId, input.userId]
            )
            const targetRow = targetRows[0]
            if (!targetRow) failRecovery('connector-target-authorization-or-identity-invalid')
            const marker = asRecord(asRecord(targetRow.settings)?.[STAGING_KEY])
            const receipt = asRecord(asRecord(targetRow.installedReleaseMetadata)?.[RECEIPT_KEY])
            const stagedForOperation =
                marker?.operationId === input.operationId &&
                marker.archiveSha256 === input.archiveSha256 &&
                marker.sourceApplicationId === source.sourceApplicationId
            const receiptForOperation =
                receipt?.operationId === input.operationId &&
                receipt.archiveSha256 === input.archiveSha256 &&
                receipt.sourceApplicationId === source.sourceApplicationId
            if (!stagedForOperation && !receiptForOperation) failRecovery('connector-target-operation-mapping-missing')

            const markerMapValue = stagedForOperation ? marker?.compositionIdMap : undefined
            const receiptMapValue = receiptForOperation ? receipt?.compositionIdMap : undefined
            const sourceLinkIds = directSources.map(({ origin }) => origin.linkId)
            const markerMap = markerMapValue === undefined ? null : parseCompositionIdMap(markerMapValue, sourceLinkIds)
            const receiptMap = receiptMapValue === undefined ? null : parseCompositionIdMap(receiptMapValue, sourceLinkIds)
            if ((markerMapValue !== undefined && !markerMap) || (receiptMapValue !== undefined && !receiptMap)) {
                failRecovery('connector-mapping-checkpoint-invalid')
            }
            if (markerMap && receiptMap && JSON.stringify(markerMap) !== JSON.stringify(receiptMap)) {
                failRecovery('connector-mapping-checkpoints-disagree')
            }
            const existingMap = markerMap ?? receiptMap
            if (existingMap) {
                Object.assign(connectorIdsBySourceLinkId, existingMap.connectorIdsBySourceLinkId)
                Object.assign(publicationLinkIds, existingMap.publicationLinkIds)
                Object.assign(linkVersionsBySourceLinkId, existingMap.linkVersionsBySourceLinkId)
                await verifyPersistedCompositionIdMap(tx, {
                    applicationId: input.targetApplicationId,
                    map: existingMap,
                    directSources,
                    targetBySourceId
                })
            } else {
                if (!stagedForOperation) failRecovery('connector-mapping-receipt-missing')
                const existingConnectorRows = await tx.query<{ id: string }>(
                    `SELECT id
                     FROM applications.obj_connectors
                     WHERE application_id = $1
                       AND _upl_deleted = false
                       AND _app_deleted = false
                     LIMIT 1`,
                    [input.targetApplicationId]
                )
                if (existingConnectorRows.length > 0) failRecovery('connector-rows-exist-without-operation-mapping')
                for (const [sortOrder, entry] of directSources.entries()) {
                    if (entry.origin.kind !== 'connector') continue
                    const targetSource = targetBySourceId.get(entry.sourceId)
                    if (!targetSource) throw new Error('SUITE_ARCHIVE_SOURCE_ID_MAP_INCOMPLETE')
                    const connectorName = buildLocalizedContent(
                        { en: `Source ${entry.namespace}`, ru: `Источник ${entry.namespace}` },
                        'en',
                        'en'
                    )!
                    const connector = await insertConnector(tx, {
                        applicationId: input.targetApplicationId,
                        name: connectorName,
                        description: null,
                        sortOrder,
                        userId: input.userId
                    })
                    const link = await insertConnectorPublicationLink(tx, {
                        connectorId: connector.id,
                        publicationId: targetSource.publicationId,
                        sortOrder: 0,
                        schemaOptions: {},
                        userId: input.userId
                    })
                    connectorIdsBySourceLinkId[entry.origin.linkId] = connector.id
                    publicationLinkIds[entry.origin.linkId] = link.id
                    linkVersionsBySourceLinkId[entry.origin.linkId] = link.version
                }
                const compositionIdMap = { connectorIdsBySourceLinkId, publicationLinkIds, linkVersionsBySourceLinkId }
                const updated = await tx.query<{ id: string }>(
                    `UPDATE applications.obj_applications AS application
                     SET settings = jsonb_set(
                         COALESCE(application.settings, '{}'::jsonb),
                         '{${STAGING_KEY}}',
                         COALESCE(application.settings->'${STAGING_KEY}', '{}'::jsonb) || jsonb_build_object('compositionIdMap', $4::jsonb),
                         false
                     ),
                         _upl_updated_by = $2,
                         _upl_updated_at = NOW(),
                         _upl_version = COALESCE(application._upl_version, 1) + 1
                     WHERE application.id = $1
                       AND application._upl_deleted = false
                       AND application._app_deleted = false
                       AND application.settings->'${STAGING_KEY}'->>'operationId' = $3
                       AND application.settings->'${STAGING_KEY}'->>'archiveSha256' = $5
                       AND application.settings->'${STAGING_KEY}'->>'sourceApplicationId' = $6
                       AND EXISTS (
                           SELECT 1
                           FROM applications.rel_application_users AS membership
                           WHERE membership.application_id = application.id
                             AND membership.user_id = $2
                             AND membership.role IN ('owner', 'admin')
                             AND membership._upl_deleted = false
                             AND membership._app_deleted = false
                       )
                     RETURNING application.id`,
                    [
                        input.targetApplicationId,
                        input.userId,
                        input.operationId,
                        JSON.stringify(compositionIdMap),
                        input.archiveSha256,
                        source.sourceApplicationId
                    ]
                )
                if (updated[0]?.id !== input.targetApplicationId) failRecovery('connector-mapping-checkpoint-write-failed')
                await verifyPersistedCompositionIdMap(tx, {
                    applicationId: input.targetApplicationId,
                    map: compositionIdMap,
                    directSources,
                    targetBySourceId
                })
            }
            const remappedGraphSources = graphSources.map((entry) => {
                const target = targetBySourceId.get(entry.sourceId)
                if (!target) throw new Error('SUITE_ARCHIVE_SOURCE_ID_MAP_INCOMPLETE')
                const dependencies = entry.dependencies.map((dependency) => {
                    const targetDependency = targetBySourceId.get(dependency.sourceId)
                    if (!targetDependency) throw new Error('SUITE_ARCHIVE_SOURCE_ID_MAP_INCOMPLETE')
                    return {
                        ...dependency,
                        sourceId: targetDependency.metahubId,
                        sourceMetahubId: targetDependency.metahubId,
                        publicationId: targetDependency.publicationId,
                        publicationVersionId: targetDependency.publicationVersionId,
                        snapshotHash: targetDependency.snapshotHash
                    }
                })
                let origin: typeof entry.origin
                if (entry.origin.kind === 'connector') {
                    const sourceLinkId = entry.origin.linkId
                    const connectorSortOrder = directSources.findIndex(
                        (candidate) => candidate.origin.kind === 'connector' && candidate.origin.linkId === sourceLinkId
                    )
                    origin = {
                        ...entry.origin,
                        connectorId: connectorIdsBySourceLinkId[sourceLinkId],
                        linkId: publicationLinkIds[sourceLinkId],
                        connectorSortOrder,
                        publicationSortOrder: 0
                    }
                } else {
                    origin = entry.origin
                }
                if (origin.kind === 'connector' && (!origin.connectorId || !origin.linkId || origin.connectorSortOrder < 0)) {
                    throw new Error('SUITE_ARCHIVE_CONNECTOR_ID_MAP_INCOMPLETE')
                }
                return {
                    ...entry,
                    sourceId: target.metahubId,
                    owner: { kind: 'user' as const, id: input.userId },
                    sourceMetahubId: target.metahubId,
                    publicationId: target.publicationId,
                    publicationVersionId: target.publicationVersionId,
                    snapshotHash: target.snapshotHash,
                    dependencies,
                    origin,
                    accessState: 'available' as const,
                    updatePolicy: 'pinned' as const
                }
            })
            const remappedDirectSources = sourceLock.sources.map((entry) => {
                const graphRoot = graphRootByLinkId.get(entry.linkId)
                if (!graphRoot) throw new Error('SUITE_ARCHIVE_SOURCE_ROOT_PROJECTION_INVALID')
                const target = targetBySourceId.get(graphRoot.sourceId)
                const connectorId = connectorIdsBySourceLinkId[entry.linkId]
                const linkId = publicationLinkIds[entry.linkId]
                const linkVersion = linkVersionsBySourceLinkId[entry.linkId]
                const connectorSortOrder = directSources.findIndex(
                    (candidate) => candidate.origin.kind === 'connector' && candidate.origin.linkId === entry.linkId
                )
                if (!target || !connectorId || !linkId || !linkVersion || connectorSortOrder < 0) {
                    throw new Error('SUITE_ARCHIVE_CONNECTOR_ID_MAP_INCOMPLETE')
                }
                return {
                    ...entry,
                    connectorId,
                    linkId,
                    linkVersion,
                    publicationId: target.publicationId,
                    publicationVersionId: target.publicationVersionId,
                    snapshotHash: target.snapshotHash,
                    connectorSortOrder,
                    publicationSortOrder: 0
                }
            })
            const remappedDefaultLinkId =
                sourceLock.defaultLayoutSourceLinkId === null ? null : publicationLinkIds[sourceLock.defaultLayoutSourceLinkId] ?? null
            if (sourceLock.defaultLayoutSourceLinkId !== null && remappedDefaultLinkId === null) {
                throw new Error('SUITE_ARCHIVE_DEFAULT_LAYOUT_LINK_ID_MAP_INCOMPLETE')
            }
            const remappedCompositionLock: ApplicationPublicationCompositionLock = {
                ...sourceLock,
                sources: remappedDirectSources,
                defaultLayoutSourceLinkId: remappedDefaultLinkId,
                sourceGraphLock: {
                    ...graphLock,
                    defaultLayoutSourceLinkId: remappedDefaultLinkId,
                    sources: remappedGraphSources
                }
            }
            return remappedCompositionLock
        })
        const publicationComposition = await loadApplicationPublicationComposition(
            input.executor,
            input.targetApplicationId,
            input.loadPublishedApplicationSyncContext,
            input.userId
        )
        if (!isDeepStrictEqual(publicationComposition.sourceCompositionLock, remappedCompositionLock)) {
            failRecovery('restored-publication-composition-mismatch')
        }
        const targetApplication =
            (await findApplicationCopySource(input.executor, input.targetApplicationId)) ??
            failRecovery('connector-target-application-missing')
        syncSource = buildApplicationSyncSourceFromPublication({
            application: targetApplication,
            syncContext: publicationComposition.syncContext
        })
    } else if (sourceLock !== null) {
        throw new Error('APPLICATION_RELEASE_SOURCE_LOCK_UNEXPECTED')
    }

    if (!syncSource) {
        const bundle = createApplicationReleaseBundle({
            applicationId: input.targetApplicationId,
            applicationKey: source.bundle.applicationKey,
            applicationDisplayName: source.bundle.applicationDisplayName,
            applicationSurface: source.bundle.applicationSurface,
            releaseVersion: source.bundle.releaseVersion,
            sourceKind: source.sourceKind,
            snapshot: source.bundle.snapshot,
            applicationLayoutState: source.bundle.applicationLayoutState,
            snapshotHash: source.bundle.manifest.snapshotHash,
            publicationId: null,
            publicationVersionId: null,
            sourceCompositionLock: null,
            previousReleaseVersion: source.bundle.incrementalMigration.fromVersion,
            previousSchemaSnapshot: source.bundle.incrementalMigration.baseSchemaSnapshot,
            generatedAt: source.bundle.manifest.generatedAt,
            structureVersion: source.bundle.manifest.structureVersion,
            engineVersion: source.bundle.manifest.engineVersion
        })
        syncSource = buildApplicationSyncSourceFromBundle(bundle)
    }

    syncSource = {
        ...syncSource,
        bundle: {
            ...syncSource.bundle,
            applicationKey: source.bundle.applicationKey,
            ...(source.bundle.applicationDisplayName ? { applicationDisplayName: source.bundle.applicationDisplayName } : {}),
            ...(source.bundle.applicationSurface ? { applicationSurface: source.bundle.applicationSurface } : {})
        }
    }

    if (source.bundle.applicationLayoutState) {
        const applicationLayoutState = remapApplicationLayoutSnapshotScopes(source.bundle.applicationLayoutState, input.idMap)
        syncSource = {
            ...syncSource,
            bundle: {
                ...syncSource.bundle,
                applicationLayoutState
            }
        }
    }

    return {
        sourceApplicationId: source.sourceApplicationId,
        applicationKey: source.applicationKey,
        sourceKind: source.sourceKind,
        bundle: syncSource.bundle,
        syncSource,
        compositionIdMap: { connectorIdsBySourceLinkId, publicationLinkIds, linkVersionsBySourceLinkId }
    }
}
