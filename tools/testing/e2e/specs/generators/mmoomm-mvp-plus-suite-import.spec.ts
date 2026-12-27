import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { BrowserContext, Locator } from '@playwright/test'
import type { VersionedLocalizedContent } from '@universo-react/types'
import { generateUuidV7, resolveLocalizedContent } from '@universo-react/utils'
import { expect, test } from '../../fixtures/test'
import {
    addApplicationMember,
    createAdminUser,
    createLoggedInApiContext,
    disposeApiContext,
    getAssignableRoles,
    getApplicationLayout,
    getMetahub,
    getCurrentUser,
    listApplicationLayouts,
    fetchCsrfToken,
    requestApi
} from '../../support/backend/api-session.mjs'
import { createBootstrapApiContext, disposeBootstrapApiContext } from '../../support/backend/bootstrap.mjs'
import { withE2eDatabaseClient } from '../../support/backend/e2eDatabase.mjs'
import { recordCreatedApplication, recordCreatedGlobalUser } from '../../support/backend/run-manifest.mjs'
import { applyBrowserPreferences } from '../../support/browser/preferences'
import { createLoggedInBrowserContext, loginThroughUi } from '../../support/browser/auth'
import { expectNoPageHorizontalOverflow, expectNoTechnicalLeakage } from '../../support/browser/runtimeUx'
import { createRingoAttachmentFixture, saveAndHashRingoAttachmentDownload } from '../../support/ringoAttachmentProof'
import { loadSuiteRunArchiveArtifact, writeSuiteRunArtifactFile } from '../../support/mmoomm-mvp-plus-suite/artifacts'
import { loadMmoommMvpPlusSuiteCatalog } from '../../support/mmoomm-mvp-plus-suite/productCatalog'
import { apiGet } from '../../support/mmoomm-app-export/shared'
import { expectEconomyArrivalViaApi, fetchEconomySummaryViaApi, tradeViaApi } from '../../support/mmoommEconomyProof'
import {
    expectMiningAsteroidVisibleInCurrentView,
    expectMiningBeltVisible,
    fetchMiningStateViaApi,
    fireViaUi,
    flyMiningShipBySingleCanvasDoubleClick,
    flyMiningShipToPoint,
    getMiningCanvas,
    getMiningRuntimeControls,
    selectAsteroidAtVisiblePoint
} from '../../support/mmoommMiningProof'
import { expectMmoommCanvasPainted, expectMmoommRuntimeNoTechnicalLeakage } from '../../support/mmoommRuntimeProof.canvas'
import { expectMmoommShipControlLeaseActive, releaseMmoommShipControlLease } from '../../support/mmoommRuntimeProof'
import { executeMmoommRuntimeCommand, type MmoommRuntimeCommandApiSession } from '../../support/mmoommRuntimeCommandProof'
import { runMmoommMarketOrderAcceptance } from '../../support/mmoommMarketOrderProof'
import { completeMmoommFirstFlight } from '../../support/mmoommFirstFlight'
import { expectMmoommSecondClientAndReconnect } from '../../support/mmoommRuntimeProof.multiplayer'
import { openMmoommSpaceSection } from '../../support/mmoommRuntimeProof.navigation'
import { buildExecutionRunId } from '../../support/runIdentity'
import { restartManagedBackendForE2E } from '../../support/managedBackendRestart.mjs'

const requireSuiteRunId = (): string => {
    const runId = process.env.MMOOMM_MVP_PLUS_SUITE_RUN_ID?.trim()
    if (!runId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(runId)) {
        throw new Error('MMOOMM_MVP_PLUS_SUITE_RUN_ID must identify the completed source archive run')
    }
    return runId
}

type RestoreMappings = {
    entityIds: Record<string, string>
    playCanvasProjectIds: Record<string, string>
    playCanvasSceneIds: Record<string, string>
    runtimeManifestChecksums: Record<string, string>
}

type RestoreSourceTarget = {
    metahubId: string
    publicationId: string
    publicationVersionId: string
    snapshotHash: string
    restoreMappings: RestoreMappings
}

type MetahubSourceMappings = {
    metahubIds?: Record<string, string>
    publicationIds?: Record<string, string>
    publicationVersionIds?: Record<string, string>
    sources?: Record<string, RestoreSourceTarget>
}

type RuntimeManifestBinding = {
    projectId: string
    sceneId: string | null
    checksum: string
    sourceWidgets: Array<{ widgetId: string; scopeEntityId: string | null }>
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const requireString = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is unavailable`)
    return value
}

const requireNullableString = (value: unknown, label: string): string | null => {
    if (value === null || value === undefined) return null
    return requireString(value, label)
}

const closeMmoommWindowsExcept = async (gameUi: Locator, preservedKeys: string[]): Promise<void> => {
    const openWindows = gameUi.locator('[data-mmoomm-window][aria-hidden="false"]:visible')
    while ((await openWindows.count()) > 0) {
        const topmostKey = await openWindows.evaluateAll(
            (windows) =>
                windows
                    .map((window) => ({
                        key: window.getAttribute('data-mmoomm-window'),
                        zIndex: Number.parseInt(getComputedStyle(window).zIndex, 10) || 0
                    }))
                    .sort((left, right) => right.zIndex - left.zIndex)[0]?.key
        )
        if (!topmostKey) throw new Error('MMOOMM workspace has an open window without a stable key')
        await gameUi.locator(`[data-mmoomm-window="${topmostKey}"]`).locator('[data-mmoomm-window-action="close"]').click()
    }
    for (const key of preservedKeys) {
        const toggle = gameUi.locator(`[data-mmoomm-window-toggle="${key}"]`)
        if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
    }
}

const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

const requireCommandResult = (command: Awaited<ReturnType<typeof executeMmoommRuntimeCommand>>, label: string): Record<string, unknown> => {
    const failureCode = isRecord(command.payload) && typeof command.payload.code === 'string' ? command.payload.code : 'unknown'
    expect(command.status, `${label} must complete successfully (code=${failureCode})`).toBe(200)
    const payload = command.payload
    if (!payload || payload.contractVersion !== 1 || payload.operationId !== command.operationId || payload.status !== 'completed') {
        throw new Error(`${label} returned an invalid runtime command envelope`)
    }
    if (!isRecord(payload.result)) throw new Error(`${label} returned an invalid runtime command result`)
    return payload.result
}

const executeRequiredRuntimeCommand = async (
    api: MmoommRuntimeCommandApiSession,
    applicationId: string,
    widgetId: string,
    commandName: string,
    payload: Record<string, unknown> = {},
    operationId?: string
): Promise<Record<string, unknown>> =>
    requireCommandResult(
        await executeMmoommRuntimeCommand(api, { applicationId, widgetId, commandName, payload, operationId }),
        commandName
    )

const requireRecordArray = (value: unknown, label: string): Record<string, unknown>[] => {
    if (!Array.isArray(value) || !value.every(isRecord)) throw new Error(`${label} must be an array of records`)
    return value
}

const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
    if (!isRecord(value)) throw new Error(`${label} must be a record`)
    return value
}

const requireNumber = (value: unknown, label: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be finite`)
    return value
}

const requireUuidV7 = (value: unknown, label: string): string => {
    const result = requireString(value, label)
    expect(result, label).toMatch(UUID_V7_PATTERN)
    return result
}

const quoteE2eIdentifier = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/u.test(value)) {
        throw new Error(`${label} is not a safe database identifier`)
    }
    return `"${value}"`
}

const readInventoryLedgerFactsBySourceRows = async (
    api: MmoommRuntimeCommandApiSession,
    applicationId: string,
    sourceRowIds: readonly string[]
): Promise<
    Array<{ ownerKey: string; stationCode: string; itemCode: string; quantity: number; sourceRowId: string; sourceLineId: string }>
> => {
    const ledgersResponse = await apiGet(api, `/api/v1/applications/${applicationId}/runtime/ledgers`)
    expect(ledgersResponse.ok, 'Imported InventoryLedger metadata must be readable').toBe(true)
    const ledgersPayload = requireRecord(await ledgersResponse.json(), 'Runtime ledger list')
    const ledgers = requireRecordArray(ledgersPayload.ledgers, 'Runtime ledgers')
    const inventoryLedger = ledgers.find((ledger) => ledger.codename === 'InventoryLedger')
    if (!inventoryLedger) throw new Error('Imported InventoryLedger metadata is unavailable')
    const inventoryLedgerId = requireUuidV7(inventoryLedger.id, 'InventoryLedger id')
    const fieldColumns = new Map(
        requireRecordArray(inventoryLedger.fields, 'InventoryLedger fields').map((field) => [
            String(field.codename),
            quoteE2eIdentifier(field.columnName, `InventoryLedger ${String(field.codename)} column`)
        ])
    )
    const column = (codename: string): string => {
        const resolved = fieldColumns.get(codename)
        if (!resolved) throw new Error(`InventoryLedger ${codename} column is unavailable`)
        return resolved
    }
    const { schemaName, tableName } = await withE2eDatabaseClient(async (client) => {
        const result = await client.query<{ schemaName: string }>(
            `SELECT schema_name AS "schemaName" FROM applications.obj_applications WHERE id = $1 AND _upl_deleted = false AND _app_deleted = false`,
            [applicationId]
        )
        const schemaName = quoteE2eIdentifier(result.rows[0]?.schemaName, 'Imported application schema')
        const ledgerResult = await client.query<{ tableName: string | null }>(
            `SELECT table_name AS "tableName" FROM ${schemaName}._app_objects
             WHERE id = $1 AND _upl_deleted = false AND _app_deleted = false`,
            [inventoryLedgerId]
        )
        if (ledgerResult.rows.length !== 1) throw new Error('Imported InventoryLedger physical table metadata is unavailable')
        return { schemaName, tableName: quoteE2eIdentifier(ledgerResult.rows[0]?.tableName, 'InventoryLedger table') }
    })
    return withE2eDatabaseClient(async (client) => {
        const result = await client.query<{
            ownerKey: string
            stationCode: string
            itemCode: string
            quantity: number | string
            sourceRowId: string
            sourceLineId: string
        }>(
            `SELECT ${column('OwnerKey')}::text AS "ownerKey",
                    ${column('StationCode')}::text AS "stationCode",
                    ${column('NomenclatureCode')}::text AS "itemCode",
                    ${column('Quantity')}::numeric AS "quantity",
                    ${column('SourceRowId')}::text AS "sourceRowId",
                    ${column('SourceLineId')}::text AS "sourceLineId"
             FROM ${schemaName}.${tableName}
             WHERE _upl_deleted = false AND _app_deleted = false
               AND ${column('SourceRowId')}::text = ANY($1::text[])
             ORDER BY ${column('SourceRowId')}::text, ${column('SourceLineId')}::text`,
            [sourceRowIds]
        )
        return result.rows.map((row) => ({ ...row, quantity: Number(row.quantity) }))
    })
}

const readPersistedLogisticsShipment = async (
    api: MmoommRuntimeCommandApiSession,
    applicationId: string,
    ownerUserId: string,
    shipmentId: string
): Promise<{ shipment: Record<string, unknown>; dispatchDeadlineAtMs: number }> => {
    const metadataResponse = await apiGet(
        api,
        `/api/v1/applications/${applicationId}/runtime?objectCollectionCodename=MmoommLogisticsState&limit=100&offset=0&locale=en`
    )
    expect(metadataResponse.ok, 'Imported logistics state metadata must be readable').toBe(true)
    const metadataPayload = requireRecord(await metadataResponse.json(), 'Logistics state metadata response')
    const section = requireRecord(metadataPayload.section, 'Logistics state section')
    const objectId = requireUuidV7(section.id, 'Logistics state object id')
    const tableName = quoteE2eIdentifier(section.tableName, 'Logistics state table')

    return withE2eDatabaseClient(async (client) => {
        const applicationResult = await client.query<{ schemaName: string }>(
            `SELECT schema_name AS "schemaName" FROM applications.obj_applications
             WHERE id = $1 AND _upl_deleted = false AND _app_deleted = false`,
            [applicationId]
        )
        const schemaName = quoteE2eIdentifier(applicationResult.rows[0]?.schemaName, 'Imported application schema')
        const componentsResult = await client.query<{ codename: string; columnName: string }>(
            `SELECT COALESCE(
                 codename->'locales'->(codename->>'_primary')->>'content',
                 codename->'locales'->'en'->>'content',
                 codename #>> '{}',
                 ''
             ) AS "codename", column_name AS "columnName"
             FROM ${schemaName}._app_components
             WHERE object_id = $1
               AND parent_component_id IS NULL
               AND COALESCE(
                   codename->'locales'->(codename->>'_primary')->>'content',
                   codename->'locales'->'en'->>'content',
                   codename #>> '{}',
                   ''
               ) = ANY($2::text[])
               AND _upl_deleted = false
               AND _app_deleted = false
             ORDER BY id ASC`,
            [objectId, ['StateJson', 'OwnerUserId']]
        )
        if (componentsResult.rows.length !== 2) throw new Error('Logistics state identity and payload columns are unavailable')
        const columns = new Map(componentsResult.rows.map((row) => [row.codename, row.columnName]))
        const stateColumn = quoteE2eIdentifier(columns.get('StateJson'), 'Logistics StateJson column')
        const ownerColumn = quoteE2eIdentifier(columns.get('OwnerUserId'), 'Logistics OwnerUserId column')
        const stateResult = await client.query<{ stateJson: string }>(
            `SELECT ${stateColumn}::text AS "stateJson" FROM ${schemaName}.${tableName}
             WHERE ${ownerColumn}::text = $1
               AND _upl_deleted = false
               AND _app_deleted = false`,
            [ownerUserId]
        )
        if (stateResult.rows.length !== 1) throw new Error('Expected exactly one owner-scoped logistics state row')
        let state: unknown
        try {
            state = JSON.parse(stateResult.rows[0]!.stateJson) as unknown
        } catch {
            throw new Error('Persisted logistics state JSON is invalid')
        }
        const persistedState = requireRecord(state, 'Persisted logistics state')
        const shipment = requireRecordArray(persistedState.shipments, 'Persisted logistics shipments').find(
            (entry) => entry.shipmentId === shipmentId
        )
        if (!shipment) throw new Error(`Persisted logistics shipment ${shipmentId} was not found`)
        const dispatchOperation = requireRecordArray(persistedState.operations, 'Persisted logistics operations').find((operation) => {
            if (operation.shipmentId !== shipmentId || typeof operation.requestFingerprint !== 'string') return false
            let fingerprint: unknown
            try {
                fingerprint = JSON.parse(operation.requestFingerprint) as unknown
            } catch {
                return false
            }
            return (
                isRecord(fingerprint) &&
                fingerprint.type === 'dispatch' &&
                fingerprint.shipmentId === shipmentId &&
                typeof fingerprint.transitDurationMs === 'number' &&
                Number.isSafeInteger(fingerprint.transitDurationMs) &&
                fingerprint.transitDurationMs > 0
            )
        })
        if (!dispatchOperation || typeof dispatchOperation.requestFingerprint !== 'string') {
            throw new Error(`Persisted logistics dispatch receipt for shipment ${shipmentId} was not found`)
        }
        const fingerprint = requireRecord(
            JSON.parse(dispatchOperation.requestFingerprint) as unknown,
            'Persisted logistics dispatch fingerprint'
        )
        const dispatchedAtMs = requireNumber(shipment.dispatchedAtMs, 'Persisted logistics dispatchedAtMs')
        const transitDurationMs = requireNumber(fingerprint.transitDurationMs, 'Persisted logistics dispatch transitDurationMs')
        const dispatchDeadlineAtMs = dispatchedAtMs + transitDurationMs
        if (!Number.isSafeInteger(dispatchDeadlineAtMs))
            throw new Error('Persisted logistics dispatch deadline is outside the safe integer range')
        return { shipment, dispatchDeadlineAtMs }
    })
}

const loadPersistedMetahubSourceMappings = async (
    targetApplicationIds: readonly string[],
    expectedArchiveSha256: string,
    expectedSourceApplicationIds: ReadonlySet<string>
): Promise<MetahubSourceMappings> =>
    withE2eDatabaseClient(async (client) => {
        const result = await client.query(
            `SELECT id, installed_release_metadata AS "installedReleaseMetadata"
             FROM applications.obj_applications
             WHERE id = ANY($1::uuid[])
               AND _upl_deleted = false
               AND _app_deleted = false`,
            [targetApplicationIds]
        )
        expect(result.rows).toHaveLength(targetApplicationIds.length)

        const receipts = result.rows.map((row, index) => {
            if (!isRecord(row)) throw new Error(`Imported application receipt row ${index} is invalid`)
            const installedReleaseMetadata = isRecord(row.installedReleaseMetadata) ? row.installedReleaseMetadata : null
            const receipt = isRecord(installedReleaseMetadata?.suiteArchiveImport) ? installedReleaseMetadata.suiteArchiveImport : null
            if (!receipt) throw new Error(`Imported application ${String(row.id)} is missing its persisted suite import receipt`)
            expect(receipt.archiveSha256).toBe(expectedArchiveSha256)
            const sourceApplicationId = requireString(
                receipt.sourceApplicationId,
                `Imported application ${String(row.id)} sourceApplicationId`
            )
            expect(expectedSourceApplicationIds.has(sourceApplicationId)).toBe(true)
            expect(receipt.completedAt).toEqual(expect.any(String))
            return receipt
        })

        const operationIds = new Set(receipts.map((receipt) => requireString(receipt.operationId, 'Persisted suite import operationId')))
        expect(operationIds.size, 'All imported applications must belong to one durable suite import operation').toBe(1)
        const mappingReceipts = receipts.filter((receipt) => isRecord(receipt.metahubSourceMappings))
        expect(mappingReceipts, 'Exactly one persisted suite import receipt must carry the durable metahub restore map').toHaveLength(1)
        return mappingReceipts[0]!.metahubSourceMappings as MetahubSourceMappings
    })

const requireUniqueSourceForTarget = (mapping: Readonly<Record<string, string>>, targetValue: string, label: string): string => {
    const matches = Object.entries(mapping).filter(([, mappedTarget]) => mappedTarget === targetValue)
    if (matches.length !== 1) throw new Error(`${label} must resolve through exactly one durable restore mapping`)
    return matches[0]![0]
}

const loadMappedPlayCanvasRuntime = async (
    api: Parameters<typeof apiGet>[0],
    applicationId: string,
    restoreMappings: RestoreMappings
): Promise<RuntimeManifestBinding[]> => {
    const response = await apiGet(api, `/api/v1/applications/${applicationId}/runtime/playcanvas-manifests`)
    expect(response.ok, 'The imported MMOOMM application must expose its restored PlayCanvas manifests').toBe(true)
    const payload = (await response.json()) as { manifests?: unknown[] }
    const manifests = payload.manifests ?? []
    expect(manifests.length, 'The imported MMOOMM application must retain trusted PlayCanvas runtime data').toBeGreaterThan(0)

    return manifests.map((value, manifestIndex) => {
        if (!isRecord(value)) throw new Error(`PlayCanvas manifest ${manifestIndex} is invalid`)
        const projectId = requireString(value.projectId, `PlayCanvas manifest ${manifestIndex} projectId`)
        const sceneId = requireNullableString(value.sceneId, `PlayCanvas manifest ${manifestIndex} sceneId`)
        const checksum = requireString(value.checksum, `PlayCanvas manifest ${manifestIndex} checksum`)
        requireUniqueSourceForTarget(restoreMappings.playCanvasProjectIds, projectId, `PlayCanvas manifest ${manifestIndex} projectId`)
        if (sceneId) {
            requireUniqueSourceForTarget(restoreMappings.playCanvasSceneIds, sceneId, `PlayCanvas manifest ${manifestIndex} sceneId`)
        }
        requireUniqueSourceForTarget(restoreMappings.runtimeManifestChecksums, checksum, `PlayCanvas manifest ${manifestIndex} checksum`)

        const rawSourceWidgets = Array.isArray(value.sourceWidgets) ? value.sourceWidgets : []
        const sourceWidgets = rawSourceWidgets.map((rawWidget, widgetIndex) => {
            if (!isRecord(rawWidget)) throw new Error(`PlayCanvas source widget ${widgetIndex} is invalid`)
            const widgetId = requireString(rawWidget.widgetId, `PlayCanvas source widget ${widgetIndex} widgetId`)
            const scopeEntityId = requireNullableString(rawWidget.scopeEntityId, `PlayCanvas source widget ${widgetIndex} scopeEntityId`)
            if (scopeEntityId) {
                requireUniqueSourceForTarget(
                    restoreMappings.entityIds,
                    scopeEntityId,
                    `PlayCanvas source widget ${widgetIndex} scopeEntityId`
                )
            }
            return { widgetId, scopeEntityId }
        })
        return { projectId, sceneId, checksum, sourceWidgets }
    })
}

const verifyMappedApplicationLayouts = async (
    api: Parameters<typeof apiGet>[0],
    applicationId: string,
    restoreMappings: RestoreMappings,
    runtimeManifests: readonly RuntimeManifestBinding[]
): Promise<{ globalLayouts: number; scopedLayouts: number; mappedScopedSourceIds: string[]; globalWidgetId: string }> => {
    const layoutsPayload = (await listApplicationLayouts(api, applicationId, { limit: 100, offset: 0 })) as { items?: unknown[] }
    const layouts = (layoutsPayload.items ?? []).filter(
        (value): value is Record<string, unknown> =>
            isRecord(value) && value.templateKey === 'playcanvas' && value.sourceKind === 'application'
    )
    expect(layouts.length, 'The imported MMOOMM application must restore application-owned PlayCanvas layouts').toBeGreaterThan(0)

    let globalLayouts = 0
    let scopedLayouts = 0
    let globalWidgetId: string | null = null
    const mappedScopedSourceIds: string[] = []
    for (const layout of layouts) {
        const layoutId = requireString(layout.id, 'Restored PlayCanvas layout id')
        const detail = (await getApplicationLayout(api, applicationId, layoutId)) as unknown
        if (!isRecord(detail) || !isRecord(detail.item)) throw new Error(`Restored PlayCanvas layout ${layoutId} detail is invalid`)
        const item = detail.item
        const scopeEntityId = requireNullableString(item.scopeEntityId, `Restored PlayCanvas layout ${layoutId} scopeEntityId`)
        if (scopeEntityId) {
            scopedLayouts += 1
            mappedScopedSourceIds.push(
                requireUniqueSourceForTarget(
                    restoreMappings.entityIds,
                    scopeEntityId,
                    `Restored PlayCanvas layout ${layoutId} scopeEntityId`
                )
            )
        } else {
            globalLayouts += 1
        }

        const config = isRecord(item.config) ? item.config : null
        const runtimeManifest = isRecord(config?.runtimeManifest) ? config.runtimeManifest : null
        if (!runtimeManifest) throw new Error(`Restored PlayCanvas layout ${layoutId} is missing its runtime manifest binding`)
        const projectId = requireString(runtimeManifest.projectId, `Restored PlayCanvas layout ${layoutId} projectId`)
        const sceneId = requireNullableString(runtimeManifest.sceneId, `Restored PlayCanvas layout ${layoutId} sceneId`)
        const checksum = requireString(runtimeManifest.checksum, `Restored PlayCanvas layout ${layoutId} checksum`)
        const widgetId = requireString(runtimeManifest.widgetId, `Restored PlayCanvas layout ${layoutId} widgetId`)
        if (!scopeEntityId) {
            if (globalWidgetId && globalWidgetId !== widgetId) {
                throw new Error('The imported MMOOMM application must expose one unambiguous global PlayCanvas runtime widget')
            }
            globalWidgetId = widgetId
        }
        expect(runtimeManifest.source).toBe('publishedManifest')
        expect(runtimeManifest.failClosed).toBe(true)
        requireUniqueSourceForTarget(restoreMappings.playCanvasProjectIds, projectId, `Restored PlayCanvas layout ${layoutId} projectId`)
        if (sceneId) {
            requireUniqueSourceForTarget(restoreMappings.playCanvasSceneIds, sceneId, `Restored PlayCanvas layout ${layoutId} sceneId`)
        }
        requireUniqueSourceForTarget(restoreMappings.runtimeManifestChecksums, checksum, `Restored PlayCanvas layout ${layoutId} checksum`)

        const matchingManifest = runtimeManifests.find(
            (manifest) => manifest.projectId === projectId && manifest.sceneId === sceneId && manifest.checksum === checksum
        )
        if (!matchingManifest) throw new Error(`Restored PlayCanvas layout ${layoutId} points outside the target runtime manifests`)
        const matchingSourceWidget = matchingManifest.sourceWidgets.find((sourceWidget) => sourceWidget.widgetId === widgetId)
        if (!matchingSourceWidget) {
            throw new Error(`Restored PlayCanvas layout ${layoutId} does not use a resolved target source widget`)
        }
    }

    expect(globalLayouts, 'The imported MMOOMM application must retain its global full-window PlayCanvas layout').toBeGreaterThan(0)
    expect(scopedLayouts, 'The imported MMOOMM application must retain scoped PlayCanvas layouts').toBeGreaterThan(0)
    if (!globalWidgetId) throw new Error('The imported MMOOMM application is missing its global PlayCanvas runtime widget')
    return { globalLayouts, scopedLayouts, mappedScopedSourceIds, globalWidgetId }
}

const loadImportedApplicationIdsBySourceId = (
    importResult: unknown,
    expectedApplications: readonly {
        sourceApplicationId: string
        name: { en: string; ru: string }
    }[]
): Map<string, string> => {
    const result = requireRecord(importResult, 'Suite archive import result')
    const applications = requireRecordArray(result.applications, 'Imported application identity mappings')
    expect(applications).toHaveLength(expectedApplications.length)
    const expectedSourceIds = new Set(expectedApplications.map(({ sourceApplicationId }) => sourceApplicationId))
    const importedApplicationIds = new Map<string, string>()
    for (const item of applications) {
        const sourceApplicationId = requireString(item.sourceApplicationId, 'Imported source application ID')
        const targetApplicationId = requireString(item.targetApplicationId, 'Imported target application ID')
        if (!expectedSourceIds.has(sourceApplicationId) || importedApplicationIds.has(sourceApplicationId)) {
            throw new Error(`Imported application mapping contains an unexpected or duplicate source ID ${sourceApplicationId}`)
        }
        importedApplicationIds.set(sourceApplicationId, targetApplicationId)
    }

    expect(importedApplicationIds.size).toBe(expectedApplications.length)
    return importedApplicationIds
}

const verifyNormalApplicationList = async (
    api: Parameters<typeof apiGet>[0],
    expectedApplications: readonly {
        sourceApplicationId: string
        targetApplicationId: string
        name: { en: string; ru: string }
    }[]
): Promise<void> => {
    const response = await apiGet(api, '/api/v1/applications?limit=100&offset=0&sortBy=name&sortOrder=asc&showAll=false')
    expect(response.ok).toBe(true)
    const payload = (await response.json()) as {
        items?: Array<{ id?: unknown; name?: VersionedLocalizedContent<string> | null }>
        total?: unknown
        meta?: { configurationOnlyTotal?: unknown }
    }
    const listedApplicationSummary = (payload.items ?? []).map((item) => ({
        id: item.id,
        name: resolveLocalizedContent(item.name, 'en')
    }))
    expect(payload.total, `Normal catalogue request returned unexpected applications: ${JSON.stringify(listedApplicationSummary)}`).toBe(
        expectedApplications.length
    )
    expect(payload.meta?.configurationOnlyTotal).toBe(22)
    expect(payload.items).toHaveLength(expectedApplications.length)
    const expectedById = new Map(expectedApplications.map((application) => [application.targetApplicationId, application]))
    for (const item of payload.items ?? []) {
        const id = requireString(item.id, 'Listed runtime application ID')
        const expected = expectedById.get(id)
        if (
            !expected ||
            resolveLocalizedContent(item.name, 'en') !== expected.name.en ||
            resolveLocalizedContent(item.name, 'ru') !== expected.name.ru
        ) {
            throw new Error('Normal application list exposed an unexpected app or lost its localized display name')
        }
        expectedById.delete(id)
    }
    expect(expectedById.size, 'All runtime applications must appear exactly once in the normal list').toBe(0)
}

const verifyImportedGraphLinkCounts = async (
    api: Parameters<typeof apiGet>[0],
    importedApplicationIds: ReadonlyMap<string, string>
): Promise<{ publicationLinks: number; applicationLinks: number }> => {
    const applicationIds = [...importedApplicationIds.values()]
    let publicationLinks = 0
    let applicationLinks = 0

    for (const applicationId of applicationIds) {
        const connectorsResponse = await apiGet(api, `/api/v1/applications/${applicationId}/connectors?limit=100&offset=0`)
        expect(connectorsResponse.ok, `Connectors for imported application ${applicationId}`).toBe(true)
        const connectorsPayload = (await connectorsResponse.json()) as {
            items?: Array<{ id?: unknown }>
            pagination?: { total?: unknown }
        }
        expect(connectorsPayload.pagination?.total).toBe(connectorsPayload.items?.length)

        for (const connector of connectorsPayload.items ?? []) {
            if (typeof connector.id !== 'string') throw new Error('Imported connector is missing its target ID')
            const publicationsResponse = await apiGet(api, `/api/v1/applications/${applicationId}/connectors/${connector.id}/publications`)
            expect(publicationsResponse.ok, `Publication links for connector ${connector.id}`).toBe(true)
            const publicationsPayload = (await publicationsResponse.json()) as { items?: unknown[]; total?: unknown }
            expect(publicationsPayload.total).toBe(publicationsPayload.items?.length)
            publicationLinks += publicationsPayload.items?.length ?? 0
        }

        const providersResponse = await apiGet(api, `/api/v1/applications/${applicationId}/ringo/providers?locale=en`)
        expect(providersResponse.ok, `Ringo providers for imported application ${applicationId}`).toBe(true)
        const providers = (await providersResponse.json()) as Array<{ providerApplicationId?: unknown }>
        applicationLinks += providers.length
    }

    return { publicationLinks, applicationLinks }
}

test('@generator imports the product ZIP into a separately reset clean target', async ({ browser, page, runManifest }, testInfo) => {
    test.setTimeout(1_800_000)
    const suiteRunId = requireSuiteRunId()
    const targetRunSuffix = createHash('sha256').update(buildExecutionRunId(runManifest.runId, testInfo)).digest('hex').slice(0, 12)
    const targetArtifactNames = {
        importSuccess: `target-import-success-${targetRunSuffix}.png`,
        dataTransferPreview: `target-data-transfer-preview-${targetRunSuffix}.png`,
        ringoStandalone: `target-ringo-standalone-${targetRunSuffix}.png`,
        missionEvent: `target-mission-system-event-en-${targetRunSuffix}.png`,
        organizationEvent: `target-organization-system-event-ru-${targetRunSuffix}.png`,
        mmoommRuntime: `target-mmoomm-runtime-${targetRunSuffix}.png`,
        ringoRoundtrip: `target-ringo-roundtrip-${targetRunSuffix}.png`,
        marketOrderbook: `target-market-orderbook-${targetRunSuffix}.png`,
        marketOrderbookActiveTablet: `target-market-orderbook-active-tablet-${targetRunSuffix}.png`,
        marketOrderbookActiveMobile: `target-market-orderbook-active-mobile-${targetRunSuffix}.png`,
        marketOrderbookDesktop: `target-market-orderbook-desktop-${targetRunSuffix}.png`,
        marketOrderbookTablet: `target-market-orderbook-tablet-${targetRunSuffix}.png`,
        marketOrderbookMobile: `target-market-orderbook-mobile-${targetRunSuffix}.png`,
        productionGraph: `target-production-graph-${targetRunSuffix}.png`,
        productionGraphRussian: `target-production-graph-ru-${targetRunSuffix}.png`,
        targetRun: `target-run-${targetRunSuffix}.json`
    }
    const source = await loadSuiteRunArchiveArtifact(suiteRunId)
    const product = await loadMmoommMvpPlusSuiteCatalog()
    expect(source.evidence.catalog).toMatchObject({
        catalogId: product.catalog.catalogId,
        catalogVersion: product.catalog.catalogVersion,
        sha256: product.catalogSha256,
        productPackage: product.catalog.productPackage,
        productVersion: product.productVersion,
        protocolVersion: product.protocolVersion,
        schemaFingerprint: product.schemaFingerprint,
        runtimeArtifactIntegrity: product.runtimeArtifactIntegrity
    })
    expect(source.evidence.applications).toHaveLength(product.catalog.applications.length)
    expect(source.evidence.sourceMetahubs).toHaveLength(product.catalog.sources.length)
    expect(product.catalog.applications, 'The accepted user-test suite contains 24 archived applications').toHaveLength(24)
    expect(product.catalog.sources, 'The accepted user-test suite restores all 24 metahubs').toHaveLength(24)
    expect(source.evidence.applications.map(({ key }) => key)).toContain('mmoomm-full-window')
    expect(source.evidence.applications.map(({ key }) => key)).toContain('ringo-standalone')
    const mmoommRole = product.catalog.applications.find(({ key }) => key === 'mmoomm-full-window')
    if (!mmoommRole) throw new Error('Product catalog does not define the MMOOMM application role')
    const expectedMmoommSourceDisplayName = {
        en: 'Universo MMOOMM App',
        ru: 'Приложение Universo MMOOMM'
    }
    const expectedMmoommDisplayName = expectedMmoommSourceDisplayName.en
    const exportedRingoLink = source.evidence.sourceLinks.find(
        ({ consumerApplicationKey, providerApplicationKey }) =>
            consumerApplicationKey === 'mmoomm-full-window' && providerApplicationKey === 'ringo-standalone'
    )
    expect(exportedRingoLink).toMatchObject({
        capability: 'messaging.conversations',
        status: 'linked'
    })
    expect(exportedRingoLink?.contractVersion).toMatch(/^\d+$/u)

    await applyBrowserPreferences(page, { language: 'en' })
    const primaryCredentials = { email: runManifest.testUser.email, password: runManifest.testUser.password }
    let api = await createLoggedInApiContext(primaryCredentials)
    const findRingoSystemEventConversation = async (
        ringoApi: Parameters<typeof apiGet>[0],
        applicationId: string,
        locale: 'en' | 'ru',
        eventType: 'mission_completed' | 'organization_member_joined'
    ): Promise<{ conversationIndex: number; event: Record<string, unknown> }> => {
        const conversationsResponse = await apiGet(
            ringoApi,
            `/api/v1/applications/${applicationId}/ringo/conversations?locale=${locale}&limit=50`
        )
        expect(conversationsResponse.ok, `${eventType} Ringo conversation list`).toBe(true)
        const conversationPage = requireRecord(await conversationsResponse.json(), `${eventType} Ringo conversation page`)
        const conversations = requireRecordArray(conversationPage.items, `${eventType} Ringo conversations`)
        for (const [conversationIndex, conversation] of conversations.entries()) {
            if (conversation.isSystemEventStream !== true || typeof conversation.id !== 'string') continue
            const messagesResponse = await apiGet(
                ringoApi,
                `/api/v1/applications/${applicationId}/ringo/conversations/${conversation.id}/messages?locale=${locale}&limit=50`
            )
            expect(messagesResponse.ok, `${eventType} Ringo messages`).toBe(true)
            const messagePage = requireRecord(await messagesResponse.json(), `${eventType} Ringo message page`)
            const messages = requireRecordArray(messagePage.items, `${eventType} Ringo messages`)
            const message = messages.find(
                (candidate) =>
                    candidate.messageType === 'system' && isRecord(candidate.systemEvent) && candidate.systemEvent.type === eventType
            )
            if (message && isRecord(message.systemEvent)) return { conversationIndex, event: message.systemEvent }
        }
        throw new Error(`${eventType} system event is missing from the actor's authorized Ringo streams`)
    }
    const findRingoUserMessageConversationIndex = async (
        ringoApi: Parameters<typeof apiGet>[0],
        applicationId: string,
        locale: 'en' | 'ru',
        content: string
    ): Promise<number> => {
        const conversationsResponse = await apiGet(
            ringoApi,
            `/api/v1/applications/${applicationId}/ringo/conversations?locale=${locale}&limit=50`
        )
        expect(conversationsResponse.ok, 'Ringo conversation list').toBe(true)
        const conversationPage = requireRecord(await conversationsResponse.json(), 'Ringo conversation page')
        const conversations = requireRecordArray(conversationPage.items, 'Ringo conversations')
        for (const [conversationIndex, conversation] of conversations.entries()) {
            if (conversation.isSystemEventStream || typeof conversation.id !== 'string') continue
            const messagesResponse = await apiGet(
                ringoApi,
                `/api/v1/applications/${applicationId}/ringo/conversations/${conversation.id}/messages?locale=${locale}&limit=50`
            )
            expect(messagesResponse.ok, 'Ringo messages').toBe(true)
            const messagePage = requireRecord(await messagesResponse.json(), 'Ringo message page')
            const messages = requireRecordArray(messagePage.items, 'Ringo messages')
            if (messages.some((message) => message.messageType === 'user' && message.content === content)) return conversationIndex
        }
        throw new Error("The expected shared user message is missing from the actor's Ringo conversations")
    }
    let missionSystemEventProof: { conversationIndex: number; event: Record<string, unknown> } | undefined
    let organizationSystemEventProof: { conversationIndex: number; event: Record<string, unknown> } | undefined
    const expectedImportedApplications = source.evidence.applications.map(({ key, applicationId }) => {
        const role = product.catalog.applications.find((application) => application.key === key)
        if (!role) throw new Error(`Product catalog does not define application role ${key}`)
        return {
            key,
            sourceApplicationId: applicationId,
            name: key === 'mmoomm-full-window' ? expectedMmoommSourceDisplayName : role.name
        }
    })
    try {
        await page.goto('/applications/suite-archive-import')
        await expect(page.getByRole('heading', { name: 'Import a clean application suite' })).toBeVisible()
        await page.getByLabel('Suite archive ZIP file').setInputFiles(source.archivePath)
        const requestSuiteArchiveResponse = async (
            mode: 'inspect' | 'preview' | 'apply',
            extraParams: Record<string, string>,
            label: string
        ): Promise<Record<string, unknown>> => {
            if (!api) throw new Error('Authenticated API context is unavailable for suite import evidence')
            const query = new URLSearchParams({ mode, ...extraParams })
            const response = await requestApi(
                api,
                `/api/v1/applications/suite-archive/import/00000000-0000-7000-8000-000000000000?${query}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/zip', 'x-csrf-token': await fetchCsrfToken(api) },
                    body: await readFile(source.archivePath)
                }
            )
            expect(response.status, `${label} HTTP status`).toBe(200)
            return requireRecord(await response.json(), label)
        }
        const inspectResponsePromise = page.waitForResponse(
            (response) =>
                response.request().method() === 'POST' &&
                response.url().includes('/suite-archive/import/') &&
                new URL(response.url()).searchParams.get('mode') === 'inspect',
            { timeout: 120_000 }
        )
        await page.getByRole('button', { name: 'Inspect archive' }).click()
        const inspectResponse = await inspectResponsePromise
        expect(inspectResponse.status()).toBe(200)
        const inspectResult = await requestSuiteArchiveResponse('inspect', {}, 'Suite archive inspection response')
        const inspectionBlockers = Array.isArray(inspectResult.blockers)
            ? inspectResult.blockers.map((blocker) => {
                  const record = isRecord(blocker) ? blocker : {}
                  return {
                      code: typeof record.code === 'string' ? record.code : null,
                      message: typeof record.message === 'string' ? record.message : null
                  }
              })
            : []
        expect(inspectResult.status, `Suite archive inspection blockers: ${JSON.stringify(inspectionBlockers)}`).toBe('inspectable')
        const inventory = requireRecord(inspectResult.inventory, 'Suite archive inventory')
        const inspectedApplications = requireRecordArray(inventory.applications, 'Inspected application inventory')
        expect(inspectedApplications).toHaveLength(expectedImportedApplications.length)
        const inspectedDataTransfer = requireRecord(inventory.dataTransfer, 'Inspected selected data inventory')
        expect(inspectedDataTransfer).toMatchObject({ applications: 24, datasets: 1, files: 1, records: 1 })
        expect(requireRecordArray(inspectedDataTransfer.recordCategories, 'Inspected data categories')).toEqual([
            { category: 'selected-runtime', datasets: 1, records: 1 }
        ])
        const expectedInspectionById = new Map(
            expectedImportedApplications.map((application) => [application.sourceApplicationId, application.name])
        )
        for (const application of inspectedApplications) {
            const sourceApplicationId = requireString(application.sourceApplicationId, 'Inspected source application ID')
            const expected = expectedInspectionById.get(sourceApplicationId)
            const displayName = application.applicationDisplayName as VersionedLocalizedContent<string> | undefined
            if (
                !expected ||
                resolveLocalizedContent(displayName, 'en') !== expected.en ||
                resolveLocalizedContent(displayName, 'ru') !== expected.ru
            ) {
                throw new Error('Suite archive inspection lost a localized application display name')
            }
            expect(`${expected.en} ${expected.ru}`, 'Archived application names must be product-facing').not.toMatch(
                /\bE2E\b|mmoomm-(?:critical|user-acceptance)-/iu
            )
            expectedInspectionById.delete(sourceApplicationId)
        }
        expect(expectedInspectionById.size).toBe(0)
        await expect(
            page.getByText(`Archived applications: 24 (2 launchable, 22 configuration-only) · 24 metahubs · 48 files`, { exact: true })
        ).toBeVisible({ timeout: 120_000 })
        await expect(page.getByText('Files (48)', { exact: true })).toBeVisible()
        await expect(page.getByText(expectedMmoommDisplayName, { exact: false })).toBeVisible()

        const previewResponsePromise = page.waitForResponse(
            (response) =>
                response.request().method() === 'POST' &&
                response.url().includes('/suite-archive/import/') &&
                new URL(response.url()).searchParams.get('mode') === 'preview',
            { timeout: 120_000 }
        )
        await page.getByRole('button', { name: 'Preview clean suite import' }).click()
        const previewResponse = await previewResponsePromise
        expect(previewResponse.status()).toBe(200)
        const selectedSourceApplicationId = expectedImportedApplications.find(
            ({ key }) => key === 'mmoomm-full-window'
        )?.sourceApplicationId
        if (!selectedSourceApplicationId) throw new Error('MMOOMM source application is unavailable for import preview')
        const previewResult = await requestSuiteArchiveResponse(
            'preview',
            { sourceApplicationId: selectedSourceApplicationId },
            'Suite archive preview response'
        )
        const previewSummary = requireRecord(previewResult.summary, 'Suite archive preview summary')
        expect(previewResult.status).toBe('ready')
        expect(previewResult.blockers).toEqual([])
        const runtimeApplications = requireNumber(previewSummary.runtimeApplications, 'Launchable application count')
        const configurationApplications = requireNumber(previewSummary.configurationApplications, 'Configuration application count')
        expect(runtimeApplications + configurationApplications).toBe(product.catalog.applications.length)
        expect(runtimeApplications).toBe(2)
        expect(configurationApplications).toBe(product.catalog.applications.length - runtimeApplications)
        const dataTransferSummary = requireRecord(previewSummary.dataTransfer, 'Selected data import preview')
        expect(dataTransferSummary).toMatchObject({ applications: 24, datasets: 1, files: 1, records: 1 })
        expect(requireRecordArray(dataTransferSummary.recordCategories, 'Preview data categories')).toEqual([
            { category: 'selected-runtime', datasets: 1, records: 1 }
        ])
        expect(dataTransferSummary.targetScopes).toEqual(['mapped-application'])
        expect(dataTransferSummary.ownerRoles).toEqual([{ role: 'importing-principal', datasets: 1 }])
        const selectedDisplayName = previewSummary.selectedApplicationDisplayName as VersionedLocalizedContent<string> | undefined
        expect(resolveLocalizedContent(selectedDisplayName, 'en')).toBe(expectedMmoommDisplayName)
        expect(resolveLocalizedContent(selectedDisplayName, 'ru')).toBe(expectedMmoommSourceDisplayName.ru)
        await expect(
            page.getByText(
                `The preview covers ${product.catalog.applications.length} archived applications (${runtimeApplications} launchable, ${configurationApplications} configuration-only) and ${product.catalog.sources.length} metahubs. They will be applied together as one suite.`,
                { exact: true }
            )
        ).toBeVisible({ timeout: 120_000 })
        await expect(page.getByText(new RegExp(`${product.catalog.applications.length} applications,`))).toBeVisible()
        await expect(page.getByText(new RegExp(`${product.catalog.sources.length} metahubs,`))).toBeVisible()
        await expect(page.getByText(/Ringo provider links: 1/)).toBeVisible()
        await expect(page.getByText(`Selected application: ${expectedMmoommDisplayName}`, { exact: true })).toBeVisible()
        await expect(page.getByText('The package contains 24 application manifests, 1 dataset, 1 data file, and 1 record.')).toBeVisible()
        await expect(page.getByText('Selected runtime data: 1 dataset and 1 record')).toBeVisible()
        await expect(page.getByText('Target scopes: Mapped application')).toBeVisible()
        await expect(page.getByText('Owner mapping: Importing user')).toBeVisible()
        const dataTransferPreviewScreenshot = await page.screenshot({ fullPage: true })
        await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.dataTransferPreview, dataTransferPreviewScreenshot)
        await testInfo.attach(targetArtifactNames.dataTransferPreview, {
            body: dataTransferPreviewScreenshot,
            contentType: 'image/png'
        })

        await page.getByRole('button', { name: 'Import all applications' }).click()
        const confirmation = page.getByRole('dialog', { name: 'Confirm suite import' })
        await expect(confirmation).toBeVisible()
        const importResponsePromise = page.waitForResponse(
            (response) => response.request().method() === 'POST' && response.url().includes('/suite-archive/import/'),
            { timeout: 1_200_000 }
        )
        await confirmation.getByRole('button', { name: 'Confirm and import' }).click()
        const importResponse = await importResponsePromise
        const importStatus = importResponse.status()
        const importFailurePayload = importStatus === 200 ? null : await importResponse.json().catch(() => null)
        const importFailureSummary = isRecord(importFailurePayload)
            ? {
                  code:
                      typeof importFailurePayload.code === 'string'
                          ? importFailurePayload.code
                          : isRecord(importFailurePayload.error) && typeof importFailurePayload.error.code === 'string'
                          ? importFailurePayload.error.code
                          : null,
                  message:
                      typeof importFailurePayload.message === 'string'
                          ? importFailurePayload.message
                          : isRecord(importFailurePayload.error) && typeof importFailurePayload.error.message === 'string'
                          ? importFailurePayload.error.message
                          : null
              }
            : null
        expect(importStatus, `Suite apply failed: ${JSON.stringify(importFailureSummary)}`).toBe(200)
        const importSuccess = page.getByRole('status').filter({
            hasText: new RegExp(
                `Imported ${product.catalog.applications.length} archived applications \\(${runtimeApplications} launchable, ${configurationApplications} configuration-only\\) and restored ${product.catalog.sources.length} metahubs as a suite\\.`
            )
        })
        await expect(importSuccess).toBeVisible({ timeout: 1_200_000 })

        const importResult = await requestSuiteArchiveResponse(
            'apply',
            {
                sourceApplicationId: selectedSourceApplicationId,
                previewFingerprint: String(previewResult.previewFingerprint),
                confirmImport: 'true'
            },
            'Suite archive import response'
        )
        const importedApplicationIds = loadImportedApplicationIdsBySourceId(importResult, expectedImportedApplications)
        for (const targetApplicationId of importedApplicationIds.values()) {
            await recordCreatedApplication({ id: targetApplicationId })
        }
        const expectedRuntimeApplications = expectedImportedApplications
            .filter(({ key }) => key === 'mmoomm-full-window' || key === 'ringo-standalone')
            .map(({ sourceApplicationId, name }) => {
                const targetApplicationId = importedApplicationIds.get(sourceApplicationId)
                if (!targetApplicationId) throw new Error(`Runtime app mapping is missing for source ${sourceApplicationId}`)
                return { sourceApplicationId, targetApplicationId, name }
            })
        expect(expectedRuntimeApplications).toHaveLength(2)
        await verifyNormalApplicationList(api, expectedRuntimeApplications)

        const catalogueViewports = [
            { name: 'large desktop', width: 1920, height: 1080 },
            { name: 'desktop', width: 1440, height: 960 },
            { name: 'tablet', width: 768, height: 1024 },
            { name: 'mobile', width: 390, height: 844 }
        ] as const
        for (const viewport of catalogueViewports) {
            await page.setViewportSize({ width: viewport.width, height: viewport.height })
            await page.goto('/applications')
            const applicationCards = page.locator('a[href^="/a/"]')
            await expect(applicationCards, `${viewport.name}: only launchable runtime applications appear as cards`).toHaveCount(2, {
                timeout: 120_000
            })
            await expect(page.getByTestId('suite-configuration-applications-hint')).toHaveCount(0)
            await expectNoTechnicalLeakage(page.locator('main'), {
                label: `Installed application cards at ${viewport.name}`,
                checkUuidSubstrings: true,
                forbiddenVisibleTextPatterns: [/\bE2E\b/iu, /mmoomm-(?:critical|user-acceptance)-/iu]
            })
            for (const application of expectedRuntimeApplications) {
                await expect(page.getByText(application.name.en, { exact: true })).toBeVisible()
            }
            await expectNoPageHorizontalOverflow(page, `Installed applications at ${viewport.name}`)

            await page.goto('/metahubs')
            const metahubPageSize = page.getByRole('combobox', { name: 'Rows per page' })
            await expect(metahubPageSize).toBeVisible({ timeout: 120_000 })
            await metahubPageSize.click()
            await page.getByRole('option', { name: '50' }).click()
            const metahubCards = page.locator('a[href^="/metahub/"]')
            await expect(metahubCards, `${viewport.name}: all restored metahubs remain visible`).toHaveCount(24, {
                timeout: 120_000
            })
            await expectNoTechnicalLeakage(page.locator('main'), {
                label: `Restored metahub cards at ${viewport.name}`,
                checkUuidSubstrings: true,
                forbiddenVisibleTextPatterns: [/\bE2E\b/iu, /mmoomm-(?:critical|user-acceptance)-/iu]
            })
            for (const sourceMetahub of product.catalog.sources) {
                await expect(page.getByText(sourceMetahub.name.en, { exact: true })).toBeVisible()
            }
            await expectNoPageHorizontalOverflow(page, `Restored metahubs at ${viewport.name}`)
        }
        await page.setViewportSize({ width: 1440, height: 960 })

        await page.goto('/applications')
        const applicationCards = page.locator('a[href^="/a/"]')
        await page.getByPlaceholder('Search applications...').fill(expectedMmoommDisplayName)
        await expect(page.getByText(expectedMmoommDisplayName, { exact: true })).toBeVisible({ timeout: 120_000 })
        await expect(applicationCards, 'English application search must reduce the catalogue to its matching runtime').toHaveCount(1)
        await expectNoPageHorizontalOverflow(page)
        const expectedMmoommDisplayNameRu = expectedMmoommSourceDisplayName.ru
        await page.getByRole('button', { name: 'Language' }).click()
        await page.getByRole('menuitem', { name: 'Russian' }).click()
        const russianApplicationSearch = page.getByPlaceholder('Поиск приложений...')
        await expect(russianApplicationSearch).toBeVisible({ timeout: 120_000 })
        await russianApplicationSearch.fill('')
        await expect(page.locator('a[href^="/a/"]'), 'The unfiltered Russian catalogue must show both launchable applications').toHaveCount(
            2,
            {
                timeout: 120_000
            }
        )
        await expect(page.getByTestId('suite-configuration-applications-hint')).toHaveCount(0)
        await russianApplicationSearch.fill(expectedMmoommDisplayNameRu)
        await expect(page.getByText(expectedMmoommDisplayNameRu, { exact: true })).toBeVisible({ timeout: 120_000 })
        await expect(applicationCards, 'Russian application search must reduce the catalogue to its matching runtime').toHaveCount(1)
        await expectNoPageHorizontalOverflow(page)

        await page.goto('/metahubs')
        await page.getByRole('button', { name: 'Language' }).click()
        await page.getByRole('menuitem', { name: 'Russian' }).click()
        await expect(page.getByPlaceholder('Поиск метахабов...')).toBeVisible({ timeout: 120_000 })
        const russianMetahubPageSize = page.getByRole('combobox', { name: /Строк на странице/u })
        await expect(russianMetahubPageSize).toBeVisible({ timeout: 120_000 })
        await russianMetahubPageSize.click()
        await page.getByRole('option', { name: '50' }).click()
        const russianMetahubCards = page.locator('a[href^="/metahub/"]')
        await expect(russianMetahubCards, 'The normal Russian Metahubs page must show all 24 restored metahubs').toHaveCount(24, {
            timeout: 120_000
        })
        for (const sourceMetahub of product.catalog.sources) {
            await expect(page.getByText(sourceMetahub.name.ru, { exact: true })).toBeVisible()
        }
        await expectNoPageHorizontalOverflow(page, 'Restored metahubs in Russian')

        await page.getByRole('button', { name: 'Язык' }).click()
        await page.getByRole('menuitem', { name: 'Английский' }).click()
        await expect(page.getByPlaceholder('Search metahubs...')).toBeVisible({ timeout: 120_000 })
        await page.goto('/applications')
        await expect(page.getByPlaceholder('Search applications...')).toBeVisible({ timeout: 120_000 })
        await page.goto('/applications/suite-archive-import')
        await expect(page.getByRole('heading', { name: 'Import a clean application suite' })).toBeVisible()
        await page.getByLabel('Suite archive ZIP file').setInputFiles(source.archivePath)
        const replayInspectPromise = page.waitForResponse(
            (response) =>
                response.request().method() === 'POST' &&
                response.url().includes('/suite-archive/import/') &&
                new URL(response.url()).searchParams.get('mode') === 'inspect',
            { timeout: 120_000 }
        )
        await page.getByRole('button', { name: 'Inspect archive' }).click()
        expect((await replayInspectPromise).status()).toBe(200)
        const replayPreviewPromise = page.waitForResponse(
            (response) =>
                response.request().method() === 'POST' &&
                response.url().includes('/suite-archive/import/') &&
                new URL(response.url()).searchParams.get('mode') === 'preview',
            { timeout: 120_000 }
        )
        await page.getByRole('button', { name: 'Preview clean suite import' }).click()
        expect((await replayPreviewPromise).status()).toBe(200)
        await page.getByRole('button', { name: 'Import all applications' }).click()
        const replayConfirmation = page.getByRole('dialog', { name: 'Confirm suite import' })
        await expect(replayConfirmation).toBeVisible()
        const replayApplyPromise = page.waitForResponse(
            (response) => response.request().method() === 'POST' && response.url().includes('/suite-archive/import/'),
            { timeout: 1_200_000 }
        )
        await replayConfirmation.getByRole('button', { name: 'Confirm and import' }).click()
        const replayApply = await replayApplyPromise
        expect(replayApply.status()).toBe(200)
        await expect(
            page.getByRole('status').filter({ hasText: 'This exact suite was already imported. No changes were made.' })
        ).toBeVisible()
        const replayResult = await requestSuiteArchiveResponse(
            'apply',
            {
                sourceApplicationId: selectedSourceApplicationId,
                previewFingerprint: String(previewResult.previewFingerprint),
                confirmImport: 'true'
            },
            'Repeated suite archive import response'
        )
        expect(replayResult.status).toBe('already-imported')
        expect(loadImportedApplicationIdsBySourceId(replayResult, expectedImportedApplications)).toEqual(importedApplicationIds)
        await verifyNormalApplicationList(api, expectedRuntimeApplications)

        const targetIds = [...importedApplicationIds.values()]
        const metahubSourceMappings = await loadPersistedMetahubSourceMappings(
            targetIds,
            source.archiveSha256,
            new Set(source.evidence.applications.map(({ applicationId }) => applicationId))
        )
        if (!metahubSourceMappings.sources) throw new Error('Clean-target import did not persist durable metahub source mappings')
        expect(Object.keys(metahubSourceMappings.sources)).toHaveLength(product.catalog.sources.length)
        expect(Object.keys(metahubSourceMappings.metahubIds ?? {})).toHaveLength(product.catalog.sources.length)
        expect(Object.keys(metahubSourceMappings.publicationIds ?? {})).toHaveLength(product.catalog.sources.length)
        expect(Object.keys(metahubSourceMappings.publicationVersionIds ?? {})).toHaveLength(product.catalog.sources.length)
        for (const sourceMetahub of source.evidence.sourceMetahubs) {
            const restored = metahubSourceMappings.sources[sourceMetahub.metahubId]
            if (!restored) throw new Error(`Clean-target import is missing restore mapping for source ${sourceMetahub.key}`)
            expect(metahubSourceMappings.metahubIds?.[sourceMetahub.metahubId]).toBe(restored.metahubId)
            expect(metahubSourceMappings.publicationIds?.[sourceMetahub.publicationId]).toBe(restored.publicationId)
            expect(restored.metahubId).not.toBe(sourceMetahub.metahubId)
            expect(restored.publicationId).not.toBe(sourceMetahub.publicationId)

            const expectedSource = product.catalog.sources.find(({ key }) => key === sourceMetahub.key)
            if (!expectedSource) throw new Error(`Product catalog is missing imported metahub name for ${sourceMetahub.key}`)
            expect(`${expectedSource.name.en} ${expectedSource.name.ru}`, 'Archived metahub names must be product-facing').not.toMatch(
                /\bE2E\b|mmoomm-(?:critical|user-acceptance)-/iu
            )
            const importedMetahub = await getMetahub(api, restored.metahubId)
            expect(resolveLocalizedContent(importedMetahub.name, 'en')).toBe(expectedSource.name.en)
            expect(resolveLocalizedContent(importedMetahub.name, 'ru')).toBe(expectedSource.name.ru)
        }
        expect(source.evidence.sourceMetahubLinks).toHaveLength(25)
        expect(source.evidence.sourceLinks).toHaveLength(1)
        const importedGraphLinks = await verifyImportedGraphLinkCounts(api, importedApplicationIds)
        expect(importedGraphLinks).toEqual({
            publicationLinks: source.evidence.sourceMetahubLinks.length,
            applicationLinks: source.evidence.sourceLinks.length
        })
        expect(new Set(targetIds).size).toBe(targetIds.length)
        for (const targetId of targetIds) {
            expect(targetId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)
        }

        const sourceMmoomm = source.evidence.applications.find(({ key }) => key === 'mmoomm-full-window')
        const sourceRingo = source.evidence.applications.find(({ key }) => key === 'ringo-standalone')
        const sourceMmoommMetahub = source.evidence.sourceMetahubs.find(({ key }) => key === 'mmoomm-runtime')
        if (!sourceMmoomm || !sourceRingo || !sourceMmoommMetahub) {
            throw new Error('The exported suite is missing its MMOOMM application, Ringo application, or MMOOMM runtime source')
        }
        const importedMmoommId = importedApplicationIds.get(sourceMmoomm.applicationId)
        const importedRingoId = importedApplicationIds.get(sourceRingo.applicationId)
        expect(importedMmoommId).toBeDefined()
        expect(importedRingoId).toBeDefined()
        if (!importedMmoommId || !importedRingoId) throw new Error('The clean-target application mapping is incomplete')

        const mmoommRestoreTarget = metahubSourceMappings.sources[sourceMmoommMetahub.metahubId]
        if (!mmoommRestoreTarget) throw new Error('The MMOOMM source is missing its durable restore target')
        const mmoommRestoreMappings = mmoommRestoreTarget.restoreMappings
        expect(Object.keys(mmoommRestoreMappings.entityIds).length, 'MMOOMM restore must include entity identifiers').toBeGreaterThan(0)
        expect(
            Object.keys(mmoommRestoreMappings.playCanvasProjectIds).length,
            'MMOOMM restore must include PlayCanvas projects'
        ).toBeGreaterThan(0)
        expect(
            Object.keys(mmoommRestoreMappings.playCanvasSceneIds).length,
            'MMOOMM restore must include PlayCanvas scenes'
        ).toBeGreaterThan(0)
        expect(
            Object.keys(mmoommRestoreMappings.runtimeManifestChecksums).length,
            'MMOOMM restore must include regenerated runtime manifest checksums'
        ).toBeGreaterThan(0)
        const mappedRuntimeManifests = await loadMappedPlayCanvasRuntime(api, importedMmoommId, mmoommRestoreMappings)
        const layoutRestoreEvidence = await verifyMappedApplicationLayouts(
            api,
            importedMmoommId,
            mmoommRestoreMappings,
            mappedRuntimeManifests
        )
        const runtimeWidgetId = layoutRestoreEvidence.globalWidgetId
        const importedProvidersResponse = await apiGet(api, `/api/v1/applications/${importedMmoommId}/ringo/providers`)
        expect(importedProvidersResponse.ok).toBe(true)
        const importedProviders = (await importedProvidersResponse.json()) as Array<{
            providerApplicationId?: unknown
            capability?: unknown
            contractVersion?: unknown
        }>
        expect(importedProviders).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    providerApplicationId: importedRingoId,
                    capability: 'messaging.conversations',
                    contractVersion: '2'
                })
            ])
        )

        const importScreenshot = await page.screenshot({ fullPage: true })
        await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.importSuccess, importScreenshot)
        await testInfo.attach('mmoomm-clean-suite-import-success.png', {
            body: importScreenshot,
            contentType: 'image/png'
        })

        const standaloneMessage = `Ringo standalone ${suiteRunId} ${runManifest.runId}`
        const mmoommMessage = `MMOOMM Ringo ${suiteRunId} ${runManifest.runId}`
        const ringoAttachment = createRingoAttachmentFixture(`${suiteRunId}:${runManifest.runId}`)
        await page.goto(`/a/${importedRingoId}?locale=en&themeVariant=dark`)
        await expect(page.getByRole('heading', { name: 'Application conversations' })).toBeVisible({ timeout: 120_000 })
        await page.getByRole('button', { name: 'New conversation' }).click()
        const standaloneComposer = page.getByRole('textbox', { name: 'Message' })
        await expect(standaloneComposer).toBeVisible()
        await standaloneComposer.fill(standaloneMessage)
        await page.locator('input[type="file"][aria-label="Attach file"]').setInputFiles({
            name: ringoAttachment.fileName,
            mimeType: ringoAttachment.mediaType,
            buffer: ringoAttachment.bytes
        })
        await expect(page.getByText(ringoAttachment.fileName, { exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Send', exact: true }).click()
        await expect(page.getByText(standaloneMessage, { exact: true })).toBeVisible()
        await expect(page.getByText(ringoAttachment.fileName, { exact: true })).toBeVisible()
        await expectNoPageHorizontalOverflow(page, 'Imported standalone Ringo en/dark/desktop')
        const standaloneScreenshot = await page.screenshot({ fullPage: true })
        await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.ringoStandalone, standaloneScreenshot)
        await testInfo.attach('mmoomm-clean-suite-ringo-standalone.png', {
            body: standaloneScreenshot,
            contentType: 'image/png'
        })

        let integritySnapshotRequestCount = 0
        let integritySnapshotRecoveryEnabled = false
        const integrityCommandPath = `/api/v1/applications/${importedMmoommId}/runtime/mmoomm/commands`
        await page.route('**/api/v1/applications/**/runtime/mmoomm/commands**', async (route) => {
            const request = route.request()
            if (request.method() === 'POST' && new URL(request.url()).pathname === integrityCommandPath) {
                const body = request.postDataJSON() as { commandName?: unknown } | null
                if (body?.commandName === 'mmoomm.ship-integrity.snapshot') {
                    integritySnapshotRequestCount += 1
                    if (!integritySnapshotRecoveryEnabled) {
                        await route.fulfill({
                            status: 503,
                            contentType: 'application/json',
                            body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Temporary test failure' } })
                        })
                        return
                    }
                }
            }
            await route.continue()
        })
        await page.goto(`/a/${importedMmoommId}?locale=en&themeVariant=dark`)
        const runtime = page.locator('[data-playcanvas-runtime]')
        const canvas = runtime.locator('canvas')
        const viewport = runtime.locator('[data-slot="viewport"]')
        const overlay = runtime.locator('[data-slot="overlay"]')
        const gameUi = page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui')
        const configureMmoommPreferences = async (locale: 'en' | 'ru', theme: 'light' | 'dark'): Promise<void> => {
            const overview = gameUi.locator('[data-mmoomm-window="overview"]')
            const localeField = overview.locator('[data-onboarding-field="locale"]')
            const themeField = overview.locator('[data-onboarding-field="theme"]')
            const [currentLocale, currentTheme] = await Promise.all([localeField.inputValue(), themeField.inputValue()])
            if (currentLocale === locale && currentTheme === theme) return

            await localeField.selectOption(locale)
            await themeField.selectOption(theme)
            await overview.locator('[data-onboarding-action="save-settings"]').click()
            await expect
                .poll(
                    async () => {
                        const snapshot = await executeRequiredRuntimeCommand(
                            api,
                            importedMmoommId,
                            runtimeWidgetId,
                            'mmoomm.onboarding.snapshot'
                        )
                        return requireRecord(snapshot.settings, 'Saved MMOOMM settings')
                    },
                    { timeout: 60_000, message: `MMOOMM runtime preferences must persist ${locale}/${theme}` }
                )
                .toMatchObject({ locale, theme })

            const connectedStatus =
                locale === 'ru' ? /^(?:Подключено|Соединение восстановлено)$/u : /^(?:Realtime connected|Realtime restored)$/u
            await expect(gameUi.getByText(connectedStatus)).toBeVisible({ timeout: 60_000 })
        }
        await expect(runtime, 'The imported application must launch the full-window PlayCanvas renderer').toBeVisible({ timeout: 180_000 })
        await expect(
            page.locator('[class^="Mui"], [class*=" Mui"]'),
            'The imported MMOOMM runtime must not render the retired MUI shell'
        ).toHaveCount(0)
        await expect(canvas).toHaveCount(1)
        const stage = gameUi.locator('.mmoomm-browser-ui__stage')
        const navigationRail = gameUi.locator('.mmoomm-browser-ui__rail')
        const expectFullWindowGeometry = async (label: string): Promise<void> => {
            await expect
                .poll(
                    async () => {
                        const runtimeBox = await runtime.boundingBox()
                        const viewportBox = await viewport.boundingBox()
                        const canvasBox = await canvas.boundingBox()
                        const overlayBox = await overlay.boundingBox()
                        const toolbar = runtime.locator('[data-slot="toolbar"]')
                        const status = runtime.locator('[data-slot="status"]')
                        const toolbarBox = await toolbar.boundingBox()
                        const statusBox = await status.boundingBox()
                        const toolbarVisible = await toolbar.isVisible()
                        const statusVisible = await status.isVisible()
                        const returnControl = runtime.locator('.playcanvasApplicationRuntime__return')
                        const returnControlBox = await returnControl.boundingBox()
                        const gameUiBox = await gameUi.boundingBox()
                        const stageBox = await stage.boundingBox()
                        const navigationRailBox = await navigationRail.boundingBox()
                        const viewportSize = page.viewportSize()
                        if (
                            !runtimeBox ||
                            !viewportBox ||
                            !canvasBox ||
                            !overlayBox ||
                            !returnControlBox ||
                            !gameUiBox ||
                            !stageBox ||
                            !navigationRailBox ||
                            !viewportSize
                        ) {
                            return { fullBleed: false, productUiSafeArea: false, workspaceReachesEdges: false }
                        }
                        const near = (actual: number, expected: number) => Math.abs(actual - expected) <= 2
                        const coversViewport = (box: NonNullable<typeof runtimeBox>) =>
                            near(box.x, 0) && near(box.y, 0) && near(box.width, viewportSize.width) && near(box.height, viewportSize.height)
                        const fullBleed = [runtimeBox, viewportBox, canvasBox, overlayBox].every(coversViewport)
                        const productUiSafeArea = coversViewport(gameUiBox)
                        const hostChromeHidden = !toolbarVisible && !statusVisible
                        const returnControlBackground = await returnControl.evaluate((element) => getComputedStyle(element).backgroundColor)
                        const returnControlSurface = !['transparent', 'rgba(0, 0, 0, 0)'].includes(returnControlBackground)
                        const mobileLayout = viewportSize.width <= 672
                        const workspaceReachesEdges = mobileLayout
                            ? near(stageBox.x, 0) &&
                              near(stageBox.y, gameUiBox.y) &&
                              near(stageBox.width, viewportSize.width) &&
                              near(stageBox.y + stageBox.height, navigationRailBox.y) &&
                              near(navigationRailBox.x, 0) &&
                              near(navigationRailBox.width, viewportSize.width) &&
                              near(navigationRailBox.y + navigationRailBox.height, gameUiBox.y + gameUiBox.height)
                            : near(stageBox.y, gameUiBox.y) &&
                              near(stageBox.height, gameUiBox.height) &&
                              near(navigationRailBox.x, 0) &&
                              near(navigationRailBox.y, gameUiBox.y) &&
                              near(navigationRailBox.height, gameUiBox.height) &&
                              near(stageBox.x, navigationRailBox.x + navigationRailBox.width) &&
                              near(stageBox.x + stageBox.width, viewportSize.width)
                        return {
                            fullBleed,
                            productUiSafeArea,
                            hostChromeHidden,
                            workspaceReachesEdges,
                            returnControlSurface,
                            geometry: {
                                viewport: viewportSize,
                                runtime: runtimeBox,
                                playCanvasViewport: viewportBox,
                                canvas: canvasBox,
                                overlay: overlayBox,
                                toolbar: { visible: toolbarVisible, box: toolbarBox },
                                status: { visible: statusVisible, box: statusBox },
                                returnControl: { ...returnControlBox, backgroundColor: returnControlBackground },
                                productUi: gameUiBox,
                                stage: stageBox,
                                navigationRail: navigationRailBox
                            }
                        }
                    },
                    {
                        message: `${label}: the canvas and PCUI workspace must fill the viewport with host toolbar and status bar hidden`
                    }
                )
                .toMatchObject({
                    fullBleed: true,
                    productUiSafeArea: true,
                    hostChromeHidden: true,
                    workspaceReachesEdges: true,
                    returnControlSurface: true
                })
        }
        const expectWorkspaceWindowWithinViewport = async (window: Locator, label: string): Promise<void> => {
            await expect
                .poll(
                    async () => {
                        const windowBox = await window.boundingBox()
                        const railBox = await navigationRail.boundingBox()
                        const size = page.viewportSize()
                        if (!windowBox || !railBox || !size) return false
                        const withinViewport =
                            windowBox.x >= -2 &&
                            windowBox.y >= -2 &&
                            windowBox.x + windowBox.width <= size.width + 2 &&
                            windowBox.y + windowBox.height <= size.height + 2
                        const clearsNavigation =
                            size.width <= 672
                                ? windowBox.y + windowBox.height <= railBox.y + 2 || windowBox.y >= railBox.y + railBox.height - 2
                                : windowBox.x >= railBox.x + railBox.width - 2
                        return withinViewport && clearsNavigation
                    },
                    { message: `${label}: the open workspace window must stay inside the viewport and clear navigation` }
                )
                .toBe(true)
        }
        await expectFullWindowGeometry('Imported MMOOMM desktop runtime')
        await expect(gameUi.locator('.mmoomm-browser-ui__rail')).toBeVisible()
        await expectMmoommCanvasPainted(page, canvas)
        await expect(gameUi).toBeVisible({ timeout: 180_000 })
        await expect
            .poll(() => integritySnapshotRequestCount, {
                timeout: 60_000,
                message: 'The imported runtime must request an authoritative ship-integrity snapshot through its browser client'
            })
            .toBeGreaterThan(0)
        const importedPreferencesBeforeFirstFlight = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.onboarding.snapshot'
        )
        expect(importedPreferencesBeforeFirstFlight).toMatchObject({
            settingsConfigured: true,
            settings: { locale: 'ru', theme: 'dark', cameraSensitivity: 145 }
        })
        await expect(gameUi.getByText('Подключено', { exact: true })).toBeVisible({ timeout: 180_000 })
        const overviewToggle = gameUi.locator('[data-mmoomm-window-toggle="overview"]')
        if ((await overviewToggle.getAttribute('aria-pressed')) !== 'true') await overviewToggle.click()
        const firstFlightInstructions = gameUi.locator('[data-onboarding-instructions]')
        await expect(firstFlightInstructions).toContainText('управление вашим кораблём запрашивается автоматически')
        await expect(firstFlightInstructions).toContainText('Дважды щёлкните по свободному месту')
        const overviewBody = gameUi.locator('[data-mmoomm-window="overview"] .mmoomm-browser-ui__window-body')
        const firstFlightInstructionsBox = await firstFlightInstructions.boundingBox()
        const overviewBodyBox = await overviewBody.boundingBox()
        if (!firstFlightInstructionsBox || !overviewBodyBox) {
            throw new Error('First-flight instructions are not laid out inside the overview window')
        }
        expect(firstFlightInstructionsBox.y).toBeGreaterThanOrEqual(overviewBodyBox.y - 1)
        expect(firstFlightInstructionsBox.y + firstFlightInstructionsBox.height).toBeLessThanOrEqual(
            overviewBodyBox.y + overviewBodyBox.height + 1
        )
        const preferenceImportReceiptEvidence = await withE2eDatabaseClient(async (client) => {
            const result = await client.query<{ datasetKey: string; receiptCount: number; targetRecordCount: number }>(
                `SELECT dataset_key AS "datasetKey",
                        COUNT(*)::int AS "receiptCount",
                        COUNT(DISTINCT target_record_id)::int AS "targetRecordCount"
                 FROM applications.obj_suite_archive_data_transfer_receipts
                 WHERE target_application_id = $1
                   AND dataset_key = $2
                 GROUP BY dataset_key`,
                [importedMmoommId, 'mmoomm.pilot-preferences.v1']
            )
            expect(result.rows).toEqual([{ datasetKey: 'mmoomm.pilot-preferences.v1', receiptCount: 1, targetRecordCount: 1 }])
            return result.rows[0]!
        })
        const integrityRequestsBeforeFirstFlight = integritySnapshotRequestCount
        await completeMmoommFirstFlight(page, 'Imported MMOOMM full-window runtime', 'required')
        await expect
            .poll(() => integritySnapshotRequestCount, {
                timeout: 60_000,
                message: 'Ship assignment must retry the initial unavailable integrity snapshot'
            })
            .toBeGreaterThan(integrityRequestsBeforeFirstFlight)
        const importedPreferencesAfterFirstFlight = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.onboarding.snapshot'
        )
        expect(importedPreferencesAfterFirstFlight.settings).toEqual({ locale: 'ru', theme: 'dark', cameraSensitivity: 145 })
        await configureMmoommPreferences('en', 'dark')
        await expect(canvas, 'The imported runtime must render both authored Sol/Frontier gate landmarks').toHaveAttribute(
            'data-jump-gate-landmark-count',
            '2'
        )
        await expect
            .poll(async () => Number(await canvas.getAttribute('data-mining-asteroid-count')), {
                timeout: 120_000,
                message: 'The runtime must render asteroids received from the authoritative mining state'
            })
            .toBeGreaterThan(0)
        const initialMiningState = await fetchMiningStateViaApi(api, importedMmoommId)
        expect(initialMiningState.status, 'The initial mining belt snapshot must be readable').toBe(200)
        expect(initialMiningState.payload?.asteroids.some(({ status }) => status === 'Active')).toBe(true)
        await expect(canvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: 180_000 })
        await expect
            .poll(
                async () =>
                    canvas.evaluate((element) => {
                        const runtimeCanvas = element as HTMLCanvasElement
                        const shipScreenX = Number(runtimeCanvas.dataset.shipScreenX)
                        const shipScreenY = Number(runtimeCanvas.dataset.shipScreenY)
                        const stationScreenX = Number(runtimeCanvas.dataset.stationScreenX)
                        const stationScreenY = Number(runtimeCanvas.dataset.stationScreenY)
                        const cameraDistance = Number(runtimeCanvas.dataset.cameraDistance)
                        return (
                            Number.isFinite(shipScreenX) &&
                            Number.isFinite(shipScreenY) &&
                            Number.isFinite(stationScreenX) &&
                            Number.isFinite(stationScreenY) &&
                            Number.isFinite(cameraDistance) &&
                            shipScreenX > 1 &&
                            shipScreenX < runtimeCanvas.width - 1 &&
                            shipScreenY > 1 &&
                            shipScreenY < runtimeCanvas.height - 1 &&
                            stationScreenX > 1 &&
                            stationScreenX < runtimeCanvas.width - 1 &&
                            stationScreenY > 1 &&
                            stationScreenY < runtimeCanvas.height - 1
                        )
                    }),
                {
                    timeout: 90_000,
                    message: 'The imported box ship, box station, and follow camera must project inside the PlayCanvas viewport'
                }
            )
            .toBe(true)
        const firstFlightScreenshot = await page.screenshot({ fullPage: true })
        await testInfo.attach('mmoomm-imported-runtime-visible-ship.png', {
            body: firstFlightScreenshot,
            contentType: 'image/png'
        })

        const primaryJourneyLabel = 'Imported MMOOMM primary journey'
        const moveToTarget = gameUi.getByRole('button', { name: 'Move to target', exact: true })
        const stopMovement = gameUi.getByRole('button', { name: 'Stop', exact: true })
        const realtimeStatus = gameUi.getByText(/^(?:Realtime connected|Realtime restored|Realtime reconnecting|Realtime disconnected)$/u)
        await expectMmoommShipControlLeaseActive(page, gameUi, primaryJourneyLabel)
        const controlsWindow = gameUi.locator('[data-mmoomm-window="controls"]')
        await expect(controlsWindow.locator('[data-mmoomm-control-lease-status]')).toHaveText('Ship control is active')
        await expect(gameUi.locator('[data-mmoomm-window="telemetry"]')).toBeHidden()

        const integrityToggle = gameUi.locator('[data-mmoomm-window-toggle="integrity"]')
        const integrityWindow = gameUi.locator('[data-mmoomm-window="integrity"]')
        await expect(integrityToggle, `${primaryJourneyLabel}: ship-integrity section is available`).toBeEnabled()
        if ((await integrityToggle.getAttribute('aria-pressed')) !== 'true') await integrityToggle.click()
        await expect(integrityWindow, `${primaryJourneyLabel}: ship-integrity section is visible`).toBeVisible()
        await expectWorkspaceWindowWithinViewport(integrityWindow, `${primaryJourneyLabel}: ship-integrity window`)
        const integrityUnavailable = integrityWindow.getByText('Ship integrity data is unavailable. Refresh and try again.', {
            exact: true
        })
        await expect(integrityUnavailable, `${primaryJourneyLabel}: transient failure must be localized and retryable`).toBeVisible()
        const integrityRefresh = integrityWindow.locator('[data-mmoomm-ship-integrity-action="refresh"]')
        await expect(integrityRefresh).toBeEnabled()
        const integrityRequestsBeforeManualRefresh = integritySnapshotRequestCount
        integritySnapshotRecoveryEnabled = true
        await integrityRefresh.click()
        await expect
            .poll(() => integritySnapshotRequestCount, {
                timeout: 30_000,
                message: `${primaryJourneyLabel}: manual refresh must issue a new authoritative snapshot request`
            })
            .toBeGreaterThan(integrityRequestsBeforeManualRefresh)
        await expect(integrityUnavailable, `${primaryJourneyLabel}: successful retry must clear the transient error`).toBeHidden()
        const integritySnapshotResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship-integrity.snapshot'
        )
        expect(integritySnapshotResult.kind).toBe('snapshot')
        const authoritativeIntegritySnapshot = requireRecord(integritySnapshotResult.snapshot, 'Authoritative ship integrity snapshot')
        const integrityProgress = integrityWindow.locator('progress')
        await expect(integrityProgress, `${primaryJourneyLabel}: the integrity gauge must be visible`).toBeVisible()
        const runtimeLocale = new URL(page.url()).searchParams.get('locale') === 'ru' ? 'ru' : 'en'
        const integrityValueText = new Intl.NumberFormat(runtimeLocale === 'ru' ? 'ru-RU' : 'en-US').format(
            Number(authoritativeIntegritySnapshot.integrity)
        )
        const integrityMaximumText = new Intl.NumberFormat(runtimeLocale === 'ru' ? 'ru-RU' : 'en-US').format(
            Number(authoritativeIntegritySnapshot.maxIntegrity)
        )
        const shipName = requireRecord(authoritativeIntegritySnapshot.shipName, 'Localized authoritative ship name')
        await expect(
            integrityWindow.getByText(`${runtimeLocale === 'ru' ? 'Корабль' : 'Ship'}: ${String(shipName[runtimeLocale])}`, {
                exact: true
            }),
            `${primaryJourneyLabel}: the panel must show the localized ship name from the authoritative snapshot`
        ).toBeVisible({ timeout: 60_000 })
        await expect(
            integrityWindow.getByText(
                /^(?:Ship integrity data is unavailable\. Refresh and try again\.|Данные целостности недоступны\. Обновите их и повторите попытку\.)$/u
            )
        ).toHaveCount(0)
        await expect(integrityProgress).toHaveAttribute('value', String(authoritativeIntegritySnapshot.integrity))
        await expect(integrityProgress).toHaveAttribute('max', String(authoritativeIntegritySnapshot.maxIntegrity))
        await expect(integrityProgress).toHaveAttribute('aria-valuenow', String(authoritativeIntegritySnapshot.integrity))
        await expect(integrityProgress).toHaveAttribute('aria-valuemax', String(authoritativeIntegritySnapshot.maxIntegrity))
        await expect(
            integrityWindow.getByText(
                `${runtimeLocale === 'ru' ? 'Целостность' : 'Integrity'}: ${integrityValueText} / ${integrityMaximumText}`,
                { exact: true }
            ),
            `${primaryJourneyLabel}: visible integrity numbers must match the authoritative snapshot`
        ).toBeVisible()
        expect(
            await integrityProgress.evaluate((element) => ({
                value: (element as HTMLProgressElement).value,
                max: (element as HTMLProgressElement).max
            })),
            `${primaryJourneyLabel}: the browser-rendered gauge must use the authoritative integrity values`
        ).toEqual({
            value: authoritativeIntegritySnapshot.integrity,
            max: authoritativeIntegritySnapshot.maxIntegrity
        })
        const integrityWindowBox = await integrityWindow.boundingBox()
        const navigationRailBox = await gameUi.locator('.mmoomm-browser-ui__rail').boundingBox()
        const viewportSize = page.viewportSize()
        if (!integrityWindowBox || !navigationRailBox || !viewportSize) {
            throw new Error(`${primaryJourneyLabel}: runtime window geometry is unavailable`)
        }
        expect(integrityWindowBox.x, `${primaryJourneyLabel}: the window must remain beside the navigation rail`).toBeGreaterThanOrEqual(
            navigationRailBox.x + navigationRailBox.width - 2
        )
        expect(
            integrityWindowBox.x + integrityWindowBox.width,
            `${primaryJourneyLabel}: the window must remain inside the viewport`
        ).toBeLessThanOrEqual(viewportSize.width + 2)

        const canvasBox = await canvas.boundingBox()
        if (!canvasBox) throw new Error(`${primaryJourneyLabel}: full-window canvas bounds are unavailable for wheel zoom`)
        const wheelPoint = { x: canvasBox.x + canvasBox.width * 0.82, y: canvasBox.y + canvasBox.height * 0.72 }
        await page.mouse.move(wheelPoint.x, wheelPoint.y)
        const cameraDistanceBeforeWheel = Number(await canvas.getAttribute('data-camera-distance'))
        expect(Number.isFinite(cameraDistanceBeforeWheel)).toBe(true)
        const pageScrollBeforeWheel = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))
        await page.mouse.wheel(0, -120)
        await expect
            .poll(async () => Number(await canvas.getAttribute('data-camera-distance')), { timeout: 10_000 })
            .toBeLessThan(cameraDistanceBeforeWheel)
        const cameraDistanceAfterZoomIn = Number(await canvas.getAttribute('data-camera-distance'))
        await page.mouse.wheel(0, 120)
        await expect
            .poll(async () => Number(await canvas.getAttribute('data-camera-distance')), { timeout: 10_000 })
            .toBeGreaterThan(cameraDistanceAfterZoomIn)
        expect(await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(pageScrollBeforeWheel)

        const initialEconomy = await fetchEconomySummaryViaApi(api, importedMmoommId)
        expect(initialEconomy.status, `${primaryJourneyLabel}: economy snapshot before flight`).toBe(200)
        if (!initialEconomy.payload) throw new Error(`${primaryJourneyLabel}: economy snapshot is missing`)
        let stationEconomy = initialEconomy.payload
        if (!stationEconomy.atStation) {
            await moveToTarget.focus()
            await page.keyboard.press('Enter')
            await expect(canvas).toHaveAttribute('data-last-intent-kind', 'move_to_object', { timeout: 15_000 })
            stationEconomy = await expectEconomyArrivalViaApi(api, importedMmoommId, {
                timeoutMs: 240_000,
                label: `${primaryJourneyLabel}: visible station flight`
            })
            await stopMovement.focus()
            await page.keyboard.press('Enter')
            await expect(canvas).toHaveAttribute('data-last-intent-kind', 'stop', { timeout: 15_000 })
        }
        expect(stationEconomy.atStation, `${primaryJourneyLabel}: ship must reach a station`).toBe(true)

        const shipOperationsResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.operations.snapshot'
        )
        expect(shipOperationsResult.kind).toBe('snapshot')
        let shipOperationsSnapshot = requireRecord(shipOperationsResult.snapshot, 'Ship operations snapshot')
        const shipId = requireUuidV7(shipOperationsSnapshot.shipId, 'Ship operations shipId')
        const shipModel = requireRecord(shipOperationsSnapshot.model, 'Ship operations model')
        const shipModelCode = requireString(shipModel.modelCode, 'Ship operations modelCode')
        const shipSlots = requireRecordArray(shipModel.slots, 'Ship operations slots')
        const shipItems = requireRecordArray(shipOperationsSnapshot.items, 'Ship operations items')
        const shipFitting = requireRecordArray(shipOperationsSnapshot.fitting, 'Ship operations fitting')
        const nearbyStations = requireRecordArray(shipOperationsSnapshot.nearbyStations, 'Ship operations nearby stations')
        expect(nearbyStations.length, `${primaryJourneyLabel}: a docked station must be available to ship operations`).toBeGreaterThan(0)

        const stationWithEquipment = nearbyStations
            .map((station) => ({ station, inventory: requireRecordArray(station.inventory, 'Station inventory') }))
            .map(({ station, inventory }) => {
                for (const inventoryLine of inventory) {
                    if (requireNumber(inventoryLine.quantity, 'Station inventory quantity') < 1) continue
                    const itemCode = requireString(inventoryLine.itemCode, 'Station inventory itemCode')
                    const item = shipItems.find((candidate) => candidate.itemCode === itemCode)
                    if (!item) continue
                    const compatibleSlotKinds = Array.isArray(item.compatibleSlotKinds)
                        ? item.compatibleSlotKinds.filter((value): value is string => typeof value === 'string')
                        : []
                    const allowedShipModels = Array.isArray(item.allowedShipModelCodes)
                        ? item.allowedShipModelCodes.filter((value): value is string => typeof value === 'string')
                        : []
                    const slot = shipSlots.find((candidate) => {
                        const slotCode = requireString(candidate.code, 'Ship slot code')
                        const slotKind = requireString(candidate.kind, 'Ship slot kind')
                        const current = shipFitting.find((entry) => entry.slotCode === slotCode)
                        const isEmpty = current?.itemCode === null || current?.itemCode === undefined
                        return (
                            isEmpty &&
                            compatibleSlotKinds.includes(slotKind) &&
                            (allowedShipModels.length === 0 || allowedShipModels.includes(shipModelCode)) &&
                            requireNumber(item.powerDraw, 'Ship item powerDraw') <=
                                requireNumber(candidate.maxPowerDraw, 'Ship slot maxPowerDraw')
                        )
                    })
                    if (slot) return { station, item, slot }
                }
                return null
            })
            .find(
                (
                    candidate
                ): candidate is { station: Record<string, unknown>; item: Record<string, unknown>; slot: Record<string, unknown> } =>
                    candidate !== null
            )
        if (!stationWithEquipment) throw new Error(`${primaryJourneyLabel}: no compatible station equipment is available for fitting`)

        const fittingStationId = requireUuidV7(stationWithEquipment.station.stationId, 'Ship fitting stationId')
        const fittingItemCode = requireString(stationWithEquipment.item.itemCode, 'Ship fitting itemCode')
        const fittingSlotCode = requireString(stationWithEquipment.slot.code, 'Ship fitting slotCode')
        const fittingAssignments = shipSlots.map((slot) => {
            const slotCode = requireString(slot.code, 'Ship fitting slot code')
            const current = shipFitting.find((entry) => entry.slotCode === slotCode)
            return {
                slotCode,
                itemCode: slotCode === fittingSlotCode ? fittingItemCode : typeof current?.itemCode === 'string' ? current.itemCode : null
            }
        })
        const inventoryTransferResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.inventory.transfer',
            {
                shipId,
                stationId: fittingStationId,
                direction: 'to_ship',
                itemCode: fittingItemCode,
                quantity: 1
            }
        )
        expect(inventoryTransferResult.kind).toBe('transfer')
        shipOperationsSnapshot = requireRecord(inventoryTransferResult.snapshot, 'Ship operations transfer snapshot')
        const fittingPreview = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.ship.fitting.preview', {
            shipId,
            assignments: fittingAssignments
        })
        expect(fittingPreview.kind).toBe('fit-preview')
        expect(
            fittingPreview.valid,
            `${primaryJourneyLabel}: dynamically selected fitting must be valid (code=${String(
                fittingPreview.code ?? 'none'
            )}, item=${fittingItemCode}, slot=${fittingSlotCode}, model=${shipModelCode})`
        ).toBe(true)
        const fittingApply = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.ship.fitting.apply', {
            shipId,
            assignments: fittingAssignments
        })
        expect(fittingApply.kind).toBe('fit-applied')
        shipOperationsSnapshot = requireRecord(fittingApply.snapshot, 'Ship operations fitted snapshot')
        expect(
            requireRecordArray(shipOperationsSnapshot.fitting, 'Ship operations fitted slots').some(
                (entry) => entry.slotCode === fittingSlotCode && entry.itemCode === fittingItemCode
            ),
            `${primaryJourneyLabel}: applied fitting must persist in the public snapshot`
        ).toBe(true)

        const fittedInventorySnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.operations.snapshot',
            { shipId }
        )
        const fittedOperationsSnapshot = requireRecord(fittedInventorySnapshot.snapshot, 'Fitted ship operations snapshot')
        const fittedCargo = requireRecordArray(fittedOperationsSnapshot.cargo, 'Fitted ship cargo')
        expect(
            fittedCargo.some((entry) => entry.itemCode === fittingItemCode),
            `${primaryJourneyLabel}: an equipped item must be debited from canonical cargo`
        ).toBe(false)

        const unfittingAssignments = fittingAssignments.map((assignment) =>
            assignment.slotCode === fittingSlotCode ? { ...assignment, itemCode: null } : assignment
        )
        const fittingRemove = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.ship.fitting.apply', {
            shipId,
            assignments: unfittingAssignments
        })
        expect(fittingRemove.kind).toBe('fit-applied')
        const unfittedInventorySnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.operations.snapshot',
            { shipId }
        )
        const unfittedOperationsSnapshot = requireRecord(unfittedInventorySnapshot.snapshot, 'Unfitted ship operations snapshot')
        const unfittedCargo = requireRecordArray(unfittedOperationsSnapshot.cargo, 'Unfitted ship cargo')
        expect(
            unfittedCargo.some((entry) => entry.itemCode === fittingItemCode && Number(entry.quantity) === 1),
            `${primaryJourneyLabel}: removing a module must restore one item to canonical cargo`
        ).toBe(true)

        const marketSell = stationEconomy.market.find((entry) => {
            if (entry.side !== 'sell') return false
            return stationEconomy.cargo.some(
                (cargo) => cargo.nomenclatureCode === entry.nomenclatureCode && Number.isFinite(cargo.quantity) && cargo.quantity >= 1
            )
        })
        const marketBuy = stationEconomy.market.find(
            (entry) =>
                entry.side === 'buy' && Number.isFinite(entry.price) && entry.price > 0 && stationEconomy.wallet.balance >= entry.price
        )
        const tradeEntry = marketSell ?? marketBuy
        if (!tradeEntry) throw new Error(`${primaryJourneyLabel}: no affordable market operation is available`)
        const tradePayload = { nomenclatureCode: tradeEntry.nomenclatureCode, quantity: 1 }
        const tradeOperationId = generateUuidV7()
        const economyTrade = await tradeViaApi(api, importedMmoommId, tradeEntry.side, tradePayload, tradeOperationId)
        expect(
            economyTrade.status,
            `${primaryJourneyLabel}: persistent economy trade (code=${String(economyTrade.payload?.code ?? 'none')}; error=${String(
                economyTrade.payload?.error ?? 'none'
            )})`
        ).toBe(200)
        if (!economyTrade.payload) throw new Error(`${primaryJourneyLabel}: market trade response is missing`)
        const economyTradeReplay = await tradeViaApi(api, importedMmoommId, tradeEntry.side, tradePayload, tradeOperationId)
        expect(economyTradeReplay.status, `${primaryJourneyLabel}: market retry must succeed`).toBe(200)
        expect(economyTradeReplay.payload, `${primaryJourneyLabel}: idempotent market retry must return the original result`).toEqual(
            economyTrade.payload
        )
        const economyAfterTrade = await fetchEconomySummaryViaApi(api, importedMmoommId)
        expect(economyAfterTrade.status).toBe(200)
        if (!economyAfterTrade.payload) throw new Error(`${primaryJourneyLabel}: economy summary after trade is missing`)
        expect(
            economyAfterTrade.payload.operations.length,
            `${primaryJourneyLabel}: one idempotent trade must create exactly one ledger operation`
        ).toBe(stationEconomy.operations.length + 1)
        const walletDelta = tradeEntry.side === 'sell' ? tradeEntry.price : -tradeEntry.price
        expect(economyAfterTrade.payload.wallet.balance).toBeCloseTo(stationEconomy.wallet.balance + walletDelta, 4)
        const cargoQuantityBeforeTrade =
            stationEconomy.cargo.find((entry) => entry.nomenclatureCode === tradeEntry.nomenclatureCode)?.quantity ?? 0
        const cargoQuantityAfterTrade =
            economyAfterTrade.payload.cargo.find((entry) => entry.nomenclatureCode === tradeEntry.nomenclatureCode)?.quantity ?? 0
        expect(cargoQuantityAfterTrade).toBe(cargoQuantityBeforeTrade + (tradeEntry.side === 'sell' ? -1 : 1))

        const fittingRestore = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.ship.fitting.apply', {
            shipId,
            assignments: fittingAssignments
        })
        expect(fittingRestore.kind).toBe('fit-applied')
        const refittedInventorySnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.operations.snapshot',
            { shipId }
        )
        const refittedOperationsSnapshot = requireRecord(refittedInventorySnapshot.snapshot, 'Refitted ship operations snapshot')
        expect(
            requireRecordArray(refittedOperationsSnapshot.cargo, 'Refitted ship cargo').some((entry) => entry.itemCode === fittingItemCode),
            `${primaryJourneyLabel}: refitting must remove one item from canonical cargo`
        ).toBe(false)

        const productionInitialization = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.production.initialize'
        )
        const productionStateId = requireUuidV7(productionInitialization.productionStateId, 'Production stateId')
        const productionFacilityId = requireUuidV7(productionInitialization.facilityId, 'Production facilityId')
        const productionWorldId = requireUuidV7(productionInitialization.worldId, 'Production worldId')
        let productionRevision = requireNumber(productionInitialization.revision, 'Production revision')
        const productionJobId = generateUuidV7()
        const productionReserve = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.production.reserve', {
            productionStateId,
            facilityId: productionFacilityId,
            worldId: productionWorldId,
            expectedRevision: productionRevision,
            jobId: productionJobId,
            plan: {
                steps: [{ stepId: 'smelt-ore-step', recipeId: 'smelt-ore', batches: 1, dependsOnStepIds: [] }]
            }
        })
        expect(productionReserve.status).toBe('reserved')
        productionRevision = requireNumber(productionReserve.revision, 'Production reserve revision')
        const productionCancel = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.production.cancel', {
            productionStateId,
            facilityId: productionFacilityId,
            worldId: productionWorldId,
            expectedRevision: productionRevision,
            jobId: productionJobId
        })
        expect(productionCancel.status).toBe('cancelled')
        productionRevision = requireNumber(productionCancel.revision, 'Production cancel revision')

        const productionWindow = gameUi.locator('[data-mmoomm-window="production"]')
        const productionToggle = gameUi.locator('[data-mmoomm-window-toggle="production"]')
        if ((await productionToggle.getAttribute('aria-pressed')) !== 'true') await productionToggle.click()
        await expect(productionWindow, `${primaryJourneyLabel}: production editor must open in the imported PCUI runtime`).toBeVisible()
        await productionWindow.getByRole('button', { name: 'Reload production data', exact: true }).click()
        const productionGraph = productionWindow.getByTestId('production-plan-graph')
        await expect(productionGraph, `${primaryJourneyLabel}: production graph must load the authoritative production state`).toBeVisible({
            timeout: 60_000
        })
        await expect(productionGraph.getByTestId('production-plan-node')).toHaveCount(1)
        await productionWindow.getByRole('button', { name: 'Add step', exact: true }).click()
        const productionNodes = productionGraph.getByTestId('production-plan-node')
        await expect(productionNodes).toHaveCount(2)
        const secondProductionNode = productionNodes.nth(1)
        await expect(secondProductionNode).toHaveAttribute('aria-label', /Step 2\./u)
        await secondProductionNode.click()
        await productionWindow.getByRole('button', { name: 'Recipe 3', exact: true }).click()
        const firstStepDependency = productionWindow.getByRole('button', { name: 'Step 1', exact: true })
        await firstStepDependency.focus()
        await firstStepDependency.press('Enter')
        await expect(productionGraph.locator('.mmoomm-browser-ui__production-graph-edge')).toHaveCount(1)
        await expect(productionGraph.locator('ul[aria-label="Production dependencies"] li')).toHaveText('Step 1 → Step 2')

        const firstProductionNode = productionNodes.first()
        await firstProductionNode.click()
        await productionWindow.getByRole('button', { name: 'Recipe 3', exact: true }).click()
        await productionWindow.getByRole('button', { name: 'Step 2', exact: true }).click()
        await expect(productionWindow.getByRole('alert')).toContainText('That dependency would create a cycle')
        await expect(productionGraph.locator('.mmoomm-browser-ui__production-graph-edge')).toHaveCount(1)
        await secondProductionNode.click()
        await expect(productionWindow.getByRole('alert')).toHaveCount(0)
        await expectNoPageHorizontalOverflow(page, `${primaryJourneyLabel}: production graph editor`)

        const maximizeProductionWindow = productionWindow.locator('[data-mmoomm-window-action="maximize"]')
        await maximizeProductionWindow.click()
        await expect(productionWindow).toHaveClass(/mmoomm-browser-ui__window--maximized/u)
        const hostToolbar = page.getByRole('toolbar', { name: 'Application toolbar', exact: true })
        const [hostToolbarVisible, maximizedWindowBounds] = await Promise.all([hostToolbar.isVisible(), productionWindow.boundingBox()])
        const browserViewportSize = page.viewportSize()
        if (!browserViewportSize || !maximizedWindowBounds) {
            throw new Error('The maximized production window and browser viewport must have visible bounds')
        }
        expect(hostToolbarVisible).toBe(false)
        expect(maximizedWindowBounds.x).toBeGreaterThanOrEqual(0)
        expect(maximizedWindowBounds.y).toBeGreaterThanOrEqual(0)
        expect(maximizedWindowBounds.x + maximizedWindowBounds.width).toBeLessThanOrEqual(browserViewportSize.width + 1)
        expect(maximizedWindowBounds.y + maximizedWindowBounds.height).toBeLessThanOrEqual(browserViewportSize.height + 1)
        await expect(productionGraph).toBeVisible()
        await expect(productionNodes.first()).toBeInViewport()
        await expect(secondProductionNode).toBeInViewport()
        const productionGraphEdge = productionGraph.locator('.mmoomm-browser-ui__production-graph-edge')
        await expect(productionGraphEdge).toBeInViewport()
        await expect
            .poll(() =>
                productionGraph.evaluate(
                    (viewport) => viewport.clientWidth > 0 && viewport.clientHeight > 0 && viewport.scrollWidth <= viewport.clientWidth
                )
            )
            .toBe(true)
        const productionGraphBounds = await productionGraph.boundingBox()
        const productionNodeBounds = await Promise.all([productionNodes.first().boundingBox(), secondProductionNode.boundingBox()])
        const visibleNodeBounds = productionNodeBounds.filter((bounds): bounds is NonNullable<typeof bounds> => bounds !== null)
        if (!productionGraphBounds || visibleNodeBounds.length !== 2) {
            throw new Error('The maximized production graph and its nodes must have visible browser bounds')
        }
        for (const nodeBounds of visibleNodeBounds) {
            expect(nodeBounds.x).toBeGreaterThanOrEqual(productionGraphBounds.x)
            expect(nodeBounds.y).toBeGreaterThanOrEqual(productionGraphBounds.y)
            expect(nodeBounds.x + nodeBounds.width).toBeLessThanOrEqual(productionGraphBounds.x + productionGraphBounds.width + 1)
            expect(nodeBounds.y + nodeBounds.height).toBeLessThanOrEqual(productionGraphBounds.y + productionGraphBounds.height + 1)
        }
        await expectNoPageHorizontalOverflow(page, `${primaryJourneyLabel}: maximized production graph`)
        const productionGraphScreenshot = await page.screenshot({ fullPage: false })
        await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.productionGraph, productionGraphScreenshot)
        await testInfo.attach('mmoomm-imported-production-graph-en.png', {
            body: productionGraphScreenshot,
            contentType: 'image/png'
        })
        await maximizeProductionWindow.click()
        await expect(productionWindow).not.toHaveClass(/mmoomm-browser-ui__window--maximized/u)

        const productionReserveRequestPromise = page.waitForRequest(
            (request) =>
                request.method() === 'POST' &&
                new URL(request.url()).pathname === `/api/v1/applications/${importedMmoommId}/runtime/mmoomm/commands` &&
                request.postData()?.includes('"commandName":"mmoomm.production.reserve"') === true,
            { timeout: 60_000 }
        )
        await productionWindow.getByRole('button', { name: 'Save plan and reserve job', exact: true }).click()
        const productionReserveRequest = await productionReserveRequestPromise
        const productionReserveRequestBody = requireRecord(productionReserveRequest.postDataJSON(), 'Production reserve request')
        const productionReservePayload = requireRecord(productionReserveRequestBody.payload, 'Production reserve payload')
        const productionRunJobId = requireUuidV7(productionReservePayload.jobId, 'Production run jobId')
        const savedProductionPlan = requireRecord(productionReservePayload.plan, 'Saved production graph plan')
        const savedProductionSteps = requireRecordArray(savedProductionPlan.steps, 'Saved production graph steps')
        expect(savedProductionSteps).toEqual([
            { stepId: 'step-1', recipeId: 'smelt-ore', batches: 1, dependsOnStepIds: [] },
            { stepId: 'step-2', recipeId: 'smelt-ore', batches: 1, dependsOnStepIds: ['step-1'] }
        ])
        const productionJobRow = productionWindow.locator('dl').filter({ hasText: 'Production job' })
        const productionJobStatus = productionWindow
            .locator('dt')
            .filter({ hasText: 'Production job' })
            .locator('xpath=following-sibling::dd[1]')
        await expect(productionJobRow.getByText('Reserved', { exact: true })).toBeVisible({ timeout: 60_000 })
        await expect(productionWindow.getByText('Saved with this production job.', { exact: true })).toBeVisible()

        const productionStartRequestPromise = page.waitForRequest(
            (request) =>
                request.method() === 'POST' &&
                new URL(request.url()).pathname === `/api/v1/applications/${importedMmoommId}/runtime/mmoomm/commands` &&
                request.postData()?.includes('"commandName":"mmoomm.production.start"') === true,
            { timeout: 60_000 }
        )
        await productionWindow.getByRole('button', { name: 'Start job', exact: true }).click()
        const productionStartRequest = await productionStartRequestPromise
        const productionStartRequestBody = requireRecord(productionStartRequest.postDataJSON(), 'Production start request')
        expect(requireRecord(productionStartRequestBody.payload, 'Production start payload').jobId).toBe(productionRunJobId)
        await expect(productionJobStatus).toHaveText('In progress', { timeout: 60_000 })

        if ((await productionToggle.getAttribute('aria-pressed')) === 'true') await productionToggle.click()
        const controlReleaseResponsePromise = page.waitForResponse((response) => {
            const request = response.request()
            return (
                request.method() === 'POST' &&
                new URL(request.url()).pathname === `/api/v1/applications/${importedMmoommId}/runtime/mmoomm/commands` &&
                request.postData()?.includes('"commandName":"mmoomm.control.revoke"') === true
            )
        })
        await gameUi.getByRole('button', { name: 'Release ship control', exact: true }).click()
        const controlReleaseResponse = await controlReleaseResponsePromise
        expect(controlReleaseResponse.status()).toBe(200)
        await expect(gameUi.getByRole('button', { name: 'Take ship control', exact: true })).toBeEnabled()

        await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 })
        await expect(runtime).toBeVisible({ timeout: 180_000 })
        await expect(canvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: 180_000 })
        await expect(gameUi.getByText(/^(?:Realtime connected|Realtime restored)$/u)).toBeVisible({ timeout: 180_000 })
        await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: after runtime reload`)
        if ((await productionToggle.getAttribute('aria-pressed')) !== 'true') await productionToggle.click()
        await expect(productionGraph.getByTestId('production-plan-node')).toHaveCount(2, { timeout: 60_000 })
        await expect(productionGraph.locator('.mmoomm-browser-ui__production-graph-edge')).toHaveCount(1)
        await expect(productionWindow.getByText('Saved with this production job.', { exact: true })).toBeVisible()
        const productionRunStartedAt = Date.now()

        const logisticsSnapshotBeforeFactory = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.snapshot'
        )
        expect(logisticsSnapshotBeforeFactory.kind).toBe('snapshot')
        const logisticsSource = requireRecord(logisticsSnapshotBeforeFactory.source, 'Logistics source warehouse')
        const logisticsSourceName = requireRecord(logisticsSource.name, 'Logistics source world name')
        const logisticsInventoryBeforeFactory = requireRecordArray(
            logisticsSnapshotBeforeFactory.inventory,
            'Logistics inventory before remote factory production'
        )
        const initialLogisticsAlloyQuantity = requireNumber(
            logisticsInventoryBeforeFactory.find((line) => line.itemId === 'ALLOY')?.quantity ?? 0,
            'Initial logistics warehouse ALLOY quantity'
        )
        const remoteFactorySnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.remote-factory.snapshot'
        )
        expect(remoteFactorySnapshot.kind).toBe('snapshot')
        const remoteFactorySites = requireRecordArray(remoteFactorySnapshot.sites, 'Remote factory sites')
        const remoteFactorySite = remoteFactorySites.find((site) => {
            if (site.available !== true || !isRecord(site.worldName)) return false
            return site.worldName.en === logisticsSourceName.en && site.worldName.ru === logisticsSourceName.ru
        })
        if (!remoteFactorySite) throw new Error(`${primaryJourneyLabel}: no remote-factory site is available in the logistics source world`)
        const remoteFactorySiteId = requireUuidV7(remoteFactorySite.siteId, 'Remote factory siteId')
        const remoteFactoryInitialize = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.remote-factory.initialize',
            { siteId: remoteFactorySiteId }
        )
        const remoteFactory = requireRecord(remoteFactoryInitialize.factory, 'Remote factory initialization result')
        const remoteFactoryId = requireUuidV7(remoteFactory.factoryId, 'Remote factory factoryId')
        expect(remoteFactory.siteId).toBe(remoteFactorySiteId)
        const initialShipInventory = requireRecordArray(remoteFactorySnapshot.shipInventory, 'Initial remote-factory ship inventory')
        const initialShipAlloy = requireNumber(
            initialShipInventory.find((line) => line.itemCode === 'ALLOY')?.quantity ?? 0,
            'Initial ship ALLOY quantity'
        )
        let remoteFactoryRevision = requireNumber(remoteFactory.revision, 'Remote factory initial revision')
        const factoryEnqueue = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.remote-factory.operate',
            {
                factoryId: remoteFactoryId,
                expectedRevision: remoteFactoryRevision,
                type: 'enqueue',
                cycles: 1
            }
        )
        const queuedFactory = requireRecord(factoryEnqueue.factory, 'Queued remote factory')
        remoteFactoryRevision = requireNumber(queuedFactory.revision, 'Queued remote factory revision')
        const factoryStart = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.remote-factory.operate', {
            factoryId: remoteFactoryId,
            expectedRevision: remoteFactoryRevision,
            type: 'start'
        })
        const startedFactory = requireRecord(factoryStart.factory, 'Started remote factory')
        remoteFactoryRevision = requireNumber(startedFactory.revision, 'Started remote factory revision')
        let remoteFactoryCollectRevision = remoteFactoryRevision
        await expect
            .poll(
                async () => {
                    const snapshot = await executeRequiredRuntimeCommand(
                        api,
                        importedMmoommId,
                        runtimeWidgetId,
                        'mmoomm.remote-factory.snapshot'
                    )
                    const factories = requireRecordArray(snapshot.factories, 'Remote factory states')
                    const current = factories.find((factory) => factory.factoryId === remoteFactoryId)
                    if (current) {
                        remoteFactoryCollectRevision = requireNumber(current.revision, 'Remote factory production revision')
                    }
                    return current ? requireNumber(current.outputBufferUnits, 'Remote factory output buffer') : 0
                },
                { timeout: 30_000, intervals: [250, 500, 1_000], message: `${primaryJourneyLabel}: the factory must produce one ALLOY` }
            )
            .toBeGreaterThanOrEqual(1)
        const collectOperationId = generateUuidV7()
        const factoryCollectPayload = {
            factoryId: remoteFactoryId,
            expectedRevision: remoteFactoryCollectRevision,
            type: 'collect',
            units: 1
        }
        const factoryCollect = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.remote-factory.operate',
            factoryCollectPayload,
            collectOperationId
        )
        const factoryCollectReplay = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.remote-factory.operate',
            factoryCollectPayload,
            collectOperationId
        )
        expect(factoryCollectReplay, `${primaryJourneyLabel}: repeated factory collection returns its original result`).toEqual(
            factoryCollect
        )
        expect(
            requireNumber(
                requireRecord(factoryCollect.factory, 'Collected remote factory').outputBufferUnits,
                'Output buffer after collection'
            )
        ).toBe(0)
        const remoteFactoryAfterCollect = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.remote-factory.snapshot'
        )
        const shipInventoryAfterCollect = requireRecordArray(
            remoteFactoryAfterCollect.shipInventory,
            'Ship inventory after factory collection'
        )
        expect(
            requireNumber(
                shipInventoryAfterCollect.find((line) => line.itemCode === 'ALLOY')?.quantity ?? 0,
                'Ship ALLOY quantity after collection'
            )
        ).toBe(initialShipAlloy)

        const logisticsSnapshot = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.logistics.snapshot')
        expect(logisticsSnapshot.kind).toBe('snapshot')
        const logisticsDestinations = requireRecordArray(logisticsSnapshot.destinations, 'Logistics destinations')
        const logisticsInventory = requireRecordArray(logisticsSnapshot.inventory, 'Logistics inventory')
        const logisticsCarrier = requireRecord(logisticsSnapshot.carrier, 'Logistics carrier')
        const logisticsCapacity = requireNumber(logisticsCarrier.capacityUnits, 'Logistics carrier capacity')
        const alloyLine = logisticsInventory.find((line) => line.itemId === 'ALLOY')
        expect(requireNumber(alloyLine?.quantity ?? 0, 'Factory ALLOY in logistics source warehouse')).toBe(
            initialLogisticsAlloyQuantity + 1
        )
        const logisticsDestination = logisticsDestinations[0]
        const logisticsOperationId = generateUuidV7()
        if (!logisticsDestination) throw new Error(`${primaryJourneyLabel}: no logistics destination is available`)
        const logisticsDestinationCode = requireString(logisticsDestination.code, 'Logistics destination code')
        if (requireNumber(alloyLine?.capacityUnitsPerUnit ?? Number.POSITIVE_INFINITY, 'ALLOY capacity') > logisticsCapacity) {
            throw new Error(`${primaryJourneyLabel}: factory ALLOY output exceeds the logistics carrier capacity`)
        }
        const logisticsReserve = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.update',
            {
                expectedRevision: requireNumber(logisticsSnapshot.revision, 'Logistics revision'),
                change: {
                    type: 'reserve',
                    destinationLocationId: requireUuidV7(logisticsDestination.locationId, 'Logistics destinationLocationId'),
                    cargo: [{ itemId: 'ALLOY', unitId: requireString(alloyLine?.unitId, 'ALLOY unit'), quantity: 1 }]
                }
            },
            logisticsOperationId
        )
        expect(logisticsReserve.kind).toBe('updated')
        expect(logisticsReserve.status).toBe('reserved')
        expect(logisticsReserve.shipmentId).toBe(logisticsOperationId)
        const logisticsShipmentId = requireUuidV7(logisticsReserve.shipmentId, 'Logistics shipmentId')
        const logisticsDispatchOperationId = generateUuidV7()
        const logisticsDispatchPayload = {
            expectedRevision: requireNumber(logisticsReserve.revision, 'Logistics reserve revision'),
            change: { type: 'dispatch', shipmentId: logisticsShipmentId }
        }
        const logisticsDispatchStartedAtMs = Date.now()
        const logisticsDispatch = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.update',
            logisticsDispatchPayload,
            logisticsDispatchOperationId
        )
        const logisticsDispatchCompletedAtMs = Date.now()
        expect(logisticsDispatch.status).toBe('in_transit')
        const transitDurationText = process.env.MMOOMM_LOGISTICS_TRANSIT_DURATION_MS
        const transitDurationMs = transitDurationText === undefined ? 60_000 : Number(transitDurationText)
        if (!Number.isSafeInteger(transitDurationMs) || transitDurationMs < 1_000) {
            throw new Error('MMOOMM_LOGISTICS_TRANSIT_DURATION_MS must be at least 1000 for the primary logistics journey')
        }
        const currentUserBeforeTransitRestart = requireRecord(await getCurrentUser(api), 'Authenticated E2E user before transit restart')
        const userBeforeTransitRestart = isRecord(currentUserBeforeTransitRestart.user)
            ? currentUserBeforeTransitRestart.user
            : currentUserBeforeTransitRestart
        const logisticsOwnerId = requireString(userBeforeTransitRestart.id, 'Authenticated E2E logistics owner id').toLowerCase()
        const persistedShipmentAfterDispatch = await readPersistedLogisticsShipment(
            api,
            importedMmoommId,
            logisticsOwnerId,
            logisticsShipmentId
        )
        expect(persistedShipmentAfterDispatch.shipment).not.toHaveProperty('deliveryAvailableAtMs')
        expect(persistedShipmentAfterDispatch.dispatchDeadlineAtMs).toBeGreaterThanOrEqual(logisticsDispatchStartedAtMs + transitDurationMs)
        expect(persistedShipmentAfterDispatch.dispatchDeadlineAtMs).toBeLessThanOrEqual(logisticsDispatchCompletedAtMs + transitDurationMs)
        const logisticsDeliverPayload = {
            expectedRevision: requireNumber(logisticsDispatch.revision, 'Logistics dispatch revision'),
            change: { type: 'deliver', shipmentId: logisticsShipmentId }
        }
        const earlyLogisticsDelivery = await executeMmoommRuntimeCommand(api, {
            applicationId: importedMmoommId,
            widgetId: runtimeWidgetId,
            commandName: 'mmoomm.logistics.update',
            payload: logisticsDeliverPayload,
            operationId: generateUuidV7()
        })
        expect(earlyLogisticsDelivery.status).toBe(409)
        expect(earlyLogisticsDelivery.payload).toMatchObject({ code: 'RUNTIME_LOGISTICS_TRANSIT_NOT_COMPLETE' })
        const logisticsAfterEarlyDeliveryAttempt = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.snapshot'
        )
        expect(logisticsAfterEarlyDeliveryAttempt.revision).toBe(logisticsDispatch.revision)
        expect(
            requireRecordArray(logisticsAfterEarlyDeliveryAttempt.shipments, 'Logistics shipments after early delivery rejection')
        ).toEqual(expect.arrayContaining([expect.objectContaining({ shipmentId: logisticsShipmentId, status: 'in_transit' })]))
        const logisticsControlReleaseResponsePromise = page.waitForResponse((response) => {
            const request = response.request()
            return (
                request.method() === 'POST' &&
                new URL(request.url()).pathname === `/api/v1/applications/${importedMmoommId}/runtime/mmoomm/commands` &&
                request.postData()?.includes('"commandName":"mmoomm.control.revoke"') === true
            )
        })
        await gameUi.getByRole('button', { name: 'Release ship control', exact: true }).click()
        const logisticsControlReleaseResponse = await logisticsControlReleaseResponsePromise
        expect(logisticsControlReleaseResponse.status()).toBe(200)
        await expect(gameUi.getByRole('button', { name: 'Take ship control', exact: true })).toBeEnabled()
        const mmoommRuntimeUrlBeforeRestart = page.url()
        await restartManagedBackendForE2E()
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 })
        await expect(page, `${primaryJourneyLabel}: backend restart requires a fresh development session`).toHaveURL(/\/auth(?:[/?#]|$)/u)
        // The development Express session store and generated session secret are process-local.
        await loginThroughUi(page, primaryCredentials)
        await page.goto(mmoommRuntimeUrlBeforeRestart, { waitUntil: 'domcontentloaded', timeout: 120_000 })
        await disposeApiContext(api)
        api = await createLoggedInApiContext(primaryCredentials)
        await expect(runtime, `${primaryJourneyLabel}: imported runtime after in-transit backend restart`).toBeVisible({ timeout: 180_000 })
        await expect(canvas, `${primaryJourneyLabel}: assigned ship after in-transit backend restart`).toHaveAttribute(
            'data-local-ship-id-assigned',
            'true',
            { timeout: 180_000 }
        )
        await expect(gameUi.getByText(/^(?:Realtime connected|Realtime restored)$/u)).toBeVisible({ timeout: 180_000 })
        await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: after in-transit backend restart`)
        const logisticsAfterBackendRestart = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.snapshot'
        )
        const logisticsShipmentAfterBackendRestart = requireRecordArray(
            logisticsAfterBackendRestart.shipments,
            'Logistics shipments after in-transit backend restart'
        ).find((shipment) => shipment.shipmentId === logisticsShipmentId)
        expect(logisticsShipmentAfterBackendRestart).toMatchObject({ shipmentId: logisticsShipmentId, status: 'in_transit' })
        const persistedShipmentAfterRestart = await readPersistedLogisticsShipment(
            api,
            importedMmoommId,
            logisticsOwnerId,
            logisticsShipmentId
        )
        expect(persistedShipmentAfterRestart.shipment).not.toHaveProperty('deliveryAvailableAtMs')
        expect(persistedShipmentAfterRestart.dispatchDeadlineAtMs).toBe(persistedShipmentAfterDispatch.dispatchDeadlineAtMs)
        let logisticsDeliveryOperationId = generateUuidV7()
        const earlyLogisticsDeliveryAfterRestart = await executeMmoommRuntimeCommand(api, {
            applicationId: importedMmoommId,
            widgetId: runtimeWidgetId,
            commandName: 'mmoomm.logistics.update',
            payload: logisticsDeliverPayload,
            operationId: logisticsDeliveryOperationId
        })
        let logisticsDeliver: Record<string, unknown> | null = null
        if (earlyLogisticsDeliveryAfterRestart.status === 409) {
            expect(earlyLogisticsDeliveryAfterRestart.payload).toMatchObject({ code: 'RUNTIME_LOGISTICS_TRANSIT_NOT_COMPLETE' })
            logisticsDeliveryOperationId = generateUuidV7()
        } else {
            logisticsDeliver = requireCommandResult(
                earlyLogisticsDeliveryAfterRestart,
                'Logistics delivery after in-transit backend restart'
            )
            expect(Date.now()).toBeGreaterThanOrEqual(persistedShipmentAfterRestart.dispatchDeadlineAtMs)
            expect(logisticsDeliver.status).toBe('delivered')
        }
        const remainingTransitMs = Math.max(0, persistedShipmentAfterRestart.dispatchDeadlineAtMs + 100 - Date.now())
        if (remainingTransitMs > 0) await page.waitForTimeout(remainingTransitMs)
        if (!logisticsDeliver) {
            logisticsDeliver = await executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.logistics.update',
                logisticsDeliverPayload,
                logisticsDeliveryOperationId
            )
        }
        expect(logisticsDeliver.status).toBe('delivered')
        await expect(
            executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.logistics.update',
                logisticsDeliverPayload,
                logisticsDeliveryOperationId
            )
        ).resolves.toEqual(logisticsDeliver)
        const logisticsReloadLeaseReleaseResponsePromise = page.waitForResponse((response) => {
            const request = response.request()
            return (
                request.method() === 'POST' &&
                new URL(request.url()).pathname === `/api/v1/applications/${importedMmoommId}/runtime/mmoomm/commands` &&
                request.postData()?.includes('"commandName":"mmoomm.control.revoke"') === true
            )
        })
        await releaseMmoommShipControlLease(page, gameUi, `${primaryJourneyLabel}: before logistics page reload`)
        const logisticsReloadLeaseReleaseResponse = await logisticsReloadLeaseReleaseResponsePromise
        expect(logisticsReloadLeaseReleaseResponse.status()).toBe(200)
        expect(await logisticsReloadLeaseReleaseResponse.json()).toMatchObject({
            contractVersion: 1,
            status: 'completed',
            result: { controllerId: null, leaseExpiresAtMs: null }
        })
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 })
        await expect(runtime, `${primaryJourneyLabel}: imported runtime after logistics page reload`).toBeVisible({ timeout: 180_000 })
        await expect(canvas, `${primaryJourneyLabel}: assigned ship after logistics page reload`).toHaveAttribute(
            'data-local-ship-id-assigned',
            'true',
            { timeout: 180_000 }
        )
        await expect(gameUi.getByText(/^(?:Realtime connected|Realtime restored)$/u)).toBeVisible({ timeout: 180_000 })
        await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: after logistics page reload`)
        const logisticsAfterRuntimeReload = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.snapshot'
        )
        const durableLogisticsShipment = requireRecordArray(
            logisticsAfterRuntimeReload.shipments,
            'Logistics shipments after runtime reload'
        ).find((shipment) => shipment.shipmentId === logisticsShipmentId)
        expect(durableLogisticsShipment).toMatchObject({ shipmentId: logisticsShipmentId, status: 'delivered' })
        expect(durableLogisticsShipment?.destinationName).toEqual(logisticsDestination.name)
        expect(durableLogisticsShipment?.cargo).toEqual(expect.arrayContaining([expect.objectContaining({ itemId: 'ALLOY', quantity: 1 })]))
        const currentUser = requireRecord(await getCurrentUser(api), 'Authenticated E2E user')
        const authenticatedUser = isRecord(currentUser.user) ? currentUser.user : currentUser
        const actorId = requireString(authenticatedUser.id, 'Authenticated E2E user id').toLowerCase()
        expect(actorId).toBe(logisticsOwnerId)
        const logisticsCancellationOperationIds: string[] = []
        const cancelLogisticsShipmentThroughPanel = async (): Promise<Record<string, unknown>> => {
            const logisticsToggle = gameUi.locator('[data-mmoomm-window-toggle="logistics"]')
            if ((await logisticsToggle.getAttribute('aria-pressed')) !== 'true') await logisticsToggle.click()
            const logisticsWindow = gameUi.locator('[data-mmoomm-window="logistics"]')
            await expect(logisticsWindow, `${primaryJourneyLabel}: logistics window`).toBeVisible()
            await logisticsWindow.locator('[data-logistics-action="refresh"]').click()
            const cancelButton = logisticsWindow.getByRole('button', { name: 'Cancel shipment', exact: true })
            await expect(cancelButton, `${primaryJourneyLabel}: one active shipment can be cancelled`).toHaveCount(1)
            const cancellationResponsePromise = page.waitForResponse((response) => {
                const request = response.request()
                if (
                    request.method() !== 'POST' ||
                    new URL(request.url()).pathname !== `/api/v1/applications/${importedMmoommId}/runtime/mmoomm/commands`
                ) {
                    return false
                }
                try {
                    const body = request.postDataJSON()
                    return (
                        isRecord(body) &&
                        body.commandName === 'mmoomm.logistics.update' &&
                        isRecord(body.payload) &&
                        isRecord(body.payload.change) &&
                        body.payload.change.type === 'cancel'
                    )
                } catch {
                    return false
                }
            })
            await cancelButton.click()
            const cancellationResponse = await cancellationResponsePromise
            expect(cancellationResponse.status()).toBe(200)
            const requestBody = requireRecord(cancellationResponse.request().postDataJSON(), 'Logistics cancellation request')
            expect(requestBody.commandName).toBe('mmoomm.logistics.update')
            const operationId = requireUuidV7(requestBody.operationId, 'Logistics cancellation operation id')
            const payload = requireRecord(requestBody.payload, 'Logistics cancellation payload')
            const responsePayload = requireRecord(await cancellationResponse.json(), 'Logistics cancellation response')
            const cancellationResult = requireCommandResult(
                { operationId, status: cancellationResponse.status(), payload: responsePayload },
                'PCUI logistics cancellation'
            )
            const cancellationReplay = await executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.logistics.update',
                payload,
                operationId
            )
            expect(cancellationReplay).toEqual(cancellationResult)
            await expect(logisticsWindow.getByText('Status: Cancelled', { exact: true }).first()).toBeVisible()
            logisticsCancellationOperationIds.push(operationId)
            return cancellationResult
        }
        const logisticsBeforeCancellation = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.snapshot'
        )
        const availableCancellationCargo = requireRecordArray(
            logisticsBeforeCancellation.inventory,
            'Logistics inventory before cancellation'
        ).find((line) => line.itemId === 'ORE' && requireNumber(line.quantity, 'Available ORE quantity') >= 1)
        if (!availableCancellationCargo) throw new Error(`${primaryJourneyLabel}: a unit of ORE is required for cancellation proof`)
        const cancellationCargo = [
            {
                itemId: 'ORE',
                unitId: requireString(availableCancellationCargo.unitId, 'ORE unit for cancellation proof'),
                quantity: 1
            }
        ]
        const reservedCancellationShipmentId = generateUuidV7()
        const reservedCancellation = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.update',
            {
                expectedRevision: requireNumber(logisticsBeforeCancellation.revision, 'Logistics cancellation reserve revision'),
                change: {
                    type: 'reserve',
                    destinationLocationId: requireUuidV7(logisticsDestination.locationId, 'Logistics cancellation destination'),
                    cargo: cancellationCargo
                }
            },
            reservedCancellationShipmentId
        )
        expect(reservedCancellation).toMatchObject({ status: 'reserved', shipmentId: reservedCancellationShipmentId })
        await cancelLogisticsShipmentThroughPanel()
        const logisticsAfterReservedCancellation = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.snapshot'
        )
        expect(
            requireRecordArray(logisticsAfterReservedCancellation.shipments, 'Logistics shipments after reserved cancellation').find(
                (shipment) => shipment.shipmentId === reservedCancellationShipmentId
            )
        ).toMatchObject({ status: 'cancelled' })
        const transitCancellationShipmentId = generateUuidV7()
        const transitCancellationReserve = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.update',
            {
                expectedRevision: requireNumber(
                    logisticsAfterReservedCancellation.revision,
                    'Logistics in-transit cancellation reserve revision'
                ),
                change: {
                    type: 'reserve',
                    destinationLocationId: requireUuidV7(logisticsDestination.locationId, 'Logistics in-transit cancellation destination'),
                    cargo: cancellationCargo
                }
            },
            transitCancellationShipmentId
        )
        const transitCancellationDispatch = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.update',
            {
                expectedRevision: requireNumber(transitCancellationReserve.revision, 'Logistics in-transit cancellation reserve revision'),
                change: { type: 'dispatch', shipmentId: transitCancellationShipmentId }
            },
            generateUuidV7()
        )
        expect(transitCancellationDispatch.status).toBe('in_transit')
        const inTransitCancellation = await cancelLogisticsShipmentThroughPanel()
        expect(inTransitCancellation).toMatchObject({ status: 'cancelled', shipmentId: transitCancellationShipmentId })
        const logisticsAfterTransitCancellation = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.logistics.snapshot'
        )
        expect(
            requireRecordArray(logisticsAfterTransitCancellation.shipments, 'Logistics shipments after in-transit cancellation').find(
                (shipment) => shipment.shipmentId === transitCancellationShipmentId
            )
        ).toMatchObject({ status: 'cancelled' })
        const [factoryOutputFacts, shipmentTransferFacts] = await Promise.all([
            readInventoryLedgerFactsBySourceRows(api, importedMmoommId, [collectOperationId]),
            readInventoryLedgerFactsBySourceRows(api, importedMmoommId, [logisticsShipmentId])
        ])
        expect(factoryOutputFacts).toEqual([
            expect.objectContaining({
                ownerKey: `warehouse:${actorId}`,
                stationCode: expect.stringMatching(/^WH:/u),
                itemCode: 'ALLOY',
                quantity: 1,
                sourceRowId: collectOperationId,
                sourceLineId: `remote-factory:${remoteFactoryId}:ALLOY`
            })
        ])
        expect(shipmentTransferFacts).toHaveLength(2)
        expect(shipmentTransferFacts).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    ownerKey: `warehouse:${actorId}`,
                    itemCode: 'ALLOY',
                    quantity: -1,
                    sourceRowId: logisticsShipmentId,
                    sourceLineId: 'warehouse-transfer:source:ALLOY'
                }),
                expect.objectContaining({
                    ownerKey: `warehouse:${actorId}`,
                    stationCode: `WH:${logisticsDestinationCode}`,
                    itemCode: 'ALLOY',
                    quantity: 1,
                    sourceRowId: logisticsShipmentId,
                    sourceLineId: 'warehouse-transfer:destination:ALLOY'
                })
            ])
        )
        const factoryOutputFact = factoryOutputFacts[0]
        const shipmentSourceDebit = shipmentTransferFacts.find((fact) => fact.sourceLineId === 'warehouse-transfer:source:ALLOY')
        const shipmentDestinationCredit = shipmentTransferFacts.find((fact) => fact.sourceLineId === 'warehouse-transfer:destination:ALLOY')
        expect(shipmentSourceDebit?.stationCode).toBe(factoryOutputFact?.stationCode)
        expect(shipmentDestinationCredit?.stationCode).toBe(`WH:${logisticsDestinationCode}`)
        expect(shipmentSourceDebit?.stationCode).not.toBe(shipmentDestinationCredit?.stationCode)
        const logisticsDurability = await withE2eDatabaseClient(async (client) => {
            const result = await client.query<{
                receiptCount: number
                outboxCount: number
                factoryCollectReceiptCount: number
                factoryCollectOutboxCount: number
                cancellationReceiptCount: number
                cancellationOutboxCount: number
            }>(
                `SELECT
                    (SELECT COUNT(*)::int FROM applications.obj_runtime_command_receipts WHERE operation_id = $1 AND application_id = $2 AND status = 'completed') AS "receiptCount",
                    (SELECT COUNT(*)::int FROM applications.obj_runtime_command_outbox WHERE operation_id = $1 AND application_id = $2) AS "outboxCount",
                    (SELECT COUNT(*)::int FROM applications.obj_runtime_command_receipts WHERE operation_id = $3 AND application_id = $2 AND status = 'completed') AS "factoryCollectReceiptCount",
                    (SELECT COUNT(*)::int FROM applications.obj_runtime_command_outbox WHERE operation_id = $3 AND application_id = $2) AS "factoryCollectOutboxCount",
                    (SELECT COUNT(*)::int FROM applications.obj_runtime_command_receipts WHERE operation_id = ANY($4::uuid[]) AND application_id = $2 AND status = 'completed') AS "cancellationReceiptCount",
                    (SELECT COUNT(*)::int FROM applications.obj_runtime_command_outbox WHERE operation_id = ANY($4::uuid[]) AND application_id = $2) AS "cancellationOutboxCount"`,
                [logisticsDeliveryOperationId, importedMmoommId, collectOperationId, logisticsCancellationOperationIds]
            )
            return result.rows[0]
        })
        expect(logisticsDurability).toMatchObject({
            receiptCount: 1,
            outboxCount: 1,
            factoryCollectReceiptCount: 1,
            factoryCollectOutboxCount: 0,
            cancellationReceiptCount: 2,
            cancellationOutboxCount: 2
        })
        const logisticsProof = {
            shipmentId: logisticsShipmentId,
            transitDurationMs,
            earlyDeliveryRejected: earlyLogisticsDelivery.payload?.code === 'RUNTIME_LOGISTICS_TRANSIT_NOT_COMPLETE',
            statusAfterRuntimeReload: durableLogisticsShipment?.status,
            destination: logisticsDestinationCode,
            factoryOutputLedgerRows: factoryOutputFacts.length,
            shipmentLedgerRows: shipmentTransferFacts.length,
            factoryCollectReplayMatched: true,
            sourceDebit: shipmentSourceDebit?.quantity,
            destinationCredit: shipmentDestinationCredit?.quantity,
            factoryOutputStationCode: factoryOutputFact?.stationCode,
            shipmentSourceStationCode: shipmentSourceDebit?.stationCode,
            shipmentDestinationStationCode: shipmentDestinationCredit?.stationCode,
            receiptCount: logisticsDurability?.receiptCount,
            outboxEventCount: logisticsDurability?.outboxCount,
            factoryCollectReceiptCount: logisticsDurability?.factoryCollectReceiptCount,
            factoryCollectOutboxCount: logisticsDurability?.factoryCollectOutboxCount,
            cancellationReceiptCount: logisticsDurability?.cancellationReceiptCount,
            cancellationOutboxCount: logisticsDurability?.cancellationOutboxCount,
            reservedCancellationReplayMatched: true,
            inTransitCancellationReplayMatched: true,
            deliveryDeadlineSurvivedBackendRestart: true,
            earlyDeliveryRejectedAfterRestart: earlyLogisticsDeliveryAfterRestart.payload?.code === 'RUNTIME_LOGISTICS_TRANSIT_NOT_COMPLETE'
        }

        const productionDurationRemainderMs = Math.max(0, 60_000 - (Date.now() - productionRunStartedAt))
        if (productionDurationRemainderMs > 0) await page.waitForTimeout(productionDurationRemainderMs + 100)
        await expect(productionWindow.getByRole('button', { name: 'Complete job', exact: true })).toBeVisible({ timeout: 60_000 })
        const productionCompleteRequestPromise = page.waitForRequest(
            (request) =>
                request.method() === 'POST' &&
                new URL(request.url()).pathname === `/api/v1/applications/${importedMmoommId}/runtime/mmoomm/commands` &&
                request.postData()?.includes('"commandName":"mmoomm.production.complete"') === true,
            { timeout: 60_000 }
        )
        await productionWindow.getByRole('button', { name: 'Complete job', exact: true }).click()
        const productionCompleteRequest = await productionCompleteRequestPromise
        const productionCompleteBody = requireRecord(productionCompleteRequest.postDataJSON(), 'Production complete request')
        expect(requireRecord(productionCompleteBody.payload, 'Production complete payload').jobId).toBe(productionRunJobId)
        await expect(productionJobStatus).toHaveText('Completed', { timeout: 60_000 })

        const productionRuntimeResponse = await apiGet(
            api,
            `/api/v1/applications/${importedMmoommId}/runtime?objectCollectionCodename=ProductionState&limit=100&offset=0&locale=en`
        )
        expect(productionRuntimeResponse.ok, 'Completed production state must be readable from the imported runtime').toBe(true)
        const productionRuntimePayload = requireRecord(await productionRuntimeResponse.json(), 'Production runtime response')
        const productionSection = requireRecord(productionRuntimePayload.section, 'Production runtime section')
        const productionTableName = requireString(productionSection.tableName, 'Production runtime table name')
        const productionStateJson = await withE2eDatabaseClient(async (client) => {
            const applicationResult = await client.query<{ schemaName: string }>(
                `SELECT schema_name AS "schemaName" FROM applications.obj_applications
                 WHERE id = $1 AND _upl_deleted = false AND _app_deleted = false`,
                [importedMmoommId]
            )
            const schemaName = requireString(applicationResult.rows[0]?.schemaName, 'Imported application schema name')
            const schemaIdent = quoteE2eIdentifier(schemaName, 'Imported application schema')
            const tableIdent = quoteE2eIdentifier(productionTableName, 'Production state table')
            const productionStateObjectId = requireUuidV7(productionSection.id, 'Production state object id')
            const componentResult = await client.query<{ columnName: string }>(
                `SELECT column_name AS "columnName" FROM ${schemaIdent}._app_components
                 WHERE object_id = $1
                   AND parent_component_id IS NULL
                   AND COALESCE(
                       codename->'locales'->(codename->>'_primary')->>'content',
                       codename->'locales'->'en'->>'content',
                       codename #>> '{}',
                       ''
                   ) = $2
                   AND _upl_deleted = false
                   AND _app_deleted = false
                 ORDER BY id ASC
                 LIMIT 2`,
                [productionStateObjectId, 'StateJson']
            )
            if (componentResult.rows.length !== 1) throw new Error('Production StateJson component metadata is unavailable')
            const stateColumnName = componentResult.rows[0]?.columnName
            const stateColumn = quoteE2eIdentifier(stateColumnName, 'Production StateJson column')
            const stateResult = await client.query<{ stateJson: string }>(
                `SELECT ${stateColumn}::text AS "stateJson" FROM ${schemaIdent}.${tableIdent}
                 WHERE id = $1 AND _upl_deleted = false AND _app_deleted = false`,
                [productionStateId]
            )
            if (stateResult.rows.length !== 1) throw new Error('Completed production state row is missing after runtime reload')
            return stateResult.rows[0]?.stateJson
        })
        const persistedProductionState = requireRecord(
            JSON.parse(requireString(productionStateJson, 'Persisted production state JSON')),
            'Persisted production state'
        )
        const persistedProductionJobs = requireRecordArray(persistedProductionState.jobs, 'Persisted production jobs')
        const persistedProductionJob = persistedProductionJobs.find((job) => job.jobId === productionRunJobId)
        expect(persistedProductionJob).toMatchObject({
            status: 'completed',
            plan: {
                steps: [
                    { stepId: 'step-1', recipeId: 'smelt-ore', batches: 1, dependsOnStepIds: [] },
                    { stepId: 'step-2', recipeId: 'smelt-ore', batches: 1, dependsOnStepIds: ['step-1'] }
                ]
            }
        })
        const productionAssumptionsVersion = requireNumber(
            persistedProductionJob?.assumptionsVersion,
            'Persisted production assumptions version'
        )
        expect(productionAssumptionsVersion).toBeGreaterThan(0)
        const productionInventory = requireRecordArray(persistedProductionState.inventory, 'Persisted production inventory')
        expect(productionInventory).toContainEqual(expect.objectContaining({ itemId: 'ALLOY', quantity: 2 }))

        const organizationName = `Imported QA ${targetRunSuffix}`
        const organizationCreate = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.organization.create',
            { name: organizationName, description: 'Primary clean-target imported-system journey' }
        )
        const organizationId = requireUuidV7(organizationCreate.organizationId, 'Organization organizationId')
        expect(organizationCreate.role).toBe('owner')
        const organizationSnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.organization.snapshot',
            { organizationId, locale: 'en' }
        )
        expect(requireRecord(organizationSnapshot.organization, 'Organization snapshot').organizationId).toBe(organizationId)

        const missionToggle = gameUi.locator('[data-mmoomm-window-toggle="missions"]')
        await expect(missionToggle, `${primaryJourneyLabel}: mission board toggle`).toBeVisible()
        await missionToggle.click()
        const missionPanel = gameUi.locator('[data-mmoomm-missions]')
        await expect(missionPanel).toBeVisible()
        const oreContractCard = missionPanel.locator('.mmoomm-browser-ui__mission-card').filter({ hasText: 'First Ore Contract' })
        const acceptMissionButton = oreContractCard.getByRole('button', { name: 'Accept mission', exact: true })
        await expect(acceptMissionButton, `${primaryJourneyLabel}: the ore contract can be accepted`).toBeVisible({ timeout: 60_000 })
        await acceptMissionButton.click()
        const abandonMissionButton = oreContractCard.getByRole('button', { name: 'Abandon mission', exact: true })
        await expect(abandonMissionButton).toBeVisible({ timeout: 30_000 })
        await abandonMissionButton.click()
        await expect(missionPanel.getByRole('button', { name: 'Abandon mission' })).toHaveCount(0, { timeout: 30_000 })

        const pilotSkillsSnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.pilot-skills.snapshot'
        )
        const pilotSkills = requireRecordArray(pilotSkillsSnapshot.skills, 'Pilot skills')
        const trainableSkill = pilotSkills.find(
            (skill) =>
                requireNumber(skill.level, 'Pilot skill level') < requireNumber(skill.maxLevel, 'Pilot skill maxLevel') &&
                requireRecordArray(skill.prerequisites, 'Pilot skill prerequisites').every((prerequisite) => prerequisite.met === true)
        )
        if (!trainableSkill) throw new Error(`${primaryJourneyLabel}: no trainable pilot skill is available`)
        const trainableSkillCode = requireString(trainableSkill.skillCode, 'Pilot skill code')
        const pilotTrainingStart = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.pilot-skills.training.start',
            { skillCode: trainableSkillCode }
        )
        expect(pilotTrainingStart.kind).toBe('training-started')
        const pilotSkillsDuringTraining = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.pilot-skills.snapshot'
        )
        expect(requireRecord(pilotSkillsDuringTraining.training, 'Pilot active training').skillCode).toBe(trainableSkillCode)
        const pilotTrainingCancel = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.pilot-skills.training.cancel'
        )
        expect(pilotTrainingCancel.kind).toBe('training-cancelled')
        const pilotSkillsAfterCancel = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.pilot-skills.snapshot'
        )
        expect(pilotSkillsAfterCancel.training).toBeNull()

        const repairPreparationResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.operations.snapshot',
            { shipId }
        )
        const repairPreparation = requireRecord(repairPreparationResult.snapshot, 'Ship repair preparation snapshot')
        const repairPreparationCargo = requireRecordArray(repairPreparation.cargo, 'Ship repair preparation cargo')
        const repairStation = requireRecordArray(repairPreparation.nearbyStations, 'Ship repair preparation stations').find((station) =>
            requireRecordArray(station.inventory, 'Repair station inventory').some(
                (line) => line.itemCode === 'ALLOY' && requireNumber(line.quantity, 'Repair station ALLOY quantity') >= 1
            )
        )
        if (!repairStation) {
            throw new Error(
                `${primaryJourneyLabel}: no nearby repair-material station has ALLOY available; stations=${JSON.stringify(
                    requireRecordArray(repairPreparation.nearbyStations, 'Ship repair preparation stations')
                )}`
            )
        }
        const repairStationId = requireUuidV7(repairStation.stationId, 'Ship repair stationId')
        const stationAlloyBefore = requireNumber(
            requireRecordArray(repairStation.inventory, 'Repair station inventory').find((line) => line.itemCode === 'ALLOY')?.quantity,
            'Repair station ALLOY quantity before transfer'
        )
        const shipAlloyBefore = requireNumber(
            repairPreparationCargo.find((line) => line.itemCode === 'ALLOY')?.quantity ?? 0,
            'Ship ALLOY quantity before repair transfer'
        )
        const repairMaterialTransfer = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.inventory.transfer',
            {
                shipId,
                stationId: repairStationId,
                direction: 'to_ship',
                itemCode: 'ALLOY',
                quantity: 1
            }
        )
        expect(repairMaterialTransfer.kind).toBe('transfer')
        const repairPreparedSnapshot = requireRecord(repairMaterialTransfer.snapshot, 'Ship repair material transfer snapshot')
        expect(
            requireNumber(
                requireRecordArray(repairPreparedSnapshot.cargo, 'Ship cargo after repair transfer').find(
                    (line) => line.itemCode === 'ALLOY'
                )?.quantity,
                'Ship ALLOY quantity after repair transfer'
            ),
            `${primaryJourneyLabel}: repair ALLOY must be credited to canonical ship cargo`
        ).toBe(shipAlloyBefore + 1)
        const repairStationAfterTransfer = requireRecordArray(
            repairPreparedSnapshot.nearbyStations,
            'Repair stations after material transfer'
        ).find((station) => station.stationId === repairStationId)
        if (!repairStationAfterTransfer) throw new Error(`${primaryJourneyLabel}: repair station disappeared after material transfer`)
        expect(
            requireNumber(
                requireRecordArray(repairStationAfterTransfer.inventory, 'Repair station inventory after transfer').find(
                    (line) => line.itemCode === 'ALLOY'
                )?.quantity,
                'Repair station ALLOY quantity after transfer'
            ),
            `${primaryJourneyLabel}: repair ALLOY must be debited from station stock`
        ).toBe(stationAlloyBefore - 1)

        const integrityResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship-integrity.snapshot'
        )
        expect(integrityResult.kind).toBe('snapshot')
        const integrityBefore = requireRecord(integrityResult.snapshot, 'Ship integrity snapshot')
        if ((await integrityToggle.getAttribute('aria-pressed')) !== 'true') await integrityToggle.click()
        await closeMmoommWindowsExcept(gameUi, ['integrity'])
        await expect(integrityWindow, `${primaryJourneyLabel}: integrity window is the only open window`).toBeVisible()
        await expect(integrityWindow).toHaveAttribute('data-active', 'true')
        const integrityHazardButton = integrityWindow.locator('[data-mmoomm-ship-integrity-action="trigger-hazard"]')
        await expect(integrityHazardButton, `${primaryJourneyLabel}: the authorized integrity test action must be available`).toBeEnabled()
        await integrityHazardButton.click()
        // Realtime refresh can replace the transient success copy; prove the durable mutation below.
        await expect
            .poll(async () => {
                const result = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.ship-integrity.snapshot')
                return result.kind === 'snapshot' && isRecord(result.snapshot)
                    ? requireNumber(result.snapshot.integrity, 'Ship integrity after hazard')
                    : Number.POSITIVE_INFINITY
            })
            .toBeLessThan(requireNumber(integrityBefore.integrity, 'Ship integrity before hazard'))
        const hazardResult = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.ship-integrity.snapshot')
        expect(hazardResult.kind).toBe('snapshot')
        let integrityAfter = requireRecord(hazardResult.snapshot, 'Ship integrity snapshot after browser hazard action')
        expect(requireNumber(integrityAfter.integrity, 'Ship integrity after hazard')).toBeLessThan(
            requireNumber(integrityBefore.integrity, 'Ship integrity before hazard')
        )
        await expect(integrityProgress).toHaveAttribute('value', String(integrityAfter.integrity))
        const integrityAfterHazardText = new Intl.NumberFormat(runtimeLocale === 'ru' ? 'ru-RU' : 'en-US').format(
            Number(integrityAfter.integrity)
        )
        await expect(
            integrityWindow.getByText(
                `${runtimeLocale === 'ru' ? 'Целостность' : 'Integrity'}: ${integrityAfterHazardText} / ${integrityMaximumText}`,
                { exact: true }
            ),
            `${primaryJourneyLabel}: visible integrity must follow the server-side hazard mutation`
        ).toBeVisible()
        expect(integrityAfter.assetRetained).toBe(true)
        const repairState = requireRecord(integrityAfter.repair, 'Ship integrity repair state')
        expect(repairState.available, `${primaryJourneyLabel}: the docked ship must have an enabled, affordable repair`).toBe(true)
        const maximumRepair = requireNumber(repairState.maximumRestorableIntegrity, 'Maximum repair integrity')
        expect(maximumRepair, `${primaryJourneyLabel}: repair must restore at least one integrity point`).toBeGreaterThan(0)
        const repairMaterialsBefore = requireRecordArray(repairState.materials, 'Repair materials before service')
        const repairResult = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.ship-integrity.repair', {
            expectedRevision: requireNumber(integrityAfter.revision, 'Ship integrity repair revision'),
            integrityPoints: 1
        })
        expect(repairResult.kind).toBe('repaired')
        integrityAfter = requireRecord(repairResult.snapshot, 'Ship integrity repaired snapshot')
        expect(requireNumber(integrityAfter.integrity, 'Ship integrity after repair')).toBeGreaterThan(
            requireNumber(
                hazardResult.snapshot && requireRecord(hazardResult.snapshot, 'Ship hazard snapshot').integrity,
                'Ship hazard integrity'
            )
        )
        const repairStateAfter = requireRecord(integrityAfter.repair, 'Ship integrity repair state after service')
        const repairMaterialsAfter = requireRecordArray(repairStateAfter.materials, 'Repair materials after service')
        for (const materialBefore of repairMaterialsBefore) {
            const materialName = requireRecord(materialBefore.name, 'Repair material name')
            const materialAfter = repairMaterialsAfter.find((entry) => {
                const name = requireRecord(entry.name, 'Repair material name after service')
                return name.en === materialName.en && name.ru === materialName.ru
            })
            if (!materialAfter) throw new Error(`${primaryJourneyLabel}: repair material disappeared after repair`)
            const costPerIntegrity = requireNumber(materialBefore.costPerIntegrity, 'Repair material cost per integrity')
            expect(requireNumber(materialAfter.availableQuantity, 'Repair material quantity after service')).toBe(
                requireNumber(materialBefore.availableQuantity, 'Repair material quantity before service') - costPerIntegrity
            )
        }

        const placementShipResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.operations.snapshot'
        )
        expect(placementShipResult.kind).toBe('snapshot')
        let placementShip = requireRecord(placementShipResult.snapshot, 'Structure placement ship snapshot')
        const normalizeItemCode = (itemCode: string): string => itemCode.toLowerCase().replace(/_/gu, '-')
        const getCargoQuantities = (snapshot: Record<string, unknown>): Map<string, number> =>
            new Map(
                requireRecordArray(snapshot.cargo, 'Structure placement ship cargo').map((line) => [
                    normalizeItemCode(requireString(line.itemCode, 'Structure cargo itemCode')),
                    requireNumber(line.quantity, 'Structure cargo quantity')
                ])
            )
        const placementCargo = getCargoQuantities(placementShip)
        const placementItems = requireRecordArray(placementShip.items, 'Structure placement items')
        const getItemForStructureCost = (cost: Record<string, unknown>): Record<string, unknown> => {
            const costName = requireRecord(cost.itemName, 'Structure cost item name')
            const item = placementItems.find((candidate) => {
                const itemName = requireRecord(candidate.name, 'Structure catalog item name')
                return itemName.en === costName.en && itemName.ru === costName.ru
            })
            if (!item) throw new Error(`${primaryJourneyLabel}: structure material is absent from the ship item catalog`)
            return item
        }
        const placementStations = requireRecordArray(placementShip.nearbyStations, 'Structure placement stations').map((station) => ({
            station,
            inventory: requireRecordArray(station.inventory, 'Structure placement station inventory')
        }))
        const structureSnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.structure-placement.snapshot'
        )
        const structureBlueprints = requireRecordArray(structureSnapshot.blueprints, 'Structure placement blueprints')
        let placementPlan: {
            blueprint: Record<string, unknown>
            station: Record<string, unknown>
            transfers: Array<{ itemCode: string; quantity: number }>
        } | null = null
        for (const blueprint of structureBlueprints) {
            if (blueprint.availableAtCurrentPosition !== true) continue
            const costs = requireRecordArray(blueprint.costs, 'Structure placement costs')
            for (const station of placementStations) {
                const transfers: Array<{ itemCode: string; quantity: number }> = []
                let canSupplyBlueprint = true
                for (const cost of costs) {
                    const item = getItemForStructureCost(cost)
                    const normalizedCode = normalizeItemCode(requireString(item.itemCode, 'Structure item code'))
                    const deficit = Math.max(
                        0,
                        requireNumber(cost.requiredQuantity, 'Structure required quantity') - (placementCargo.get(normalizedCode) ?? 0)
                    )
                    if (deficit === 0) continue
                    const stationStock = station.inventory.find(
                        (line) => normalizeItemCode(requireString(line.itemCode, 'Structure station itemCode')) === normalizedCode
                    )
                    if (!stationStock || requireNumber(stationStock.quantity, 'Structure station stock quantity') < deficit) {
                        canSupplyBlueprint = false
                        break
                    }
                    transfers.push({
                        itemCode: requireString(item.itemCode, 'Structure transfer itemCode'),
                        quantity: deficit
                    })
                }
                if (canSupplyBlueprint) {
                    placementPlan = {
                        blueprint,
                        station: station.station,
                        transfers
                    }
                    break
                }
            }
            if (placementPlan) break
        }
        if (!placementPlan) {
            throw new Error(
                `${primaryJourneyLabel}: no structure blueprint can be supplied from the ship cargo and nearby station stock ` +
                    JSON.stringify(
                        structureBlueprints.map((blueprint) => ({
                            blueprintCode: blueprint.blueprintCode,
                            availableAtCurrentPosition: blueprint.availableAtCurrentPosition,
                            costs: blueprint.costs
                        }))
                    )
            )
        }
        const placementStationId = requireUuidV7(placementPlan.station.stationId, 'Structure placement stationId')
        for (const transfer of placementPlan.transfers) {
            const transferResult = await executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.ship.inventory.transfer',
                {
                    shipId: requireUuidV7(placementShip.shipId, 'Structure placement shipId'),
                    stationId: placementStationId,
                    direction: 'to_ship',
                    itemCode: transfer.itemCode,
                    quantity: transfer.quantity
                }
            )
            expect(transferResult.kind).toBe('transfer')
            placementShip = requireRecord(transferResult.snapshot, 'Structure placement cargo transfer snapshot')
        }
        const placementCargoBefore = getCargoQuantities(placementShip)
        const structureReadySnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.structure-placement.snapshot'
        )
        const structureBlueprintCode = requireString(placementPlan.blueprint.blueprintCode, 'Structure blueprintCode')
        const structureBlueprint = requireRecordArray(structureReadySnapshot.blueprints, 'Structure placement ready blueprints').find(
            (blueprint) => blueprint.blueprintCode === structureBlueprintCode
        )
        if (!structureBlueprint) throw new Error(`${primaryJourneyLabel}: selected structure blueprint disappeared after material transfer`)
        const structurePlacementCosts = requireRecordArray(structureBlueprint.costs, 'Structure placement ready costs')
        expect(structureBlueprint.availableAtCurrentPosition).toBe(true)
        const structureAvailableBefore = new Map<string, number>()
        for (const cost of structurePlacementCosts) {
            const itemCode = normalizeItemCode(requireString(getItemForStructureCost(cost).itemCode, 'Structure placement cost itemCode'))
            const requiredQuantity = requireNumber(cost.requiredQuantity, 'Structure placement required quantity')
            const availableQuantity = requireNumber(cost.availableQuantity, 'Structure placement available quantity')
            expect(
                placementCargoBefore.get(itemCode) ?? 0,
                `${primaryJourneyLabel}: ship cargo must cover ${itemCode} before structure placement`
            ).toBeGreaterThanOrEqual(requiredQuantity)
            expect(availableQuantity).toBe(placementCargoBefore.get(itemCode) ?? 0)
            structureAvailableBefore.set(itemCode, availableQuantity)
        }
        const structurePlacementOperationId = generateUuidV7()
        const structurePlacementCommand = {
            applicationId: importedMmoommId,
            widgetId: runtimeWidgetId,
            commandName: 'mmoomm.structure-placement.place',
            payload: { blueprintCode: structureBlueprintCode },
            operationId: structurePlacementOperationId
        }
        const structurePlacementFirst = await executeMmoommRuntimeCommand(api, structurePlacementCommand)
        const structurePlacementFirstResult = requireCommandResult(structurePlacementFirst, 'mmoomm.structure-placement.place')
        expect(structurePlacementFirstResult.kind).toBe('placed')
        const structureAfterPlacement = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.structure-placement.snapshot'
        )
        expect(
            requireRecordArray(structureAfterPlacement.placements, 'Structure placements').some(
                (placement) => placement.placementId === structurePlacementOperationId && placement.blueprintCode === structureBlueprintCode
            ),
            `${primaryJourneyLabel}: placed structure must persist with the operation UUID`
        ).toBe(true)
        const placedBlueprint = requireRecordArray(
            structureAfterPlacement.blueprints,
            'Structure placement post-placement blueprints'
        ).find((blueprint) => blueprint.blueprintCode === structureBlueprintCode)
        if (!placedBlueprint) throw new Error(`${primaryJourneyLabel}: placed structure blueprint disappeared from the snapshot`)
        for (const cost of structurePlacementCosts) {
            const itemCode = normalizeItemCode(requireString(getItemForStructureCost(cost).itemCode, 'Structure placement debit itemCode'))
            const requiredQuantity = requireNumber(cost.requiredQuantity, 'Structure placement debit quantity')
            const postPlacementCost = requireRecordArray(placedBlueprint.costs, 'Structure placement post-placement costs').find(
                (entry) => normalizeItemCode(requireString(getItemForStructureCost(entry).itemCode, 'Post-placement itemCode')) === itemCode
            )
            if (!postPlacementCost) throw new Error(`${primaryJourneyLabel}: placed structure cost ${itemCode} is missing`)
            expect(
                requireNumber(postPlacementCost.availableQuantity, 'Post-placement available quantity'),
                `${primaryJourneyLabel}: placing a structure must debit ${itemCode}`
            ).toBe((structureAvailableBefore.get(itemCode) ?? 0) - requiredQuantity)
        }

        const structurePlacementReplay = await executeMmoommRuntimeCommand(api, structurePlacementCommand)
        const structurePlacementReplayResult = requireCommandResult(structurePlacementReplay, 'mmoomm.structure-placement.place replay')
        expect(structurePlacementReplayResult).toEqual(structurePlacementFirstResult)
        const structureAfterReplay = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.structure-placement.snapshot'
        )
        expect(
            requireRecordArray(structureAfterReplay.placements, 'Structure placements after replay').filter(
                (placement) => placement.placementId === structurePlacementOperationId
            )
        ).toHaveLength(1)
        const replayedBlueprint = requireRecordArray(structureAfterReplay.blueprints, 'Structure placement blueprints after replay').find(
            (blueprint) => blueprint.blueprintCode === structureBlueprintCode
        )
        if (!replayedBlueprint) throw new Error(`${primaryJourneyLabel}: replayed placement blueprint disappeared`)
        const replayedCosts = requireRecordArray(replayedBlueprint.costs, 'Structure placement costs after replay')
        for (const cost of requireRecordArray(placedBlueprint.costs, 'Structure placement costs after first command')) {
            const itemCode = normalizeItemCode(requireString(getItemForStructureCost(cost).itemCode, 'Replay debit itemCode'))
            const replayedCost = replayedCosts.find(
                (entry) =>
                    normalizeItemCode(requireString(getItemForStructureCost(entry).itemCode, 'Replay post-placement itemCode')) === itemCode
            )
            if (!replayedCost) throw new Error(`${primaryJourneyLabel}: replayed structure cost ${itemCode} is missing`)
            expect(requireNumber(replayedCost.availableQuantity, 'Replay post-placement available quantity')).toBe(
                requireNumber(cost.availableQuantity, 'First post-placement available quantity')
            )
        }
        const structurePlacementPersistence = await withE2eDatabaseClient(async (client) => {
            const [receipts, outboxEvents] = await Promise.all([
                client.query<{ count: number }>(
                    `SELECT COUNT(*)::int AS count
                     FROM applications.obj_runtime_command_receipts
                     WHERE operation_id = $1 AND application_id = $2 AND status = 'completed'`,
                    [structurePlacementOperationId, importedMmoommId]
                ),
                client.query<{ count: number }>(
                    `SELECT COUNT(*)::int AS count
                     FROM applications.obj_runtime_command_outbox
                     WHERE operation_id = $1 AND application_id = $2`,
                    [structurePlacementOperationId, importedMmoommId]
                )
            ])
            return {
                operationId: structurePlacementOperationId,
                receiptCount: receipts.rows[0]?.count ?? 0,
                outboxEventCount: outboxEvents.rows[0]?.count ?? 0
            }
        })
        expect(structurePlacementPersistence.receiptCount, `${primaryJourneyLabel}: one durable command receipt`).toBe(1)
        expect(structurePlacementPersistence.outboxEventCount, `${primaryJourneyLabel}: one durable command outbox event`).toBe(1)
        await expect
            .poll(
                async () =>
                    withE2eDatabaseClient(async (client) => {
                        const result = await client.query<{ status: string; deliveredAt: string | null }>(
                            `SELECT status, delivered_at::text AS "deliveredAt"
                             FROM applications.obj_runtime_command_outbox
                             WHERE operation_id = $1 AND application_id = $2`,
                            [structurePlacementOperationId, importedMmoommId]
                        )
                        const delivery = result.rows[0]
                        return delivery?.status === 'delivered' && typeof delivery.deliveredAt === 'string'
                    }),
                { timeout: 60_000, message: `${primaryJourneyLabel}: the active realtime room must acknowledge the outbox event` }
            )
            .toBe(true)

        const explorationScan = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.exploration.scan')
        expect(['discovered', 'already_discovered', 'no_signal', 'cooldown']).toContain(explorationScan.status)
        const explorationJournal = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.exploration.journal',
            { limit: 25 }
        )
        expect(Array.isArray(explorationJournal.journal)).toBe(true)

        await page.context().setOffline(true)
        await expect(realtimeStatus, `${primaryJourneyLabel}: realtime must expose reconnect state`).toHaveText(
            /Realtime reconnecting|Realtime disconnected/iu,
            { timeout: 30_000 }
        )
        await page.context().setOffline(false)
        await expect(realtimeStatus, `${primaryJourneyLabel}: realtime must recover`).toHaveText(/Realtime connected|Realtime restored/iu, {
            timeout: 90_000
        })
        const reconnectControlsToggle = gameUi.locator('[data-mmoomm-window-toggle="controls"]')
        const reconnectControlsWindow = gameUi.locator('[data-mmoomm-window="controls"]')
        if ((await reconnectControlsToggle.getAttribute('aria-pressed')) !== 'true') await reconnectControlsToggle.click()
        await expect(reconnectControlsWindow, `${primaryJourneyLabel}: controls must be available after reconnect`).toBeVisible()
        await expect(reconnectControlsWindow).toHaveAttribute('data-active', 'true')
        await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: control after reconnect`)

        await closeMmoommWindowsExcept(gameUi, ['controls', 'telemetry'])
        const telemetryTitle = gameUi.locator('[data-mmoomm-window-move="telemetry"]')
        await telemetryTitle.focus()
        for (let step = 0; step < 9; step += 1) await telemetryTitle.press('Alt+ArrowRight')
        for (let step = 0; step < 8; step += 1) await telemetryTitle.press('Alt+ArrowUp')
        await expectMiningBeltVisible(page, `${primaryJourneyLabel}: mining belt`)
        const miningState = await fetchMiningStateViaApi(api, importedMmoommId)
        expect(miningState.status, `${primaryJourneyLabel}: mining state`).toBe(200)
        if (!miningState.payload) throw new Error(`${primaryJourneyLabel}: mining state is missing`)
        const miningAsteroid = miningState.payload.asteroids.find(
            (asteroid) => asteroid.status === 'Active' && asteroid.remainingQuantityKg > 0
        )
        if (!miningAsteroid) throw new Error(`${primaryJourneyLabel}: no active asteroid is available`)
        await flyMiningShipBySingleCanvasDoubleClick(page, `${primaryJourneyLabel}: first ordinary canvas double-click`)
        await flyMiningShipToPoint(page, miningAsteroid.position, `${primaryJourneyLabel}: fly to asteroid`)
        const miningAsteroidScreenPoint = await expectMiningAsteroidVisibleInCurrentView(
            page,
            miningAsteroid.code,
            `${primaryJourneyLabel}: visible asteroid after flight`
        )
        await selectAsteroidAtVisiblePoint(
            page,
            miningAsteroid.code,
            miningAsteroidScreenPoint,
            `${primaryJourneyLabel}: select asteroid with first click`
        )
        const miningFire = await fireViaUi(page, { label: `${primaryJourneyLabel}: visible mining fire`, expectedStatus: 200 })
        expect(miningFire.status).toBe(200)
        expect(miningFire.payload?.operationId).toMatch(UUID_V7_PATTERN)

        const miningShipResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.operations.snapshot',
            { shipId }
        )
        const miningShipSnapshot = requireRecord(miningShipResult.snapshot, 'Ship snapshot after mining')
        const miningCargo = requireRecordArray(miningShipSnapshot.cargo, 'Ship cargo after mining')
        const oreCargoBeforeDeposit = requireNumber(
            miningCargo.find((line) => line.itemCode === 'ORE')?.quantity ?? 0,
            'ORE cargo quantity before organization deposit'
        )
        expect(oreCargoBeforeDeposit, `${primaryJourneyLabel}: mining must produce depositable ORE`).toBeGreaterThan(0)
        const organizationBeforeDeposit = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.organization.snapshot',
            { organizationId, locale: 'en' }
        )
        const ownerOrganizationBeforeDeposit = requireRecord(organizationBeforeDeposit.organization, 'Organization before deposit')
        const organizationDeposit = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.organization.storage.deposit',
            {
                organizationId,
                expectedRevision: requireNumber(ownerOrganizationBeforeDeposit.revision, 'Organization deposit revision'),
                resourceCode: 'ORE',
                quantity: 1
            }
        )
        expect(organizationDeposit.resultingQuantity).toBe(1)
        const shipAfterDepositResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship.operations.snapshot',
            { shipId }
        )
        const shipAfterDeposit = requireRecord(shipAfterDepositResult.snapshot, 'Ship snapshot after organization deposit')
        const oreCargoAfterDeposit = requireNumber(
            requireRecordArray(shipAfterDeposit.cargo, 'Ship cargo after organization deposit').find((line) => line.itemCode === 'ORE')
                ?.quantity ?? 0,
            'ORE cargo quantity after organization deposit'
        )
        expect(oreCargoAfterDeposit, `${primaryJourneyLabel}: organization deposit must debit the owner's ship`).toBe(
            oreCargoBeforeDeposit - 1
        )

        await flyMiningShipToPoint(page, { x: 120, y: 0, z: 0 }, `${primaryJourneyLabel}: fly to Sol-Frontier gate`)
        const navigationToggle = gameUi.locator('[data-mmoomm-window-toggle="navigation"]')
        await expect(navigationToggle, `${primaryJourneyLabel}: navigation window toggle`).toBeVisible()
        await navigationToggle.click()
        const navigationPanel = gameUi.locator('[data-mmoomm-navigation]')
        await expect(navigationPanel).toBeVisible()
        await navigationPanel.getByRole('button', { name: 'Refresh map', exact: true }).click()
        const frontierGate = navigationPanel.getByRole('button', { name: /^Travel to: Frontier Reach$/u })
        await expect(frontierGate, `${primaryJourneyLabel}: Frontier gate`).toBeVisible({ timeout: 30_000 })
        await expect(frontierGate.locator('..')).toContainText('in range', { timeout: 30_000 })
        await frontierGate.click()
        const travelThroughGate = navigationPanel.getByRole('button', { name: 'Travel through gate', exact: true })
        await expect(travelThroughGate, `${primaryJourneyLabel}: gate travel action`).toBeEnabled({ timeout: 30_000 })
        await travelThroughGate.click()
        await expect(navigationPanel.getByText('Arrived in the destination world.', { exact: true })).toBeVisible({ timeout: 120_000 })
        await expect(canvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: 120_000 })
        await expect(canvas).toHaveAttribute('data-realtime-status', /^(connected|restored)$/u, { timeout: 120_000 })
        await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: destination control`)

        const frontierMissionAccept = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.mission.accept', {
            missionCode: 'visit-frontier'
        })
        expect(requireRecord(frontierMissionAccept.mission, 'Accepted frontier mission').status).toBe('accepted')
        const frontierMissionRefresh = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.mission.refresh',
            { missionCode: 'visit-frontier' }
        )
        const completedFrontierMission = requireRecord(frontierMissionRefresh.mission, 'Completed frontier mission')
        expect(completedFrontierMission.status).toBe('completed')
        missionSystemEventProof = await findRingoSystemEventConversation(api, importedMmoommId, 'en', 'mission_completed')
        expect(missionSystemEventProof.event).toMatchObject({
            type: 'mission_completed',
            missionName: { en: 'A Door to the Frontier' }
        })

        const privateTrainingStart = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.pilot-skills.training.start',
            { skillCode: trainableSkillCode }
        )
        expect(privateTrainingStart.kind).toBe('training-started')

        const bootstrapApi = await createBootstrapApiContext()
        let secondaryApi: Awaited<ReturnType<typeof createLoggedInApiContext>> | undefined
        let secondaryCredentials: { email: string; password: string } | undefined
        try {
            const memberEmail = `e2e+${runManifest.runId}.${targetRunSuffix}.mmoomm-member@${
                process.env.E2E_TEST_USER_EMAIL_DOMAIN || 'example.test'
            }`
            const memberPassword = process.env.E2E_TEST_USER_PASSWORD || 'ChangeMe_E2E-123456!'
            const assignableRoles = (await getAssignableRoles(bootstrapApi)) as Array<{ id?: unknown; codename?: unknown }>
            const memberRoleIds = assignableRoles
                .filter((role) => role.codename === 'User' && typeof role.id === 'string')
                .map((role) => role.id as string)
            if (memberRoleIds.length === 0) throw new Error('MMOOMM second client requires the assignable User role')
            const createdMember = await createAdminUser(bootstrapApi, {
                email: memberEmail,
                password: memberPassword,
                roleIds: memberRoleIds,
                comment: `Created for imported MMOOMM multiplayer acceptance ${runManifest.runId}`
            })
            const memberUserId = requireString(createdMember.userId, 'MMOOMM second user id')
            secondaryCredentials = { email: createdMember.email ?? memberEmail, password: memberPassword }
            await recordCreatedGlobalUser({ userId: memberUserId, email: secondaryCredentials.email })
            await addApplicationMember(api, importedMmoommId, { email: secondaryCredentials.email, role: 'member' })
            secondaryApi = await createLoggedInApiContext(secondaryCredentials)
            const competingMemberControl = await executeMmoommRuntimeCommand(secondaryApi, {
                applicationId: importedMmoommId,
                widgetId: runtimeWidgetId,
                commandName: 'mmoomm.control.acquire',
                payload: { shipId, controllerId: generateUuidV7() }
            })
            expect(
                competingMemberControl.status,
                `${primaryJourneyLabel}: another authenticated user cannot control the owner's ship`
            ).toBe(404)
            expect(competingMemberControl.payload?.code).toBe('RUNTIME_COMMAND_NOT_FOUND')
            await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: owner lease survives a member's denied request`)

            const organizationInvite = await executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.organization.invite',
                {
                    organizationId,
                    expectedRevision: requireNumber(organizationDeposit.revision, 'Organization invite revision'),
                    invitedUserId: memberUserId,
                    role: 'member'
                }
            )
            const createdInvitation = requireRecord(organizationInvite.invitation, 'Created organization invitation')
            const invitationInbox = await executeRequiredRuntimeCommand(
                secondaryApi,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.organization.invitations.list'
            )
            const pendingInvitations = requireRecordArray(invitationInbox.invitations, 'Organization invitation inbox')
            const memberInvitation = pendingInvitations.find((invitation) => invitation.invitationId === createdInvitation.invitationId)
            if (!memberInvitation) throw new Error('The invited user cannot find the pending organization invitation')
            const organizationAcceptance = await executeRequiredRuntimeCommand(
                secondaryApi,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.organization.invitation.accept',
                {
                    organizationId,
                    invitationId: requireUuidV7(memberInvitation.invitationId, 'Organization invitation id'),
                    expectedRevision: requireNumber(memberInvitation.expectedRevision, 'Organization acceptance revision')
                }
            )
            expect(organizationAcceptance.role).toBe('member')
            const memberOrganizationSnapshot = await executeRequiredRuntimeCommand(
                secondaryApi,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.organization.snapshot',
                { organizationId, locale: 'ru' }
            )
            const memberOrganization = requireRecord(memberOrganizationSnapshot.organization, 'Organization view for joined member')
            const memberStorage = requireRecord(memberOrganization.storage, 'Shared organization storage for joined member')
            const memberOre = requireRecordArray(memberStorage.items, 'Shared organization storage items').find(
                (item) => item.resourceCode === 'ORE'
            )
            expect(requireNumber(memberOre?.quantity ?? 0, 'Shared ORE quantity for joined member')).toBe(1)
            organizationSystemEventProof = await findRingoSystemEventConversation(
                secondaryApi,
                importedMmoommId,
                'ru',
                'organization_member_joined'
            )
            expect(organizationSystemEventProof.event).toMatchObject({
                type: 'organization_member_joined',
                organizationName: { en: organizationName, ru: organizationName },
                memberName: { en: 'You', ru: 'Вы' }
            })

            const secondaryPilotSkills = await executeRequiredRuntimeCommand(
                secondaryApi,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.pilot-skills.snapshot'
            )
            expect(secondaryPilotSkills.training, 'A second actor must not see the first pilot training state').toBeNull()

            const deniedMemberWithdrawal = await executeMmoommRuntimeCommand(secondaryApi, {
                applicationId: importedMmoommId,
                widgetId: runtimeWidgetId,
                commandName: 'mmoomm.organization.storage.withdraw',
                payload: {
                    organizationId,
                    expectedRevision: requireNumber(memberOrganization.revision, 'Member organization revision'),
                    resourceCode: 'ORE',
                    quantity: 1
                }
            })
            expect(deniedMemberWithdrawal.status, `${primaryJourneyLabel}: members cannot withdraw shared cargo`).toBe(403)
            expect(deniedMemberWithdrawal.payload?.code).toBe('RUNTIME_MMOOMM_ORGANIZATION_PERMISSION_DENIED')

            const ownerOrganizationAfterMemberAttempt = await executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.organization.snapshot',
                { organizationId, locale: 'en' }
            )
            const ownerViewAfterMemberAttempt = requireRecord(
                ownerOrganizationAfterMemberAttempt.organization,
                'Organization after member withdrawal attempt'
            )
            const ownerWithdrawal = await executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.organization.storage.withdraw',
                {
                    organizationId,
                    expectedRevision: requireNumber(ownerViewAfterMemberAttempt.revision, 'Owner withdrawal revision'),
                    resourceCode: 'ORE',
                    quantity: 1
                }
            )
            expect(ownerWithdrawal.resultingQuantity).toBe(0)
            const shipAfterWithdrawalResult = await executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.ship.operations.snapshot',
                { shipId }
            )
            const shipAfterWithdrawal = requireRecord(shipAfterWithdrawalResult.snapshot, 'Ship snapshot after organization withdrawal')
            const oreCargoAfterWithdrawal = requireNumber(
                requireRecordArray(shipAfterWithdrawal.cargo, 'Ship cargo after organization withdrawal').find(
                    (line) => line.itemCode === 'ORE'
                )?.quantity ?? 0,
                'ORE cargo quantity after organization withdrawal'
            )
            expect(oreCargoAfterWithdrawal, `${primaryJourneyLabel}: owner withdrawal must restore the ship cargo`).toBe(
                oreCargoBeforeDeposit
            )

            const primaryPilotSkills = await executeRequiredRuntimeCommand(
                api,
                importedMmoommId,
                runtimeWidgetId,
                'mmoomm.pilot-skills.snapshot'
            )
            expect(requireRecord(primaryPilotSkills.training, 'Primary actor private pilot training').skillCode).toBe(trainableSkillCode)
        } finally {
            if (secondaryApi) await disposeApiContext(secondaryApi)
            await disposeBootstrapApiContext(bootstrapApi)
        }

        const privateTrainingCancel = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.pilot-skills.training.cancel'
        )
        expect(privateTrainingCancel.kind).toBe('training-cancelled')

        let sameOwnerContenderContext: BrowserContext | undefined
        try {
            sameOwnerContenderContext = await browser.newContext({ storageState: await page.context().storageState() })
            const contenderPage = await sameOwnerContenderContext.newPage()
            await contenderPage.goto(`/a/${importedMmoommId}`)
            await openMmoommSpaceSection(contenderPage)
            const contenderWidget = getMiningRuntimeControls(contenderPage)
            const contenderCanvas = getMiningCanvas(contenderPage)
            await expect(contenderCanvas).toHaveAttribute('data-realtime-status', 'connected', { timeout: 120_000 })
            await expect(contenderCanvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: 120_000 })
            const contenderTakeControl = contenderWidget.getByRole('button', { name: 'Take ship control', exact: true })
            await expect(contenderTakeControl).toBeVisible()
            await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: owner retains the control lease`)
            await expect(contenderWidget.locator('[data-mmoomm-control-lease-status]')).toHaveText(
                'Could not acquire ship control. Try again.',
                { timeout: 30_000 }
            )
            await expect(contenderWidget.getByRole('button', { name: 'Move to target', exact: true })).toBeDisabled()
            await expect(contenderTakeControl).toBeEnabled()
            await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: competing owner client is denied`)
        } finally {
            await sameOwnerContenderContext?.close()
        }

        const returnNavigationWindow = gameUi.locator('[data-mmoomm-window="navigation"]')
        const returnNavigationToggle = gameUi.locator('[data-mmoomm-window-toggle="navigation"]')
        await expect(returnNavigationToggle, `${primaryJourneyLabel}: return navigation window`).toBeVisible()
        if (!(await returnNavigationWindow.isVisible())) await returnNavigationToggle.click()
        if (!(await navigationPanel.isVisible())) {
            await returnNavigationWindow.locator('[data-mmoomm-window-action="maximize"]').click()
        }
        await expect(navigationPanel, `${primaryJourneyLabel}: return navigation panel`).toBeVisible()
        await navigationPanel.getByRole('button', { name: 'Refresh map', exact: true }).click()
        await expect(navigationPanel.getByText(/^Current world: Frontier Reach\b/u)).toBeVisible()
        const solSystemGate = navigationPanel.getByRole('button', { name: /^Travel to: Sol System$/u })
        await expect(solSystemGate, `${primaryJourneyLabel}: return Sol gate`).toBeVisible({ timeout: 30_000 })
        await expect(solSystemGate.locator('..'), `${primaryJourneyLabel}: return Sol gate must be in range`).toContainText('in range', {
            timeout: 30_000
        })
        await solSystemGate.click()
        const returnThroughGate = navigationPanel.getByRole('button', { name: 'Travel through gate', exact: true })
        await expect(returnThroughGate, `${primaryJourneyLabel}: return gate action`).toBeEnabled({ timeout: 30_000 })
        await returnThroughGate.click()
        await expect(navigationPanel.getByText(/^Current world: Sol System\b/u), `${primaryJourneyLabel}: return to Sol`).toBeVisible({
            timeout: 120_000
        })
        await expect(canvas, `${primaryJourneyLabel}: returned ship assignment`).toHaveAttribute('data-local-ship-id-assigned', 'true', {
            timeout: 120_000
        })
        await expect(canvas, `${primaryJourneyLabel}: returned realtime room`).toHaveAttribute(
            'data-realtime-status',
            /^(connected|restored)$/u,
            { timeout: 120_000 }
        )
        await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: return Sol control`)

        const marketOrderProof = await runMmoommMarketOrderAcceptance({
            page,
            gameUi,
            api,
            applicationId: importedMmoommId,
            widgetId: runtimeWidgetId,
            organizationId,
            organizationName,
            label: `${primaryJourneyLabel}: imported market order book and organization treasury`,
            captureOpenOrder: async () => {
                await expectMmoommRuntimeNoTechnicalLeakage(gameUi, `${primaryJourneyLabel}: visible partial-fill order`)
                await expectNoPageHorizontalOverflow(page, `${primaryJourneyLabel}: visible partial-fill order`)
                const marketOrderScreenshot = await page.screenshot({ fullPage: true })
                await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.marketOrderbook, marketOrderScreenshot)
                await testInfo.attach('mmoomm-market-orderbook-partial-fill.png', {
                    body: marketOrderScreenshot,
                    contentType: 'image/png'
                })
                const originalViewport = page.viewportSize()
                if (!originalViewport) throw new Error('The market acceptance page has no browser viewport')
                const activeOrderViewports = [
                    { name: 'tablet', width: 768, height: 1024, artifact: targetArtifactNames.marketOrderbookActiveTablet },
                    { name: 'mobile', width: 390, height: 844, artifact: targetArtifactNames.marketOrderbookActiveMobile }
                ] as const
                for (const viewport of activeOrderViewports) {
                    await page.setViewportSize({ width: viewport.width, height: viewport.height })
                    const activeOrderCard = gameUi.locator('[data-mmoomm-window="market"] .mmoomm-browser-ui__market-order')
                    await expect(activeOrderCard, `${primaryJourneyLabel}: active order card at ${viewport.name}`).toBeVisible()
                    await activeOrderCard.scrollIntoViewIfNeeded()
                    await expect(activeOrderCard).toBeInViewport()
                    const activeOrderBounds = await activeOrderCard.boundingBox()
                    const activeOrderViewport = page.viewportSize()
                    if (!activeOrderBounds || !activeOrderViewport) {
                        throw new Error(`${primaryJourneyLabel}: active market order needs measurable viewport bounds`)
                    }
                    expect(activeOrderBounds.x).toBeGreaterThanOrEqual(0)
                    expect(activeOrderBounds.y).toBeGreaterThanOrEqual(0)
                    expect(activeOrderBounds.x + activeOrderBounds.width).toBeLessThanOrEqual(activeOrderViewport.width)
                    expect(activeOrderBounds.y + activeOrderBounds.height).toBeLessThanOrEqual(activeOrderViewport.height)
                    await expectNoPageHorizontalOverflow(page, `${primaryJourneyLabel}: active market order at ${viewport.name}`)
                    const screenshot = await page.screenshot({ fullPage: false })
                    await writeSuiteRunArtifactFile(suiteRunId, viewport.artifact, screenshot)
                    await testInfo.attach(`mmoomm-market-orderbook-active-${viewport.name}.png`, {
                        body: screenshot,
                        contentType: 'image/png'
                    })
                }
                await page.setViewportSize(originalViewport)
            }
        })
        await expectMmoommRuntimeNoTechnicalLeakage(gameUi, `${primaryJourneyLabel}: market order book`)
        await expectNoPageHorizontalOverflow(page, `${primaryJourneyLabel}: market order book`)
        await testInfo.attach('mmoomm-market-orderbook-proof.json', {
            body: Buffer.from(JSON.stringify(marketOrderProof, null, 2)),
            contentType: 'application/json'
        })
        const marketToggleAfterProof = gameUi.locator('[data-mmoomm-window-toggle="market"]')
        if ((await marketToggleAfterProof.getAttribute('aria-pressed')) === 'true') await marketToggleAfterProof.click()

        if (!secondaryCredentials) throw new Error('MMOOMM second client credentials were not created')
        await closeMmoommWindowsExcept(gameUi, ['controls', 'telemetry'])
        const multiplayerTrace = await expectMmoommSecondClientAndReconnect(
            browser,
            secondaryCredentials,
            page,
            canvas,
            gameUi,
            importedMmoommId
        )
        await testInfo.attach('mmoomm-imported-multiplayer-trace.json', {
            body: Buffer.from(JSON.stringify(multiplayerTrace, null, 2)),
            contentType: 'application/json'
        })

        await page.goto(`/a/${importedMmoommId}?locale=en&themeVariant=dark`)
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        await expect(runtime, 'MMOOMM runtime must remount after leaving the terminal reconnect-failure state').toBeVisible({
            timeout: 180_000
        })
        await expect(gameUi).toBeVisible({ timeout: 180_000 })
        await expect(canvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: 180_000 })
        await closeMmoommWindowsExcept(gameUi, ['controls', 'overview'])
        await expectMmoommRuntimeNoTechnicalLeakage(gameUi, 'MMOOMM imported clean-suite runtime en/dark/desktop')
        await expectNoPageHorizontalOverflow(page, 'MMOOMM imported clean-suite runtime en/dark/desktop')

        const communicationsToggle = gameUi.locator('[data-mmoomm-window-toggle="communications"]')
        await expect(communicationsToggle, `${primaryJourneyLabel}: communications window toggle`).toBeVisible()
        if ((await communicationsToggle.getAttribute('aria-pressed')) !== 'true') await communicationsToggle.click()
        const ringoPanel = page.locator('[data-mmoomm-ringo]')
        await expect(ringoPanel).toBeVisible({ timeout: 180_000 })
        if (!missionSystemEventProof) throw new Error('The mission completion Ringo proof was not recorded')
        const missionEventConversation = ringoPanel
            .locator('.mmoomm-browser-ui__ringo-conversation-button')
            .nth(missionSystemEventProof.conversationIndex)
        await expect(missionEventConversation, 'The mission system stream must appear in the imported MMOOMM UI').toBeVisible({
            timeout: 120_000
        })
        await missionEventConversation.click()
        await expect(ringoPanel.getByText('Mission completed: A Door to the Frontier', { exact: false })).toBeVisible({ timeout: 120_000 })
        await expect(ringoPanel.locator('.mmoomm-browser-ui__ringo-composer')).toBeHidden()
        await expect(ringoPanel.locator('.mmoomm-browser-ui__ringo-participants')).toBeHidden()
        const missionEventScreenshot = await page.screenshot({ fullPage: true })
        await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.missionEvent, missionEventScreenshot)
        await testInfo.attach('mmoomm-mission-system-event-en.png', {
            body: missionEventScreenshot,
            contentType: 'image/png'
        })
        const sharedConversationIndex = await findRingoUserMessageConversationIndex(api, importedMmoommId, 'en', standaloneMessage)
        const sharedConversation = ringoPanel.locator('.mmoomm-browser-ui__ringo-conversation-button').nth(sharedConversationIndex)
        await expect(sharedConversation).toBeVisible({ timeout: 120_000 })
        await expect(sharedConversation).not.toContainText(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu)
        await sharedConversation.click()
        await expect(ringoPanel.getByText(standaloneMessage, { exact: true })).toBeVisible({ timeout: 120_000 })
        await expect(
            ringoPanel.locator('.mmoomm-browser-ui__ringo-participant-status[data-tone="error"]'),
            'Embedded Ringo must load participants backed by external auth UUIDs'
        ).toBeHidden({ timeout: 30_000 })
        await expect(ringoPanel.locator('.mmoomm-browser-ui__ringo-participant')).not.toHaveCount(0, { timeout: 30_000 })
        const standaloneMessageRow = ringoPanel.locator('.mmoomm-browser-ui__ringo-message').filter({ hasText: standaloneMessage })
        await expect(standaloneMessageRow).toHaveCount(1)
        await expect(standaloneMessageRow.getByText(ringoAttachment.fileName, { exact: true })).toBeVisible()
        const attachmentDownloadButton = standaloneMessageRow.getByRole('button', {
            name: `Download: ${ringoAttachment.fileName}`,
            exact: true
        })
        await expect(attachmentDownloadButton).toBeVisible()
        const attachmentDownloadPromise = page.waitForEvent('download')
        await attachmentDownloadButton.click()
        const attachmentDownload = await attachmentDownloadPromise
        const attachmentDownloadProof = await saveAndHashRingoAttachmentDownload(
            attachmentDownload,
            testInfo.outputPath(`downloaded-${ringoAttachment.fileName}`)
        )
        expect(attachmentDownloadProof).toEqual({
            fileName: ringoAttachment.fileName,
            byteSize: ringoAttachment.byteSize,
            sha256: ringoAttachment.sha256
        })
        const mmoommComposer = ringoPanel.getByRole('textbox', { name: 'Message' })
        await mmoommComposer.fill(mmoommMessage)
        await ringoPanel.getByRole('button', { name: 'Send', exact: true }).click()
        await expect(ringoPanel.getByText(mmoommMessage, { exact: true })).toBeVisible()
        await expectMmoommRuntimeNoTechnicalLeakage(gameUi, 'MMOOMM imported Ringo conversation en/dark/desktop')
        await expectNoPageHorizontalOverflow(page, 'MMOOMM imported Ringo conversation en/dark/desktop')

        if (!secondaryCredentials || !organizationSystemEventProof) {
            throw new Error('The organization invitation recipient proof was not recorded')
        }
        const secondaryRingoSession = await createLoggedInBrowserContext(browser, secondaryCredentials)
        try {
            const secondaryPage = secondaryRingoSession.page
            await secondaryPage.goto(`/a/${importedMmoommId}?locale=ru&themeVariant=dark`)
            await openMmoommSpaceSection(secondaryPage)
            await expect(secondaryPage.locator('html')).toHaveAttribute('lang', 'ru')
            const secondaryCommunicationsToggle = secondaryPage.locator('[data-mmoomm-window-toggle="communications"]')
            await expect(secondaryCommunicationsToggle).toBeVisible({ timeout: 180_000 })
            if ((await secondaryCommunicationsToggle.getAttribute('aria-pressed')) !== 'true') await secondaryCommunicationsToggle.click()
            const secondaryRingoPanel = secondaryPage.locator('[data-mmoomm-ringo]')
            await expect(secondaryRingoPanel).toBeVisible({ timeout: 120_000 })
            const organizationEventConversation = secondaryRingoPanel
                .locator('.mmoomm-browser-ui__ringo-conversation-button')
                .nth(organizationSystemEventProof.conversationIndex)
            await expect(organizationEventConversation, 'The organization system stream must appear in the second client UI').toBeVisible({
                timeout: 120_000
            })
            await organizationEventConversation.click()
            await expect(secondaryRingoPanel.getByText(`Вы вступил(а) в организацию «${organizationName}»`, { exact: true })).toBeVisible({
                timeout: 120_000
            })
            await expect(secondaryRingoPanel.locator('.mmoomm-browser-ui__ringo-composer')).toBeHidden()
            await expect(secondaryRingoPanel.locator('.mmoomm-browser-ui__ringo-participants')).toBeHidden()
            await expectNoPageHorizontalOverflow(secondaryPage, 'Imported MMOOMM organization event in Russian')
            const organizationEventScreenshot = await secondaryPage.screenshot({ fullPage: true })
            await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.organizationEvent, organizationEventScreenshot)
            await testInfo.attach('mmoomm-organization-system-event-ru.png', {
                body: organizationEventScreenshot,
                contentType: 'image/png'
            })
        } finally {
            await secondaryRingoSession.context.close()
        }

        const successScreenshot = await page.screenshot({ fullPage: true })
        await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.mmoommRuntime, successScreenshot)
        await testInfo.attach('mmoomm-clean-suite-imported-runtime.png', {
            body: successScreenshot,
            contentType: 'image/png'
        })

        await page.goto(`/a/${importedRingoId}?locale=en&themeVariant=dark`)
        await expect(page.getByRole('heading', { name: 'Application conversations' })).toBeVisible({ timeout: 120_000 })
        const standaloneReplyConversationIndex = await findRingoUserMessageConversationIndex(api, importedRingoId, 'en', mmoommMessage)
        const standaloneReplyConversation = page
            .getByRole('region', { name: 'Conversations' })
            .getByRole('list', { name: 'Conversations' })
            .getByRole('button')
            .nth(standaloneReplyConversationIndex)
        await expect(standaloneReplyConversation).toBeVisible({ timeout: 120_000 })
        await standaloneReplyConversation.click()
        await expect(page.getByText(mmoommMessage, { exact: true })).toBeVisible({ timeout: 120_000 })
        await expectNoPageHorizontalOverflow(page, 'Imported standalone Ringo round trip en/dark/desktop')
        const ringoRoundTripScreenshot = await page.screenshot({ fullPage: true })
        await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.ringoRoundtrip, ringoRoundTripScreenshot)
        await testInfo.attach('mmoomm-clean-suite-ringo-roundtrip.png', {
            body: ringoRoundTripScreenshot,
            contentType: 'image/png'
        })

        const runtimeVariantScreenshots: string[] = []
        const viewportMatrix = [
            { name: 'desktop', width: 1920, height: 1080 },
            { name: 'tablet', width: 768, height: 1024 },
            { name: 'mobile', width: 390, height: 844 }
        ] as const
        for (const locale of ['en', 'ru'] as const) {
            for (const theme of ['light', 'dark'] as const) {
                for (const viewport of viewportMatrix) {
                    const label = `Imported MMOOMM ${locale}/${theme}/${viewport.name}`
                    await page.setViewportSize({ width: viewport.width, height: viewport.height })
                    await page.goto(`/a/${importedMmoommId}?locale=${locale}&themeVariant=${theme}`)
                    await expect(runtime, `${label}: full-window PlayCanvas renderer`).toBeVisible({ timeout: 180_000 })
                    await expect(canvas, `${label}: visible canvas`).toBeVisible()
                    await expect(page.locator('html'), `${label}: selected locale`).toHaveAttribute('lang', locale)
                    await expect(gameUi, `${label}: product interface`).toBeVisible({ timeout: 180_000 })
                    await expectFullWindowGeometry(label)
                    await configureMmoommPreferences(locale, theme)
                    await expect(page.locator('.playcanvasApplicationRuntime'), `${label}: selected theme`).toHaveAttribute(
                        'data-theme',
                        theme
                    )
                    if (locale === 'en' && theme === 'light') {
                        const integrityToggle = gameUi.locator('[data-mmoomm-window-toggle="integrity"]')
                        const integrityWindow = gameUi.locator('[data-mmoomm-window="integrity"]')
                        if ((await integrityToggle.getAttribute('aria-pressed')) !== 'true') await integrityToggle.click()
                        await expect(integrityWindow, `${label}: ship-integrity window`).toBeVisible()
                        await expectWorkspaceWindowWithinViewport(integrityWindow, `${label}: ship-integrity window`)
                        await integrityWindow.getByRole('button', { name: 'Close window: Ship integrity', exact: true }).click()
                        await expect(integrityWindow, `${label}: ship-integrity window closes cleanly`).toBeHidden()
                    }
                    await expect(canvas, `${label}: assigned ship remains available`).toHaveAttribute(
                        'data-local-ship-id-assigned',
                        'true',
                        { timeout: 180_000 }
                    )
                    const missionStatusLabel = locale === 'ru' ? 'Статус миссии' : 'Mission status'
                    const gameControlsLabel = locale === 'ru' ? 'Управление игрой' : 'Game controls'
                    const missionStatusButton = gameUi.getByRole('button', { name: missionStatusLabel, exact: true })
                    await missionStatusButton.focus()
                    await page.keyboard.press('ArrowDown')
                    await expect(gameUi.getByRole('button', { name: gameControlsLabel, exact: true })).toBeFocused()
                    await expectNoPageHorizontalOverflow(page, label)

                    const marketViewportName =
                        viewport.name === 'desktop' && locale === 'en' && theme === 'light'
                            ? 'desktop'
                            : viewport.name === 'tablet' && locale === 'ru' && theme === 'dark'
                            ? 'tablet'
                            : viewport.name === 'mobile' && locale === 'ru' && theme === 'light'
                            ? 'mobile'
                            : null
                    if (marketViewportName) {
                        const marketToggle = gameUi.locator('[data-mmoomm-window-toggle="market"]')
                        if (viewport.width > 672 && (await marketToggle.getAttribute('aria-pressed')) === 'true') {
                            await marketToggle.click()
                            await expect(
                                marketToggle,
                                `${label}: the previously open market window closes before activation`
                            ).toHaveAttribute('aria-pressed', 'false')
                        }
                        await marketToggle.click()
                        await expect(marketToggle, `${label}: market window is active after the user opens it`).toHaveAttribute(
                            'aria-current',
                            'page'
                        )
                        const marketWindow = gameUi.locator('[data-mmoomm-window="market"]')
                        const marketPanel = gameUi.locator('[data-mmoomm-market]')
                        await expect(marketPanel, `${label}: responsive market window`).toBeVisible()
                        await expectWorkspaceWindowWithinViewport(marketWindow, `${label}: market window`)
                        await expect(marketPanel.getByRole('status').first()).toHaveText(
                            locale === 'ru' ? 'Данные рынка актуальны.' : 'Market data is up to date.',
                            { timeout: 60_000 }
                        )
                        await expect(marketPanel.getByRole('heading', { name: locale === 'ru' ? /^Рынок/u : /^Market/u })).toBeVisible()
                        const marketQuantityInput = marketPanel.getByRole('textbox', {
                            name: locale === 'ru' ? 'Количество' : 'Quantity',
                            exact: true
                        })
                        const marketPriceInput = marketPanel.getByRole('textbox', {
                            name: locale === 'ru' ? 'Цена за предмет' : 'Limit price per item',
                            exact: true
                        })
                        await marketPriceInput.fill('0.001')
                        await marketQuantityInput.fill('0')
                        const invalidMarketQuantityMessage =
                            locale === 'ru' ? 'Введите целое количество от 1 до 1 000 000.' : 'Enter a whole quantity from 1 to 1,000,000.'
                        const marketOrderEntry = marketPanel
                            .locator('section.mmoomm-browser-ui__panel')
                            .filter({ hasText: locale === 'ru' ? 'Разместить заявку' : 'Place order' })
                        await expect(marketOrderEntry, `${label}: order form panel`).toHaveCount(1)
                        await expect(marketQuantityInput, `${label}: invalid quantity remains in the editable field`).toHaveValue('0')
                        await expect(
                            marketOrderEntry.locator('p.mmoomm-browser-ui__panel-summary'),
                            `${label}: localized invalid quantity feedback`
                        ).toHaveText(invalidMarketQuantityMessage)
                        const marketPlaceButton = marketPanel.getByRole('button', {
                            name: locale === 'ru' ? 'Разместить заявку' : 'Place order',
                            exact: true
                        })
                        await expect(marketPlaceButton).toBeDisabled()
                        await marketQuantityInput.fill('1')
                        await marketPriceInput.fill('0.001')
                        await expect(marketQuantityInput, `${label}: valid quantity is editable`).toHaveValue('1')
                        await expect(marketPriceInput, `${label}: valid price is editable`).toHaveValue('0.001')
                        await expect(marketPlaceButton).toBeEnabled()
                        await marketPlaceButton.scrollIntoViewIfNeeded()
                        await expect(marketQuantityInput).toBeInViewport()
                        await expect(marketPriceInput).toBeInViewport()
                        await expect(marketPlaceButton).toBeInViewport()
                        const responsiveViewport = page.viewportSize()
                        const responsiveControlBounds = await Promise.all([
                            marketQuantityInput.boundingBox(),
                            marketPriceInput.boundingBox(),
                            marketPlaceButton.boundingBox()
                        ])
                        const visibleControlBounds = responsiveControlBounds.filter(
                            (bounds): bounds is NonNullable<typeof bounds> => bounds !== null
                        )
                        if (!responsiveViewport || visibleControlBounds.length !== 3) {
                            throw new Error(`${label}: market controls must have measurable viewport bounds`)
                        }
                        for (const bounds of visibleControlBounds) {
                            expect(bounds.x).toBeGreaterThanOrEqual(0)
                            expect(bounds.y).toBeGreaterThanOrEqual(0)
                            expect(bounds.x + bounds.width).toBeLessThanOrEqual(responsiveViewport.width)
                            expect(bounds.y + bounds.height).toBeLessThanOrEqual(responsiveViewport.height + 1)
                        }
                        await expectNoPageHorizontalOverflow(page, `${label}: responsive market`)
                        const responsiveMarketScreenshot = await page.screenshot({ fullPage: false })
                        const responsiveMarketArtifact =
                            marketViewportName === 'desktop'
                                ? targetArtifactNames.marketOrderbookDesktop
                                : marketViewportName === 'tablet'
                                ? targetArtifactNames.marketOrderbookTablet
                                : targetArtifactNames.marketOrderbookMobile
                        await writeSuiteRunArtifactFile(suiteRunId, responsiveMarketArtifact, responsiveMarketScreenshot)
                        await testInfo.attach(responsiveMarketArtifact, {
                            body: responsiveMarketScreenshot,
                            contentType: 'image/png'
                        })
                        await marketToggle.click()
                    }

                    if (viewport.name === 'tablet' && locale === 'ru' && theme === 'dark') {
                        const communicationsToggle = gameUi.locator('[data-mmoomm-window-toggle="communications"]')
                        if ((await communicationsToggle.getAttribute('aria-pressed')) !== 'true') await communicationsToggle.click()

                        const communicationsWindow = gameUi.locator('[data-mmoomm-window="communications"]')
                        const tabletRingoPanel = communicationsWindow.locator('[data-mmoomm-ringo]')
                        await expect(communicationsWindow, `${label}: communications window`).toBeVisible()
                        await expect(tabletRingoPanel, `${label}: embedded Ringo`).toBeVisible()
                        const tabletConversation = tabletRingoPanel
                            .locator('.mmoomm-browser-ui__ringo-conversation-button')
                            .nth(sharedConversationIndex)
                        await expect(tabletConversation, `${label}: shared conversation`).toBeVisible()
                        await tabletConversation.click()

                        const tabletComposer = tabletRingoPanel.locator('.mmoomm-browser-ui__ringo-composer')
                        const attachmentButton = tabletComposer.locator('.mmoomm-browser-ui__ringo-attachment-button').first()
                        const messageInput = tabletComposer.locator('textarea')
                        const sendButton = tabletComposer.locator('button[type="submit"]')
                        await expect(messageInput, `${label}: message input`).toBeVisible()
                        await expect(messageInput).toBeInViewport()
                        await expect(tabletComposer, `${label}: message composer`).toBeVisible()
                        await expect(attachmentButton, `${label}: readable attachment control`).toBeVisible()
                        await expect(attachmentButton).toBeEnabled()
                        await expect(attachmentButton).toBeInViewport()
                        await expect(sendButton, `${label}: send control`).toBeVisible()
                        await messageInput.fill(`${label}: responsive composer readiness`)
                        await expect(sendButton).toBeEnabled()
                        await expect(sendButton).toBeInViewport()

                        const responsiveGeometry = await tabletComposer.evaluate((composer) => {
                            const panel = composer.closest<HTMLElement>('[data-mmoomm-ringo]')
                            const communicationsWindow = composer.closest<HTMLElement>('[data-mmoomm-window="communications"]')
                            const stage = composer.closest<HTMLElement>('.mmoomm-browser-ui__stage')
                            const windowBody = communicationsWindow?.querySelector<HTMLElement>('.mmoomm-browser-ui__window-body')
                            const attachment = composer.querySelector<HTMLElement>('.mmoomm-browser-ui__ringo-attachment-button')
                            const message = composer.querySelector<HTMLElement>('textarea')
                            const send = composer.querySelector<HTMLElement>('button[type="submit"]')
                            if (!panel || !communicationsWindow || !stage || !windowBody || !attachment || !message || !send) {
                                throw new Error('Ringo responsive controls are incomplete')
                            }

                            const panelRect = panel.getBoundingClientRect()
                            const windowRect = communicationsWindow.getBoundingClientRect()
                            const bodyRect = windowBody.getBoundingClientRect()
                            const composerRect = composer.getBoundingClientRect()
                            const attachmentRect = attachment.getBoundingClientRect()
                            const messageRect = message.getBoundingClientRect()
                            const sendRect = send.getBoundingClientRect()

                            return {
                                windowWidth: windowRect.width,
                                stageWidth: stage.clientWidth,
                                attachmentWidth: attachmentRect.width,
                                attachmentHeight: attachmentRect.height,
                                controlsWithinVisibleBody:
                                    attachmentRect.left >= bodyRect.left - 1 &&
                                    attachmentRect.right <= bodyRect.right + 1 &&
                                    messageRect.left >= bodyRect.left - 1 &&
                                    messageRect.right <= bodyRect.right + 1 &&
                                    sendRect.left >= bodyRect.left - 1 &&
                                    sendRect.right <= bodyRect.right + 1 &&
                                    composerRect.bottom <= bodyRect.bottom + 1,
                                composerWithinPanel: composerRect.left >= panelRect.left - 1 && composerRect.right <= panelRect.right + 1,
                                windowBodyDoesNotNeedScrolling: windowBody.scrollHeight <= windowBody.clientHeight + 1
                            }
                        })
                        expect(
                            responsiveGeometry.windowWidth / responsiveGeometry.stageWidth,
                            `${label}: communications window width`
                        ).toBeGreaterThanOrEqual(0.9)
                        expect(
                            responsiveGeometry.attachmentWidth,
                            `${label}: attachment label must remain horizontal`
                        ).toBeGreaterThanOrEqual(120)
                        expect(
                            responsiveGeometry.attachmentHeight,
                            `${label}: attachment label must not wrap vertically`
                        ).toBeLessThanOrEqual(48)
                        expect(
                            responsiveGeometry.controlsWithinVisibleBody,
                            `${label}: composer controls must fit the visible window body`
                        ).toBe(true)
                        expect(responsiveGeometry.composerWithinPanel, `${label}: composer must fit the Ringo panel`).toBe(true)
                        expect(
                            responsiveGeometry.windowBodyDoesNotNeedScrolling,
                            `${label}: composer must be visible without scrolling`
                        ).toBe(true)

                        const productionToggle = gameUi.locator('[data-mmoomm-window-toggle="production"]')
                        if ((await productionToggle.getAttribute('aria-pressed')) !== 'true') await productionToggle.click()
                        await expect(productionWindow, `${label}: Russian production graph window`).toBeVisible()
                        await expect(
                            productionWindow
                                .getByRole('region', { name: 'Цепочка производства', exact: true })
                                .getByRole('heading', { name: 'Зависимости производства', exact: true })
                        ).toBeVisible()
                        if ((await productionNodes.count()) === 1) {
                            await productionWindow.getByRole('button', { name: 'Добавить шаг', exact: true }).click()
                            await expect(productionNodes).toHaveCount(2)
                            await productionNodes.nth(1).click()
                            await productionWindow.getByRole('button', { name: 'Рецепт 3', exact: true }).click()
                            await productionWindow.getByRole('button', { name: 'Шаг 1', exact: true }).click()
                            await expect(productionGraph.locator('.mmoomm-browser-ui__production-graph-edge')).toHaveCount(1)
                        }
                        await expect(productionNodes).toHaveCount(2)
                        const maximizeRussianProduction = productionWindow.locator('[data-mmoomm-window-action="maximize"]')
                        await maximizeRussianProduction.click()
                        await expect(productionWindow).toHaveClass(/mmoomm-browser-ui__window--maximized/u)
                        await productionNodes.nth(1).scrollIntoViewIfNeeded()
                        await expect(productionNodes.first()).toBeInViewport()
                        await expect(productionNodes.nth(1)).toBeInViewport()
                        await expectNoPageHorizontalOverflow(page, `${label}: Russian production graph`)
                        const productionGraphRussianScreenshot = await page.screenshot({ fullPage: false })
                        await writeSuiteRunArtifactFile(
                            suiteRunId,
                            targetArtifactNames.productionGraphRussian,
                            productionGraphRussianScreenshot
                        )
                        await testInfo.attach(targetArtifactNames.productionGraphRussian, {
                            body: productionGraphRussianScreenshot,
                            contentType: 'image/png'
                        })
                        await maximizeRussianProduction.click()
                        await productionToggle.click()
                    }

                    const shouldCapture =
                        (viewport.name === 'desktop' && locale === 'en' && theme === 'light') ||
                        (viewport.name === 'tablet' && locale === 'ru' && theme === 'dark') ||
                        (viewport.name === 'mobile' && locale === 'ru' && theme === 'light')
                    if (shouldCapture) {
                        await expectMmoommCanvasPainted(page, canvas)
                        const screenshotName = `target-mmoomm-runtime-${locale}-${theme}-${viewport.name}-${targetRunSuffix}.png`
                        const screenshot = await page.screenshot({ fullPage: true })
                        await writeSuiteRunArtifactFile(suiteRunId, screenshotName, screenshot)
                        await testInfo.attach(screenshotName, { body: screenshot, contentType: 'image/png' })
                        runtimeVariantScreenshots.push(screenshotName)
                    }
                }
            }
        }

        const targetEvidence = Buffer.from(
            `${JSON.stringify(
                {
                    schemaVersion: 1,
                    sourceRunId: suiteRunId,
                    targetRunId: runManifest.runId,
                    archiveSha256: source.archiveSha256,
                    archiveByteLength: source.archiveByteLength,
                    applicationsImported: importedApplicationIds.size,
                    metahubsRestored: product.catalog.sources.length,
                    publicationLinksRestored: importedGraphLinks.publicationLinks,
                    applicationLinksRestored: importedGraphLinks.applicationLinks,
                    metahubRestoreMappings: Object.keys(metahubSourceMappings.sources).length,
                    mmoommRestoreMapSizes: {
                        entityIds: Object.keys(mmoommRestoreMappings.entityIds).length,
                        playCanvasProjectIds: Object.keys(mmoommRestoreMappings.playCanvasProjectIds).length,
                        playCanvasSceneIds: Object.keys(mmoommRestoreMappings.playCanvasSceneIds).length,
                        runtimeManifestChecksums: Object.keys(mmoommRestoreMappings.runtimeManifestChecksums).length
                    },
                    mmoommMappedRuntimeManifests: mappedRuntimeManifests.length,
                    mmoommApplicationOwnedPlayCanvasLayouts: {
                        global: layoutRestoreEvidence.globalLayouts,
                        scoped: layoutRestoreEvidence.scopedLayouts,
                        sourceScopeEntityIds: layoutRestoreEvidence.mappedScopedSourceIds
                    },
                    mmoommApplicationId: importedMmoommId,
                    ringoApplicationId: importedRingoId,
                    selectedRuntimeDataTransfer: preferenceImportReceiptEvidence,
                    sharedConversationMessages: 2,
                    sharedConversationAttachments: 1,
                    idempotentStructurePlacement: structurePlacementPersistence,
                    productionGraph: {
                        stepCount: savedProductionSteps.length,
                        dependencyEdgeCount: 1,
                        assumptionsVersion: productionAssumptionsVersion,
                        statusAfterRuntimeReload: 'completed',
                        deliveredInventory: productionInventory
                    },
                    logistics: logisticsProof,
                    marketOrderBook: marketOrderProof,
                    missionSystemEvent: {
                        type: missionSystemEventProof?.event.type,
                        locale: 'en',
                        readOnly: true
                    },
                    organizationSystemEvent: {
                        type: organizationSystemEventProof?.event.type,
                        locale: 'ru',
                        readOnly: true
                    },
                    ringoAttachmentDownload: {
                        fileName: ringoAttachment.fileName,
                        byteSize: attachmentDownloadProof.byteSize,
                        sha256: attachmentDownloadProof.sha256
                    },
                    screenshots: [
                        targetArtifactNames.importSuccess,
                        targetArtifactNames.dataTransferPreview,
                        targetArtifactNames.ringoStandalone,
                        targetArtifactNames.missionEvent,
                        targetArtifactNames.organizationEvent,
                        targetArtifactNames.mmoommRuntime,
                        targetArtifactNames.ringoRoundtrip,
                        targetArtifactNames.marketOrderbook,
                        targetArtifactNames.marketOrderbookActiveTablet,
                        targetArtifactNames.marketOrderbookActiveMobile,
                        targetArtifactNames.marketOrderbookDesktop,
                        targetArtifactNames.marketOrderbookTablet,
                        targetArtifactNames.marketOrderbookMobile,
                        targetArtifactNames.productionGraph,
                        targetArtifactNames.productionGraphRussian,
                        ...runtimeVariantScreenshots
                    ]
                },
                null,
                2
            )}\n`,
            'utf8'
        )
        await writeSuiteRunArtifactFile(suiteRunId, targetArtifactNames.targetRun, targetEvidence)
        await testInfo.attach('mmoomm-mvp-plus-suite-target-run.json', {
            body: targetEvidence,
            contentType: 'application/json'
        })
    } finally {
        await disposeApiContext(api)
    }
})
