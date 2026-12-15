import { readFile } from 'node:fs/promises'
import type { Locator, Page, Response } from '@playwright/test'
import { createLocalizedContent } from '@universo-react/utils'
import { expect, test } from '../../fixtures/test'
import { expectNoPageHorizontalOverflow } from '../../support/browser/runtimeUx'
import { waitForSettledMutationResponse } from '../../support/browser/network'
import {
    createApplication,
    createLoggedInApiContext,
    createMetahub,
    createPublication,
    disposeApiContext,
    getApplication,
    getConnector,
    listConnectorPublicationLinks,
    sendWithCsrf
} from '../../support/backend/api-session.mjs'
import { recordCreatedApplication, recordCreatedMetahub, recordCreatedPublication } from '../../support/backend/run-manifest.mjs'
import {
    buildEntityMenuItemSelector,
    buildEntityMenuTriggerSelector,
    buildEntitySelectionOptionSelector,
    entityDialogSelectors,
    entitySelectionSelectors,
    toolbarSelectors
} from '../../support/selectors/contracts'
import {
    SELF_HOSTED_APP_CANONICAL_METAHUB,
    SELF_HOSTED_APP_FIXTURE_FILENAME,
    assertSelfHostedAppEnvelopeContract
} from '../../support/selfHostedAppFixtureContract.mjs'

type ConnectorRecord = {
    id?: string
    name?: unknown
    description?: unknown
}

type ConnectorLinkListResponse = {
    items?: Array<{
        id?: string
        publicationId?: string
    }>
}

async function loadSelfHostedAppSnapshotEnvelope() {
    const fixturePath = `${process.cwd()}/tools/fixtures/${SELF_HOSTED_APP_FIXTURE_FILENAME}`
    const raw = await readFile(fixturePath, 'utf8')
    const envelope = JSON.parse(raw) as {
        metahub?: {
            name?: {
                _primary?: string
                locales?: Record<string, { content?: string }>
            }
        }
        snapshot?: {
            entities?: Record<string, { kind?: string; codename?: string }>
        }
    }

    const metahubName = envelope.metahub?.name?.locales?.en?.content ?? ''
    if (metahubName !== SELF_HOSTED_APP_CANONICAL_METAHUB.name.en) {
        throw new Error(`Unexpected self-hosted app fixture name: ${metahubName || '<missing>'}`)
    }
    assertSelfHostedAppEnvelopeContract(envelope)

    return { fixturePath, envelope }
}

async function parseJsonResponse<T>(response: Response, label: string): Promise<T> {
    const bodyText = await response.text()

    if (!response.ok()) {
        throw new Error(`${label} failed with ${response.status()} ${response.statusText()}: ${bodyText}`)
    }

    return JSON.parse(bodyText) as T
}

function extractLocalizedText(value: unknown): string | null {
    if (typeof value === 'string') {
        return value
    }

    if (!value || typeof value !== 'object') {
        return null
    }

    const primaryLocale = '_primary' in value && typeof value._primary === 'string' ? value._primary : null
    const locales = 'locales' in value && value.locales && typeof value.locales === 'object' ? value.locales : null
    const primaryEntry =
        primaryLocale && locales && primaryLocale in locales && locales[primaryLocale] && typeof locales[primaryLocale] === 'object'
            ? locales[primaryLocale]
            : null

    return primaryEntry && 'content' in primaryEntry && typeof primaryEntry.content === 'string' ? primaryEntry.content : null
}

async function fillConnectorGeneralFields(dialog: Locator, values: { name: string; description: string }) {
    await dialog.getByLabel('Name').first().fill(values.name)
    await dialog.getByLabel('Description').first().fill(values.description)
}

async function waitForConnectorById(api: Awaited<ReturnType<typeof createLoggedInApiContext>>, applicationId: string, connectorId: string) {
    let connector: ConnectorRecord | null = null

    await expect
        .poll(async () => {
            connector = (await getConnector(api, applicationId, connectorId)) as ConnectorRecord
            return typeof connector?.id === 'string'
        })
        .toBe(true)

    if (!connector?.id) {
        throw new Error(`Connector ${connectorId} did not become available in application ${applicationId}`)
    }

    return connector
}

async function waitForConnectorPublicationLink(
    api: Awaited<ReturnType<typeof createLoggedInApiContext>>,
    applicationId: string,
    connectorId: string,
    publicationId: string
) {
    let payload: ConnectorLinkListResponse | null = null

    await expect
        .poll(async () => {
            payload = (await listConnectorPublicationLinks(api, applicationId, connectorId)) as ConnectorLinkListResponse
            return (payload?.items ?? []).some((item) => item.publicationId === publicationId)
        })
        .toBe(true)

    const link = (payload?.items ?? []).find((item) => item.publicationId === publicationId)
    if (!link?.id) {
        throw new Error(`Connector ${connectorId} did not persist publication link ${publicationId}`)
    }

    return link
}

async function ensureConnectorRowVisible(page: Page, connectorId: string, expectedName: string) {
    const menuTrigger = page.getByTestId(buildEntityMenuTriggerSelector('connector', connectorId))

    await expect(menuTrigger).toBeVisible()
    await expect(page.getByText(expectedName)).toBeVisible()
}

test('@flow @combined an application can link multiple publication sources and preserve them when a connector is edited', async ({
    page,
    runManifest
}, testInfo) => {
    const api = await createLoggedInApiContext({
        email: runManifest.testUser.email,
        password: runManifest.testUser.password
    })

    const metahubName = `E2E ${runManifest.runId} connector metahub`
    const metahubCodename = `${runManifest.runId}-connector-metahub`
    const publicationName = `E2E ${runManifest.runId} connector publication`
    const applicationName = `E2E ${runManifest.runId} connector app`
    const connectorName = `E2E ${runManifest.runId} connector`
    const connectorDescription = `Created from browser flow ${runManifest.runId}`
    const updatedConnectorName = `E2E ${runManifest.runId} connector updated`
    const updatedConnectorDescription = `Updated from browser flow ${runManifest.runId}`

    try {
        const metahub = await createMetahub(api, {
            name: { en: metahubName },
            namePrimaryLocale: 'en',
            codename: createLocalizedContent('en', metahubCodename)
        })

        if (!metahub?.id) {
            throw new Error('Metahub creation did not return an id for connector coverage')
        }

        await recordCreatedMetahub({
            id: metahub.id,
            name: metahubName,
            codename: metahubCodename
        })

        const publication = await createPublication(api, metahub.id, {
            name: { en: publicationName },
            namePrimaryLocale: 'en',
            autoCreateApplication: false
        })

        if (!publication?.id) {
            throw new Error('Publication creation did not return an id for connector coverage')
        }

        await recordCreatedPublication({
            id: publication.id,
            metahubId: metahub.id,
            schemaName: publication.schemaName
        })

        const application = await createApplication(api, {
            name: { en: applicationName },
            namePrimaryLocale: 'en',
            isPublic: false
        })

        if (!application?.id) {
            throw new Error('Application creation did not return an id for connector coverage')
        }

        await recordCreatedApplication({
            id: application.id
        })

        await page.goto(`/a/${application.id}/admin/connectors`)
        await expect(page.getByRole('heading', { name: 'Connectors' })).toBeVisible()

        const createButton = page.getByTestId(toolbarSelectors.primaryAction)
        await expect(createButton).toBeEnabled()
        await createButton.click()

        const createDialog = page.getByRole('dialog', { name: 'Create Connector' })
        await expect(createDialog).toBeVisible()

        await fillConnectorGeneralFields(createDialog, {
            name: connectorName,
            description: connectorDescription
        })

        const submitButton = createDialog.getByTestId(entityDialogSelectors.submitButton)
        await expect(submitButton).toBeDisabled()

        await createDialog.getByRole('tab', { name: 'Metahubs' }).click()
        await expect(createDialog.getByTestId(entitySelectionSelectors.addButton)).toBeVisible()
        await createDialog.getByTestId(entitySelectionSelectors.addButton).click()

        const pickerDialog = page.getByRole('dialog', { name: 'Select Metahub' })
        await expect(pickerDialog).toBeVisible()
        await pickerDialog.getByTestId(buildEntitySelectionOptionSelector(publication.id)).click()
        await pickerDialog.getByTestId(entitySelectionSelectors.confirmButton).click()

        await expect(pickerDialog).toHaveCount(0)
        await expect(createDialog.getByText(metahubName)).toBeVisible()
        await expect(submitButton).toBeEnabled()

        const createRequest = waitForSettledMutationResponse(
            page,
            (response) =>
                response.request().method() === 'POST' && response.url().endsWith(`/api/v1/applications/${application.id}/connectors`),
            { label: 'Creating connector' }
        )

        await submitButton.click()

        const createResponse = await createRequest
        const createdConnector = await parseJsonResponse<{ id?: string }>(createResponse, 'Creating connector')
        if (!createdConnector.id) {
            throw new Error('Create connector response did not contain an id')
        }

        await ensureConnectorRowVisible(page, createdConnector.id, connectorName)

        const persistedConnector = await waitForConnectorById(api, application.id, createdConnector.id)
        expect(extractLocalizedText(persistedConnector.name)).toBe(connectorName)
        expect(extractLocalizedText(persistedConnector.description)).toBe(connectorDescription)

        const publicationLink = await waitForConnectorPublicationLink(api, application.id, createdConnector.id, publication.id)
        expect(publicationLink.publicationId).toBe(publication.id)

        const secondMetahubName = `E2E ${runManifest.runId} second connector metahub`
        const secondMetahubCodename = `${runManifest.runId}-second-connector-metahub`
        const secondPublicationName = `E2E ${runManifest.runId} second connector publication`
        const secondConnectorName = `E2E ${runManifest.runId} second connector`
        const secondConnectorDescription = `Second browser source ${runManifest.runId}`

        const secondMetahub = await createMetahub(api, {
            name: { en: secondMetahubName },
            namePrimaryLocale: 'en',
            codename: createLocalizedContent('en', secondMetahubCodename)
        })

        if (!secondMetahub?.id) {
            throw new Error('Second metahub creation did not return an id for multiple connector coverage')
        }

        await recordCreatedMetahub({
            id: secondMetahub.id,
            name: secondMetahubName,
            codename: secondMetahubCodename
        })

        const secondPublication = await createPublication(api, secondMetahub.id, {
            name: { en: secondPublicationName },
            namePrimaryLocale: 'en',
            autoCreateApplication: false
        })

        if (!secondPublication?.id) {
            throw new Error('Second publication creation did not return an id for multiple connector coverage')
        }

        await recordCreatedPublication({
            id: secondPublication.id,
            metahubId: secondMetahub.id,
            schemaName: secondPublication.schemaName
        })

        await page.reload()
        await expect(page.getByRole('heading', { name: 'Connectors' })).toBeVisible()
        await expect(createButton).toBeEnabled()
        await createButton.click()

        const secondCreateDialog = page.getByRole('dialog', { name: 'Create Connector' })
        await expect(secondCreateDialog).toBeVisible()
        await fillConnectorGeneralFields(secondCreateDialog, {
            name: secondConnectorName,
            description: secondConnectorDescription
        })

        await secondCreateDialog.getByRole('tab', { name: 'Metahubs' }).click()
        await secondCreateDialog.getByTestId(entitySelectionSelectors.addButton).click()

        const secondPickerDialog = page.getByRole('dialog', { name: 'Select Metahub' })
        await expect(secondPickerDialog).toBeVisible()
        await secondPickerDialog.getByTestId(buildEntitySelectionOptionSelector(secondPublication.id)).click()
        await secondPickerDialog.getByTestId(entitySelectionSelectors.confirmButton).click()
        await expect(secondCreateDialog.getByText(secondMetahubName)).toBeVisible()

        const secondCreateRequest = waitForSettledMutationResponse(
            page,
            (response) =>
                response.request().method() === 'POST' && response.url().endsWith(`/api/v1/applications/${application.id}/connectors`),
            { label: 'Creating a second application source' }
        )
        await secondCreateDialog.getByTestId(entityDialogSelectors.submitButton).click()

        const secondCreateResponse = await secondCreateRequest
        const secondCreatedConnector = await parseJsonResponse<{ id?: string }>(secondCreateResponse, 'Creating second connector')
        if (!secondCreatedConnector.id) {
            throw new Error('Second connector response did not contain an id')
        }

        await ensureConnectorRowVisible(page, secondCreatedConnector.id, secondConnectorName)
        const secondPublicationLink = await waitForConnectorPublicationLink(
            api,
            application.id,
            secondCreatedConnector.id,
            secondPublication.id
        )
        expect(secondPublicationLink.publicationId).toBe(secondPublication.id)

        await page.screenshot({ path: testInfo.outputPath('connector-multiple-publication-sources.png'), fullPage: true })
        const initialViewport = page.viewportSize()
        for (const viewport of [
            { width: 1920, height: 1080 },
            { width: 768, height: 1024 },
            { width: 390, height: 844 }
        ]) {
            await page.setViewportSize(viewport)
            await expectNoPageHorizontalOverflow(page, `Application connector list at ${viewport.width}px`)
        }
        if (initialViewport) {
            await page.setViewportSize(initialViewport)
        }

        await page.getByTestId(buildEntityMenuTriggerSelector('connector', createdConnector.id)).click()
        await page.getByTestId(buildEntityMenuItemSelector('connector', 'edit', createdConnector.id)).click()

        const editDialog = page.getByRole('dialog', { name: 'Edit Connector' })
        await expect(editDialog).toBeVisible()
        await fillConnectorGeneralFields(editDialog, {
            name: updatedConnectorName,
            description: updatedConnectorDescription
        })

        await editDialog.getByRole('tab', { name: 'Metahubs' }).click()
        await expect(editDialog.getByText(metahubName)).toBeVisible()

        const updateRequest = waitForSettledMutationResponse(
            page,
            (response) =>
                response.request().method() === 'PATCH' &&
                response.url().endsWith(`/api/v1/applications/${application.id}/connectors/${createdConnector.id}`),
            { label: 'Updating connector' }
        )

        await editDialog.getByRole('tab', { name: 'General' }).click()
        await editDialog.getByTestId(entityDialogSelectors.submitButton).click()

        const updateResponse = await updateRequest
        expect(updateResponse.ok()).toBe(true)
        await expect(editDialog).toHaveCount(0)
        await expect(page.getByText(updatedConnectorName)).toBeVisible()

        await expect
            .poll(async () => {
                const connector = await getConnector(api, application.id, createdConnector.id)
                return {
                    name: extractLocalizedText(connector?.name),
                    description: extractLocalizedText(connector?.description)
                }
            })
            .toEqual({
                name: updatedConnectorName,
                description: updatedConnectorDescription
            })

        const persistedLinks = (await listConnectorPublicationLinks(api, application.id, createdConnector.id)) as ConnectorLinkListResponse
        expect((persistedLinks.items ?? []).map((item) => item.publicationId)).toEqual([publication.id])
    } finally {
        await disposeApiContext(api)
    }
})

test('@flow imported snapshot publication creates schema on first connector attempt', async ({ page, runManifest }) => {
    test.setTimeout(180_000)

    const api = await createLoggedInApiContext({
        email: runManifest.testUser.email,
        password: runManifest.testUser.password
    })

    try {
        const { envelope } = await loadSelfHostedAppSnapshotEnvelope()
        const importResponse = await sendWithCsrf(api, 'POST', '/api/v1/metahubs/import', envelope)

        if (!importResponse.ok) {
            const bodyText = await importResponse.text()
            throw new Error(`Snapshot import failed with ${importResponse.status} ${importResponse.statusText}: ${bodyText}`)
        }

        const importBody = await importResponse.json()
        const importedMetahubId = importBody?.metahub?.id
        const importedPublicationId = importBody?.publication?.id
        const importedVersionId = importBody?.version?.id

        if (typeof importedMetahubId !== 'string' || typeof importedPublicationId !== 'string' || typeof importedVersionId !== 'string') {
            throw new Error(`Snapshot import response did not include metahub/publication/version ids: ${JSON.stringify(importBody)}`)
        }

        const importedMetahubName =
            envelope?.metahub?.name?._primary && envelope?.metahub?.name?.locales?.[envelope.metahub.name._primary]?.content
                ? envelope.metahub.name.locales[envelope.metahub.name._primary]?.content
                : 'Imported metahub'

        await recordCreatedMetahub({
            id: importedMetahubId,
            name: importedMetahubName,
            codename: 'imported-self-hosted-fixture'
        })
        await recordCreatedPublication({
            id: importedPublicationId,
            metahubId: importedMetahubId,
            schemaName: null
        })

        const applicationName = `E2E ${runManifest.runId} imported schema app`
        const connectorName = `E2E ${runManifest.runId} imported connector`

        const application = await createApplication(api, {
            name: { en: applicationName },
            namePrimaryLocale: 'en',
            isPublic: false
        })

        if (!application?.id) {
            throw new Error('Application creation did not return an id for imported snapshot connector flow')
        }

        await recordCreatedApplication({
            id: application.id
        })

        await page.goto(`/a/${application.id}/admin/connectors`)
        await expect(page.getByRole('heading', { name: 'Connectors' })).toBeVisible()

        const createButton = page.getByTestId(toolbarSelectors.primaryAction)
        await createButton.click()

        const createDialog = page.getByRole('dialog', { name: 'Create Connector' })
        await expect(createDialog).toBeVisible()

        await fillConnectorGeneralFields(createDialog, {
            name: connectorName,
            description: `Imported snapshot connector ${runManifest.runId}`
        })

        await createDialog.getByRole('tab', { name: 'Metahubs' }).click()
        await createDialog.getByTestId(entitySelectionSelectors.addButton).click()

        const pickerDialog = page.getByRole('dialog', { name: 'Select Metahub' })
        await expect(pickerDialog).toBeVisible()
        await pickerDialog.getByTestId(buildEntitySelectionOptionSelector(importedPublicationId)).click()
        await pickerDialog.getByTestId(entitySelectionSelectors.confirmButton).click()

        await expect(pickerDialog).toHaveCount(0)
        await expect(createDialog.getByText(importedMetahubName)).toBeVisible()

        const createRequest = waitForSettledMutationResponse(
            page,
            (response) =>
                response.request().method() === 'POST' && response.url().endsWith(`/api/v1/applications/${application.id}/connectors`),
            { label: 'Creating imported connector' }
        )
        await createDialog.getByTestId(entityDialogSelectors.submitButton).click()

        const createResponse = await createRequest
        const createdConnector = await parseJsonResponse<{ id?: string }>(createResponse, 'Creating imported connector')
        if (!createdConnector.id) {
            throw new Error('Create connector response did not contain an id for imported snapshot flow')
        }

        await page.goto(`/a/${application.id}/admin/connector/${createdConnector.id}`)
        await expect(page.getByTestId('application-connector-board-schema-card')).toBeVisible()

        const diffResponsePromise = page.waitForResponse(
            (response) => response.request().method() === 'GET' && response.url().endsWith(`/api/v1/application/${application.id}/diff`)
        )
        await page.getByTestId('application-connector-board-sync-button').click()

        const diffResponse = await diffResponsePromise
        expect(diffResponse.status()).toBe(200)

        const diffDialog = page.getByRole('dialog', { name: 'Schema Changes' })
        await expect(diffDialog).toBeVisible()
        await expect(diffDialog.getByRole('heading', { name: /The following schema will be created/i })).toBeVisible()
        await expect(diffDialog.getByText('Workspaces', { exact: true })).toBeVisible()
        await diffDialog.getByLabel('Create application workspaces').check()
        await diffDialog
            .getByLabel('I understand that workspaces cannot be turned off after they are enabled for this application.')
            .check()

        const syncResponsePromise = waitForSettledMutationResponse(
            page,
            (response) => response.request().method() === 'POST' && response.url().endsWith(`/api/v1/application/${application.id}/sync`),
            { label: 'Syncing application schema', timeout: 120_000 }
        )
        await diffDialog.getByRole('button', { name: 'Create Schema' }).click()

        const syncResponse = await syncResponsePromise
        expect(syncResponse.status()).toBe(200)
        expect(syncResponse.request().postDataJSON()).toMatchObject({
            schemaOptions: {
                workspaceModeRequested: 'enabled',
                acknowledgeIrreversibleWorkspaceEnablement: true
            }
        })

        const syncBody = await syncResponse.json()
        expect(syncBody?.status).toBe('created')
        await expect(diffDialog).toHaveCount(0)

        await expect
            .poll(async () => {
                const refreshed = await getApplication(api, application.id)
                return refreshed?.schemaStatus ?? refreshed?.data?.schemaStatus ?? null
            })
            .toBe('synced')
        await expect
            .poll(async () => {
                const refreshed = await getApplication(api, application.id)
                return refreshed?.workspacesEnabled ?? refreshed?.data?.workspacesEnabled ?? false
            })
            .toBe(true)
    } finally {
        await disposeApiContext(api)
    }
})
