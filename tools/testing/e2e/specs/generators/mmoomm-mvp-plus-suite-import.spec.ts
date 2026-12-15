import { createHash } from 'node:crypto'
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
    listApplicationLayouts
} from '../../support/backend/api-session.mjs'
import { createBootstrapApiContext, disposeBootstrapApiContext } from '../../support/backend/bootstrap.mjs'
import { withE2eDatabaseClient } from '../../support/backend/e2eDatabase.mjs'
import { recordCreatedGlobalUser } from '../../support/backend/run-manifest.mjs'
import { applyBrowserPreferences } from '../../support/browser/preferences'
import { createLoggedInBrowserContext } from '../../support/browser/auth'
import { expectNoPageHorizontalOverflow } from '../../support/browser/runtimeUx'
import { createRingoAttachmentFixture, saveAndHashRingoAttachmentDownload } from '../../support/ringoAttachmentProof'
import { loadSuiteRunArchiveArtifact, writeSuiteRunArtifactFile } from '../../support/mmoomm-mvp-plus-suite/artifacts'
import { loadMmoommMvpPlusSuiteCatalog } from '../../support/mmoomm-mvp-plus-suite/productCatalog'
import { apiGet } from '../../support/mmoomm-app-export/shared'
import { expectEconomyArrivalViaApi, fetchEconomySummaryViaApi, tradeViaApi } from '../../support/mmoommEconomyProof'
import {
    expectMiningBeltVisible,
    fetchMiningStateViaApi,
    fireViaUi,
    flyMiningShipToPoint,
    getMiningCanvas,
    getMiningRuntimeControls,
    selectAsteroidViaClick
} from '../../support/mmoommMiningProof'
import { expectMmoommCanvasPainted, expectMmoommRuntimeNoTechnicalLeakage } from '../../support/mmoommRuntimeProof.canvas'
import {
    ensureMmoommShipControlLease,
    expectMmoommShipControlLeaseActive,
    expectMmoommShipControlLeaseRevoked
} from '../../support/mmoommRuntimeProof'
import { executeMmoommRuntimeCommand, type MmoommRuntimeCommandApiSession } from '../../support/mmoommRuntimeCommandProof'
import { completeMmoommFirstFlight } from '../../support/mmoommFirstFlight'
import { expectMmoommSecondClientAndReconnect } from '../../support/mmoommRuntimeProof.multiplayer'
import { openMmoommSpaceSection } from '../../support/mmoommRuntimeProof.navigation'
import { buildExecutionRunId } from '../../support/runIdentity'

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
        let sourceScopeEntityId: string | null = null
        if (scopeEntityId) {
            scopedLayouts += 1
            sourceScopeEntityId = requireUniqueSourceForTarget(
                restoreMappings.entityIds,
                scopeEntityId,
                `Restored PlayCanvas layout ${layoutId} scopeEntityId`
            )
            mappedScopedSourceIds.push(sourceScopeEntityId)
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
        const matchingSourceWidget = matchingManifest.sourceWidgets.find(
            (sourceWidget) => sourceWidget.widgetId === widgetId && sourceWidget.scopeEntityId === sourceScopeEntityId
        )
        if (!matchingSourceWidget) {
            throw new Error(`Restored PlayCanvas layout ${layoutId} does not use a resolved target source widget`)
        }
    }

    expect(globalLayouts, 'The imported MMOOMM application must retain its global full-window PlayCanvas layout').toBeGreaterThan(0)
    expect(scopedLayouts, 'The imported MMOOMM application must retain scoped PlayCanvas layouts').toBeGreaterThan(0)
    if (!globalWidgetId) throw new Error('The imported MMOOMM application is missing its global PlayCanvas runtime widget')
    return { globalLayouts, scopedLayouts, mappedScopedSourceIds, globalWidgetId }
}

const loadImportedApplicationIdsBySourceId = async (
    api: Parameters<typeof apiGet>[0],
    expectedSourceApplicationIds: readonly string[]
): Promise<Map<string, string>> => {
    const response = await apiGet(api, '/api/v1/applications?limit=100&offset=0&sortBy=name&sortOrder=asc')
    expect(response.ok).toBe(true)
    const payload = (await response.json()) as {
        items?: Array<{ id?: unknown; name?: VersionedLocalizedContent<string> | null }>
        total?: unknown
    }
    expect(payload.total).toBe(expectedSourceApplicationIds.length)
    expect(payload.items).toHaveLength(expectedSourceApplicationIds.length)

    const expectedSourceIdSet = new Set(expectedSourceApplicationIds)
    const importedApplicationIds = new Map<string, string>()
    for (const item of payload.items ?? []) {
        const sourceApplicationId = resolveLocalizedContent(item.name, 'en')
        if (typeof item.id !== 'string' || !sourceApplicationId || !expectedSourceIdSet.has(sourceApplicationId)) {
            throw new Error('Imported application inventory contains an unexpected application identity')
        }
        if (importedApplicationIds.has(sourceApplicationId)) {
            throw new Error(`Imported application inventory contains duplicate source ID ${sourceApplicationId}`)
        }
        importedApplicationIds.set(sourceApplicationId, item.id)
    }

    expect(importedApplicationIds.size).toBe(expectedSourceApplicationIds.length)
    return importedApplicationIds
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
        ringoStandalone: `target-ringo-standalone-${targetRunSuffix}.png`,
        missionEvent: `target-mission-system-event-en-${targetRunSuffix}.png`,
        organizationEvent: `target-organization-system-event-ru-${targetRunSuffix}.png`,
        mmoommRuntime: `target-mmoomm-runtime-${targetRunSuffix}.png`,
        ringoRoundtrip: `target-ringo-roundtrip-${targetRunSuffix}.png`,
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
    expect(source.evidence.applications.map(({ key }) => key)).toContain('mmoomm-full-window')
    expect(source.evidence.applications.map(({ key }) => key)).toContain('ringo-standalone')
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
    const api = await createLoggedInApiContext({ email: runManifest.testUser.email, password: runManifest.testUser.password })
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
    try {
        await page.goto('/applications/suite-archive-import')
        await expect(page.getByRole('heading', { name: 'Import a clean application suite' })).toBeVisible()
        await page.getByLabel('Suite archive ZIP file').setInputFiles(source.archivePath)
        await page.getByRole('button', { name: 'Inspect archive' }).click()
        await expect(page.getByText(new RegExp(`${product.catalog.applications.length} applications`))).toBeVisible({ timeout: 120_000 })
        await expect(page.getByText(new RegExp(`${product.catalog.sources.length} metahubs`))).toBeVisible()

        await page.getByRole('button', { name: 'Preview clean suite import' }).click()
        await expect(page.getByText(/preview covers all .* archived applications .* applied together as one suite/i)).toBeVisible({
            timeout: 120_000
        })
        await expect(page.getByText(new RegExp(`${product.catalog.applications.length} applications,`))).toBeVisible()
        await expect(page.getByText(new RegExp(`${product.catalog.sources.length} metahubs,`))).toBeVisible()
        await expect(page.getByText(/Ringo provider links: 1/)).toBeVisible()

        await page.getByRole('button', { name: 'Import all applications' }).click()
        const confirmation = page.getByRole('dialog', { name: 'Confirm suite import' })
        await expect(confirmation).toBeVisible()
        const importResponsePromise = page.waitForResponse(
            (response) => response.request().method() === 'POST' && response.url().includes('/suite-archive/import/'),
            { timeout: 1_200_000 }
        )
        await confirmation.getByRole('button', { name: 'Confirm and import' }).click()
        const importResponse = await importResponsePromise
        expect(importResponse.status()).toBe(200)
        const importSuccess = page.getByRole('status').filter({
            hasText: new RegExp(
                `Imported ${product.catalog.applications.length} applications and restored ${product.catalog.sources.length} metahubs as a suite\\.`
            )
        })
        await expect(importSuccess).toBeVisible({ timeout: 1_200_000 })

        const importedApplicationIds = await loadImportedApplicationIdsBySourceId(
            api,
            source.evidence.applications.map(({ applicationId }) => applicationId)
        )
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

        await page.goto(`/a/${importedMmoommId}?locale=en&themeVariant=dark`)
        const runtime = page.locator('[data-playcanvas-runtime]')
        const canvas = runtime.locator('canvas')
        const gameUi = page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui')
        await expect(runtime, 'The imported application must launch the full-window PlayCanvas renderer').toBeVisible({ timeout: 180_000 })
        await expect(
            page.locator('[class^="Mui"], [class*=" Mui"]'),
            'The imported MMOOMM runtime must not render the retired MUI shell'
        ).toHaveCount(0)
        await expect(canvas).toHaveCount(1)
        await expectMmoommCanvasPainted(page, canvas)
        await expect(gameUi).toBeVisible({ timeout: 180_000 })
        await completeMmoommFirstFlight(page, 'Imported MMOOMM full-window runtime')
        await expect(gameUi.getByText('Realtime connected', { exact: true })).toBeVisible({ timeout: 180_000 })
        await expect(canvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: 180_000 })
        await expect
            .poll(
                async () =>
                    canvas.evaluate((element) => {
                        const runtimeCanvas = element as HTMLCanvasElement
                        const shipScreenX = Number(runtimeCanvas.dataset.shipScreenX)
                        const shipScreenY = Number(runtimeCanvas.dataset.shipScreenY)
                        const cameraDistance = Number(runtimeCanvas.dataset.cameraDistance)
                        return (
                            Number.isFinite(shipScreenX) &&
                            Number.isFinite(shipScreenY) &&
                            Number.isFinite(cameraDistance) &&
                            shipScreenX > 1 &&
                            shipScreenX < runtimeCanvas.width - 1 &&
                            shipScreenY > 1 &&
                            shipScreenY < runtimeCanvas.height - 1
                        )
                    }),
                { timeout: 90_000, message: 'The imported player ship and follow camera must project inside the PlayCanvas viewport' }
            )
            .toBe(true)
        const firstFlightScreenshot = await page.screenshot({ fullPage: true })
        await testInfo.attach('mmoomm-imported-runtime-visible-ship.png', {
            body: firstFlightScreenshot,
            contentType: 'image/png'
        })

        const runtimeWidgetId = layoutRestoreEvidence.globalWidgetId
        const primaryJourneyLabel = 'Imported MMOOMM primary journey'
        const moveToTarget = gameUi.getByRole('button', { name: 'Move to target', exact: true })
        const stopMovement = gameUi.getByRole('button', { name: 'Stop', exact: true })
        const realtimeStatus = gameUi.getByText(/^(?:Realtime connected|Realtime restored|Realtime reconnecting|Realtime disconnected)$/u)
        await ensureMmoommShipControlLease(page, gameUi, primaryJourneyLabel)
        await expectMmoommShipControlLeaseActive(page, gameUi, primaryJourneyLabel)

        const initialEconomy = await fetchEconomySummaryViaApi(api, importedMmoommId)
        expect(initialEconomy.status, `${primaryJourneyLabel}: economy snapshot before flight`).toBe(200)
        if (!initialEconomy.payload) throw new Error(`${primaryJourneyLabel}: economy snapshot is missing`)
        let stationEconomy = initialEconomy.payload
        if (!stationEconomy.atStation) {
            await moveToTarget.click()
            await expect(canvas).toHaveAttribute('data-last-intent-kind', 'move_to_object', { timeout: 15_000 })
            stationEconomy = await expectEconomyArrivalViaApi(api, importedMmoommId, {
                timeoutMs: 240_000,
                label: `${primaryJourneyLabel}: visible station flight`
            })
            await stopMovement.click()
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

        const productionRunJobId = generateUuidV7()
        const productionRunReserve = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.production.reserve',
            {
                productionStateId,
                facilityId: productionFacilityId,
                worldId: productionWorldId,
                expectedRevision: productionRevision,
                jobId: productionRunJobId,
                plan: {
                    steps: [{ stepId: 'smelt-ore-run-step', recipeId: 'smelt-ore', batches: 5, dependsOnStepIds: [] }]
                }
            }
        )
        expect(productionRunReserve.status).toBe('reserved')
        productionRevision = requireNumber(productionRunReserve.revision, 'Production run reserve revision')
        const productionStart = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.production.start', {
            productionStateId,
            facilityId: productionFacilityId,
            worldId: productionWorldId,
            expectedRevision: productionRevision,
            jobId: productionRunJobId
        })
        expect(productionStart.status).toBe('running')

        const remoteFactorySnapshot = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.remote-factory.snapshot'
        )
        expect(remoteFactorySnapshot.kind).toBe('snapshot')
        const remoteFactorySites = requireRecordArray(remoteFactorySnapshot.sites, 'Remote factory sites')
        const remoteFactorySite = remoteFactorySites.find((site) => site.available === true)
        if (!remoteFactorySite) throw new Error(`${primaryJourneyLabel}: no remote-factory site is currently available`)
        const remoteFactorySiteId = requireUuidV7(remoteFactorySite.siteId, 'Remote factory siteId')
        const remoteFactoryInitialize = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.remote-factory.initialize',
            { siteId: remoteFactorySiteId }
        )
        const remoteFactory = requireRecord(remoteFactoryInitialize.factory, 'Remote factory initialization result')
        requireUuidV7(remoteFactory.factoryId, 'Remote factory factoryId')
        expect(remoteFactory.siteId).toBe(remoteFactorySiteId)

        const logisticsSnapshot = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.logistics.snapshot')
        expect(logisticsSnapshot.kind).toBe('snapshot')
        const logisticsDestinations = requireRecordArray(logisticsSnapshot.destinations, 'Logistics destinations')
        const logisticsInventory = requireRecordArray(logisticsSnapshot.inventory, 'Logistics inventory')
        const logisticsCarrier = requireRecord(logisticsSnapshot.carrier, 'Logistics carrier')
        const logisticsCapacity = requireNumber(logisticsCarrier.capacityUnits, 'Logistics carrier capacity')
        const logisticsDestination = logisticsDestinations[0]
        const logisticsLine = logisticsInventory.find(
            (line) =>
                requireNumber(line.quantity, 'Logistics inventory quantity') >= 1 &&
                requireNumber(line.capacityUnitsPerUnit, 'Logistics inventory capacityUnitsPerUnit') <= logisticsCapacity
        )
        if (!logisticsDestination || !logisticsLine)
            throw new Error(`${primaryJourneyLabel}: no affordable logistics reservation is available`)
        const logisticsOperationId = generateUuidV7()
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
                    cargo: [
                        {
                            itemId: requireString(logisticsLine.itemId, 'Logistics itemId'),
                            unitId: requireString(logisticsLine.unitId, 'Logistics unitId'),
                            quantity: 1
                        }
                    ]
                }
            },
            logisticsOperationId
        )
        expect(logisticsReserve.kind).toBe('updated')
        expect(logisticsReserve.status).toBe('reserved')
        expect(logisticsReserve.shipmentId).toBe(logisticsOperationId)
        const logisticsCancel = await executeRequiredRuntimeCommand(api, importedMmoommId, runtimeWidgetId, 'mmoomm.logistics.update', {
            expectedRevision: requireNumber(logisticsReserve.revision, 'Logistics reserve revision'),
            change: { type: 'cancel', shipmentId: requireUuidV7(logisticsReserve.shipmentId, 'Logistics shipmentId') }
        })
        expect(logisticsCancel.status).toBe('cancelled')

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
        const hazardResult = await executeRequiredRuntimeCommand(
            api,
            importedMmoommId,
            runtimeWidgetId,
            'mmoomm.ship-integrity.trigger-hazard',
            { expectedRevision: requireNumber(integrityBefore.revision, 'Ship integrity revision') }
        )
        expect(hazardResult.kind).toBe('hazard-triggered')
        let integrityAfter = requireRecord(hazardResult.snapshot, 'Ship integrity hazard snapshot')
        expect(requireNumber(integrityAfter.integrity, 'Ship integrity after hazard')).toBeLessThan(
            requireNumber(integrityBefore.integrity, 'Ship integrity before hazard')
        )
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
        await flyMiningShipToPoint(page, miningAsteroid.position, `${primaryJourneyLabel}: fly to asteroid`)
        await selectAsteroidViaClick(page, miningAsteroid.code, `${primaryJourneyLabel}: select asteroid`)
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
        await expect(
            gameUi.getByRole('button', { name: /^(Take ship control|Взять управление кораблём)$/u }),
            `${primaryJourneyLabel}: gate handoff must revoke the source-world ship-control lease before destination reacquisition`
        ).toBeEnabled({ timeout: 120_000 })
        await ensureMmoommShipControlLease(page, gameUi, `${primaryJourneyLabel}: destination control`)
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
            await expect(contenderTakeControl).toBeEnabled()
            await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: owner retains the control lease`)
            await contenderTakeControl.click()
            await expect(contenderWidget.getByText('Could not acquire ship control. Try again.', { exact: true })).toBeVisible({
                timeout: 30_000
            })
            await expect(contenderWidget.getByRole('button', { name: 'Move to target', exact: true })).toBeDisabled()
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
        await expectMmoommShipControlLeaseRevoked(page, gameUi, `${primaryJourneyLabel}: return gate lease handoff`)
        await ensureMmoommShipControlLease(page, gameUi, `${primaryJourneyLabel}: return Sol control`)
        await expectMmoommShipControlLeaseActive(page, gameUi, `${primaryJourneyLabel}: return Sol control`)

        if (!secondaryCredentials) throw new Error('MMOOMM second client credentials were not created')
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
                    await expect(page.locator('.playcanvasApplicationRuntime'), `${label}: selected theme`).toHaveAttribute(
                        'data-theme',
                        theme
                    )
                    await expect(gameUi, `${label}: product interface`).toBeVisible({ timeout: 180_000 })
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
                    sharedConversationMessages: 2,
                    sharedConversationAttachments: 1,
                    idempotentStructurePlacement: structurePlacementPersistence,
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
                        targetArtifactNames.ringoStandalone,
                        targetArtifactNames.missionEvent,
                        targetArtifactNames.organizationEvent,
                        targetArtifactNames.mmoommRuntime,
                        targetArtifactNames.ringoRoundtrip,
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
