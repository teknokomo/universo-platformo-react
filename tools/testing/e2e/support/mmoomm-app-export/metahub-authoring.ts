import type { Locator, Page } from '@playwright/test'
import type { ObjectRuntimeMenuIcon } from '@universo-react/types'
import { buildVLC, createCodenameVLC } from '@universo-react/utils'
import { expect } from '../../fixtures/test'
import {
    createComponent,
    createRecord,
    deleteMetahub,
    getMetahubEntity,
    listFixedValues,
    listMetahubs,
    listObjectCollections,
    listOptionLists,
    listOptionValues,
    listValueGroups,
    updateMetahubEntityConfig,
    updateComponent
} from '../backend/api-session.mjs'
import { recordCreatedMetahub } from '../backend/run-manifest.mjs'
import { waitForSettledMutationResponse } from '../browser/network'
import { expectSemanticFieldControls } from '../browser/runtimeUx'
import { entityDialogSelectors, toolbarSelectors } from '../selectors/contracts'
import {
    AUTHORING_TIMEOUT_MS,
    apiGet,
    apiSend,
    parseJsonResponse,
    readRequestJson,
    fillLocalizedInlineField,
    localizedInput,
    readLocalizedContent,
    readCodenameText,
    escapeRegExp,
    projectInstanceCodenameForName,
    requireProjectInstanceByName,
    requirePlayCanvasProjectByName,
    setLayoutSwitchThroughBrowser
} from './shared'
import type { ApiContext, ApiSessionLike, CreatedEntityResponse, MetahubSummary } from './shared'
import type {
    AsteroidSeedRowDefinition,
    ConstantSetDefinition,
    ConstantValueDefinition,
    EconomyComponentDefinition,
    EconomyObjectDefinition,
    EconomyRecordAccessDefinition,
    EconomySeedRowDefinition,
    EnumerationDefinition,
    LedgerRegisterDefinition,
    LocalizedText,
    MiningObjectDefinition,
    ObjectCollectionDefinition,
    OperationBehaviorDefinition,
    PackageConnection,
    StepParamsByType,
    WelcomePageDefinition
} from '../mmoomm-shadow/types'
import { fixedValueApiDataType } from './fixedValueContract'
import { operationBehaviorMatchesPlan } from './operationBehaviorContract'

export type MmoommMetahubIdentity = {
    name: string
    codename: string
    description: string
    template: 'playcanvas'
}

export const createMetahubThroughBrowser = async (page: Page, identity: MmoommMetahubIdentity) => {
    await page.goto('/metahubs')
    await page.getByTestId(toolbarSelectors.primaryAction).click()
    const dialog = page.getByRole('dialog')
    await expectSemanticFieldControls(dialog, {
        longTextLabels: ['Description']
    })
    await dialog.getByLabel('Name').first().fill(identity.name)
    await dialog.getByLabel('Codename').first().fill(identity.codename)
    const descriptionField = dialog.getByLabel('Description').first()
    if (await descriptionField.isVisible().catch(() => false)) {
        if (!identity.description) throw new Error('Planned MMOOMM metahub description is required')
        await descriptionField.fill(identity.description)
    }
    // Pick the "PlayCanvas" template so the metahub boots with the Projects entity type
    // (kind: 'project') required by the project-binding flow below.
    const templateField = dialog.getByLabel('Select template')
    if (await templateField.isVisible().catch(() => false)) {
        await templateField.click()
        await page
            .getByRole('option', { name: /PlayCanvas/ })
            .first()
            .click()
    }
    const createResponse = waitForSettledMutationResponse(
        page,
        (response) => response.request().method() === 'POST' && response.url().endsWith('/api/v1/metahubs'),
        { label: 'Creating MMOOMM metahub through UI', timeout: 90_000 }
    )
    const createButton = dialog.getByTestId(entityDialogSelectors.submitButton)
    await expect(createButton).toBeEnabled({ timeout: 15_000 })
    await createButton.click()
    const created = await parseJsonResponse<CreatedEntityResponse>(await createResponse, 'Creating MMOOMM metahub through UI')
    await expect(dialog).toHaveCount(0)

    const metahubId = created.id ?? created.data?.id
    if (!metahubId) {
        throw new Error('Browser-created MMOOMM metahub response did not contain an id')
    }
    await recordCreatedMetahub({
        id: metahubId,
        name: identity.name,
        codename: identity.codename
    })
    return metahubId
}

export const deleteExistingCanonicalMmoommMetahubs = async (
    api: ApiSessionLike,
    identities: MmoommMetahubIdentity | MmoommMetahubIdentity[]
) => {
    const plannedIdentities = Array.isArray(identities) ? identities : [identities]
    const metahubs = (await listMetahubs(api, { limit: 100, offset: 0 })) as { items?: MetahubSummary[] }
    const staleMetahubs =
        metahubs.items?.filter((item) =>
            plannedIdentities.some(
                (identity) =>
                    readCodenameText(item.codename) === identity.codename || readLocalizedContent(item.name, 'en') === identity.name
            )
        ) ?? []

    for (const metahub of staleMetahubs) {
        if (!metahub.id) continue
        await deleteMetahub(api, metahub.id)
    }
}

export const connectPackageThroughBrowser = async (
    page: Page,
    label: string,
    options?: { api: ApiContext; metahubId: string; expected: PackageConnection }
) => {
    const button = page.getByRole('button', { name: `Connect ${label}` })
    await expect(button).toBeVisible()
    await button.click()
    const dialog = page.getByRole('dialog', { name: 'Connect package' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Connect package' }).click()
    await expect(dialog).toHaveCount(0)
    if (!options) return

    const { api, metahubId, expected } = options
    await expect
        .poll(
            async () => {
                const response = await apiGet(api, `/api/v1/metahub/${metahubId}/packages`)
                if (!response.ok) return false
                const payload = (await response.json()) as {
                    items?: Array<{
                        packageName?: unknown
                        version?: unknown
                        source?: { upstreamVersion?: unknown; runtimeTargets?: unknown }
                    }>
                }
                const attached = payload.items?.find((item) => item.packageName === expected.packageName)
                if (!attached || attached.version !== expected.version) return false
                if (attached.source?.upstreamVersion !== expected.upstreamVersion) return false
                const targets = Array.isArray(attached.source?.runtimeTargets) ? attached.source.runtimeTargets : []
                return expected.target === null ? targets.length === 0 : targets.length === 1 && targets[0] === expected.target
            },
            { timeout: AUTHORING_TIMEOUT_MS, message: `Connected package ${expected.packageName} must persist its planned metadata` }
        )
        .toBe(true)
}

export const createProjectInstanceAndBindThroughBrowser = async (
    page: Page,
    api: ApiSessionLike,
    projectName: string,
    metahubId: string,
    options: { instanceCodename?: string } = {}
) => {
    // Create a "Projects" entity instance via the generic instance list.
    await page.goto(`/metahub/${metahubId}/entities/project/instances`)
    await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible()
    await page.getByTestId(toolbarSelectors.primaryAction).click()
    const createDialog = page.getByRole('dialog', { name: 'Create Project' })
    await expect(createDialog).toBeVisible()
    await createDialog.getByLabel('Name').first().fill(projectName)
    await createDialog
        .getByLabel('Codename')
        .first()
        .fill(options.instanceCodename ?? projectInstanceCodenameForName(projectName))
    const createResponse = waitForSettledMutationResponse(
        page,
        (response) => response.request().method() === 'POST' && response.url().endsWith(`/api/v1/metahub/${metahubId}/entities`),
        { label: `Creating project instance ${projectName}` }
    )
    await createDialog.getByTestId(entityDialogSelectors.submitButton).click()
    await parseJsonResponse<{ data?: { id?: string }; id?: string }>(await createResponse, `Creating project instance ${projectName}`)
    await expect(createDialog).toHaveCount(0)

    // Open the Project Binding resource tab and create+bind a PlayCanvas project.
    await requireProjectInstanceByName(api, metahubId, projectName)
    // Open the instance Edit dialog → "PlayCanvas" tab (the binding surface).
    // There is no standalone /project page anymore.
    const editDialog = await openProjectEditDialogPlayCanvasTab(page, metahubId, projectName)
    await expect(editDialog.getByText('No PlayCanvas project bound yet')).toBeVisible()
    await editDialog.getByRole('button', { name: 'Create & bind project' }).click()
    const createDialogBinding = page.getByRole('dialog', { name: 'Create & bind PlayCanvas project' })
    await expect(createDialogBinding).toBeVisible()
    await createDialogBinding.getByLabel('Project name').fill(projectName)
    const createBindResponse = waitForSettledMutationResponse(
        page,
        (response) => response.request().method() === 'POST' && response.url().endsWith(`/api/v1/metahub/${metahubId}/playcanvas/projects`),
        { label: `Creating & binding PlayCanvas project ${projectName}` }
    )
    await createDialogBinding.getByRole('button', { name: 'Create' }).click()
    await parseJsonResponse(await createBindResponse, `Creating & binding PlayCanvas project ${projectName}`)
    await expect(createDialogBinding).toHaveCount(0, { timeout: 30_000 })
    await expect(editDialog.getByText('No PlayCanvas project bound yet')).toHaveCount(0, { timeout: 30_000 })
    await expect(editDialog.getByText(projectName, { exact: true })).toBeVisible({ timeout: 30_000 })
    const projectId = (await requirePlayCanvasProjectByName(api, metahubId, projectName)).id
    // Close the edit dialog so subsequent steps start from the instances list.
    await editDialog.getByTestId(entityDialogSelectors.cancelButton).click()
    await expect(editDialog).toHaveCount(0)
    return projectId
}

export const openProjectEditDialogPlayCanvasTab = async (page: Page, metahubId: string, projectName: string) => {
    await page.goto(`/metahub/${metahubId}/entities/project/instances`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible({ timeout: 60_000 })
    const row = page.getByRole('row', { name: new RegExp(escapeRegExp(projectName)) }).first()
    await expect(row, `Projects row for ${projectName} must be visible`).toBeVisible({ timeout: 60_000 })
    await row.getByRole('button', { name: /Options|Опции/i }).click()
    await page.getByRole('menuitem', { name: /^Edit$/i }).click()
    const editDialog = page.getByRole('dialog', { name: 'Edit Project' })
    await expect(editDialog).toBeVisible()
    await expect(editDialog.getByLabel('Name').first(), `Edit dialog must target ${projectName}`).toHaveValue(projectName)
    await editDialog.getByRole('tab', { name: 'PlayCanvas' }).click()
    return editDialog
}

const fillNameAndCodename = async (dialog: Locator, values: { name: string; codename: string }) => {
    await dialog.getByLabel('Name').first().fill(values.name)
    await dialog.getByLabel('Codename').first().fill(values.codename)
}

/** Creates one standard metahub entity through the established browser authoring flow. */
export const createStandardEntityThroughBrowser = async (
    page: Page,
    metahubId: string,
    kind: 'object' | 'set' | 'enumeration',
    values: {
        name: string
        codename: string
        localizedName?: LocalizedText
        showInMenu?: boolean
        menuIcon?: ObjectRuntimeMenuIcon
    }
) => {
    const labels = {
        object: { route: 'object', heading: 'Objects', dialog: 'Create Object', endpoint: 'object/instances' },
        set: { route: 'set', heading: 'Sets', dialog: 'Create Set', endpoint: 'set/instances' },
        enumeration: { route: 'enumeration', heading: 'Enumerations', dialog: 'Create Enumeration', endpoint: 'enumeration/instances' }
    }[kind]

    await page.goto(`/metahub/${metahubId}/entities/${labels.route}/instances`, {
        waitUntil: 'domcontentloaded',
        // The first route after closing a PlayCanvas Editor session can wait
        // for the editor's final ShareDB/backup requests on a cold CI stack.
        // Keep the navigation bounded, but do not fail before the same
        // application readiness budget used by the rest of this generator.
        timeout: AUTHORING_TIMEOUT_MS
    })
    await expect(page.getByRole('heading', { name: labels.heading })).toBeVisible({ timeout: AUTHORING_TIMEOUT_MS })
    const createAction = page.getByTestId(toolbarSelectors.primaryAction)
    await expect(createAction).toBeVisible({ timeout: AUTHORING_TIMEOUT_MS })
    await createAction.click({ timeout: AUTHORING_TIMEOUT_MS })
    const dialog = page.getByRole('dialog', { name: labels.dialog })
    await expect(dialog).toBeVisible()
    if (values.localizedName) {
        await fillLocalizedInlineField(page, dialog, 'Name', values.localizedName)
        await dialog.getByLabel('Codename').first().fill(values.codename)
    } else {
        await fillNameAndCodename(dialog, values)
    }

    if (kind === 'object' && (values.menuIcon || values.showInMenu !== undefined)) {
        const iconLabelByKey: Record<ObjectRuntimeMenuIcon, string> = {
            home: 'Home',
            analytics: 'Analytics',
            users: 'People',
            tasks: 'Tasks',
            database: 'Database',
            folder: 'Folder',
            apps: 'Applications',
            dashboard: 'Dashboard',
            page: 'Page',
            article: 'Article',
            school: 'Learning',
            recent: 'Recent',
            star: 'Favorites',
            trash: 'Trash',
            settings: 'Settings',
            more: 'More'
        }
        await dialog.getByRole('tab', { name: 'Navigation', exact: true }).click()
        const showInMenu = dialog.getByRole('checkbox', { name: 'Show in application menu', exact: true })
        if (values.showInMenu ?? Boolean(values.menuIcon)) await showInMenu.check()
        else await showInMenu.uncheck()
        if (values.menuIcon) {
            await dialog.getByRole('combobox', { name: 'Menu icon', exact: true }).click()
            await page.getByRole('option', { name: iconLabelByKey[values.menuIcon], exact: true }).click()
        }
    }

    const createResponse = waitForSettledMutationResponse(
        page,
        (response) =>
            response.request().method() === 'POST' && response.url().endsWith(`/api/v1/metahub/${metahubId}/entities/${labels.endpoint}`),
        {
            label: `Creating ${kind} ${values.codename}`,
            // Entity creation follows a browser navigation and a schema-aware
            // transaction. Keep the generator deterministic on a cold local
            // Supabase stack where the first request can exceed the shared
            // 30-second mutation default under PlayCanvas Editor load.
            timeout: 120_000
        }
    )
    await dialog.getByTestId(entityDialogSelectors.submitButton).click()
    const created = await parseJsonResponse<CreatedEntityResponse>(await createResponse, `Creating ${kind} ${values.codename}`)
    const createdId = created.id ?? created.data?.id
    if (!createdId) {
        throw new Error(`Create ${kind} response did not contain an id`)
    }
    return createdId
}

export const createObjectCollectionsThroughBrowser = async (
    page: Page,
    metahubId: string,
    api: ApiContext,
    objects: ObjectCollectionDefinition[]
) => {
    const createdNames: string[] = []
    const entities = objects.map((object) => ({
        name: object.name.en,
        codename: object.codename,
        localizedName: object.name,
        showInMenu: object.showInMenu,
        menuIcon: object.menuIcon
    }))
    for (const entity of entities) {
        const createdId = await createStandardEntityThroughBrowser(page, metahubId, 'object', entity)
        await expect
            .poll(
                async () => {
                    const payload = await listObjectCollections(api, metahubId, { limit: 100, offset: 0 })
                    return payload.items?.some((item: { id?: string }) => item.id === createdId) ?? false
                },
                { timeout: AUTHORING_TIMEOUT_MS }
            )
            .toBe(true)
        createdNames.push(entity.name)
    }

    await page.goto(`/metahub/${metahubId}/entities/object/instances`, {
        waitUntil: 'domcontentloaded',
        timeout: 180_000
    })
    for (const name of createdNames) {
        await expect(page.getByText(name, { exact: true }).first()).toBeVisible({ timeout: AUTHORING_TIMEOUT_MS })
    }
}

const createEnumerationValueThroughBrowser = async (
    page: Page,
    metahubId: string,
    enumerationId: string,
    values: { name: string; codename: string; isDefault?: boolean; localizedName?: LocalizedText }
) => {
    await page.goto(`/metahub/${metahubId}/entities/enumeration/instance/${enumerationId}/values`)
    await expect(page.getByRole('heading', { name: 'Values' })).toBeVisible()
    await page.getByTestId(toolbarSelectors.primaryAction).click()
    const dialog = page.getByRole('dialog', { name: 'Create value' })
    await expect(dialog).toBeVisible()
    if (values.localizedName) await fillLocalizedInlineField(page, dialog, 'Name', values.localizedName)
    else await fillNameAndCodename(dialog, values)
    if (values.localizedName) await dialog.getByLabel('Codename').first().fill(values.codename)
    if (values.isDefault) {
        await setLayoutSwitchThroughBrowser(dialog, 'Default value', true)
    }

    const createResponse = waitForSettledMutationResponse(
        page,
        (response) =>
            response.request().method() === 'POST' &&
            response.url().endsWith(`/api/v1/metahub/${metahubId}/entities/enumeration/instance/${enumerationId}/values`),
        { label: `Creating enumeration value ${values.codename}` }
    )
    await dialog.getByTestId(entityDialogSelectors.submitButton).click()
    const created = await parseJsonResponse<CreatedEntityResponse>(await createResponse, `Creating enumeration value ${values.codename}`)
    const createdId = created.id ?? created.data?.id
    if (!createdId) {
        throw new Error('Create enumeration value response did not contain an id')
    }
    const valueRow = page.getByRole('row', { name: new RegExp(`\\b${values.codename}\\b`) })
    try {
        await expect(valueRow).toBeVisible({ timeout: 20_000 })
    } catch {
        // The values grid keeps its previous query result after the mutation on
        // a cold local stack. Reload once so the durable response, rather than
        // a stale virtualized row set, is the source of generator evidence.
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expect(page.getByRole('heading', { name: 'Values' })).toBeVisible({ timeout: 60_000 })
        await expect(page.getByRole('row', { name: new RegExp(`\\b${values.codename}\\b`) })).toBeVisible({ timeout: 60_000 })
    }
    return createdId
}

export const createMovementCommandsThroughBrowser = async (
    page: Page,
    metahubId: string,
    api: ApiContext,
    definition: EnumerationDefinition
) => {
    const enumerationId = await createStandardEntityThroughBrowser(page, metahubId, 'enumeration', {
        name: definition.name.en,
        codename: definition.codename,
        localizedName: definition.name
    })
    await expect
        .poll(async () => {
            const payload = await listOptionLists(api, metahubId, { limit: 100, offset: 0 })
            return payload.items?.some((item: { id?: string }) => item.id === enumerationId) ?? false
        })
        .toBe(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByText(definition.name.en, { exact: true }).first()).toBeVisible({ timeout: 60_000 })

    const commands = definition.values
    for (const command of commands) {
        const createdId = await createEnumerationValueThroughBrowser(page, metahubId, enumerationId, {
            name: command.name.en,
            codename: command.codename,
            isDefault: command.isDefault,
            localizedName: command.name
        })
        await expect
            .poll(async () => {
                const payload = await listOptionValues(api, metahubId, enumerationId, { limit: 100, offset: 0 })
                return payload.items?.some((item: { id?: string }) => item.id === createdId) ?? false
            })
            .toBe(true)
    }
}

const createFixedValueThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    setId: string,
    values: {
        name: string
        codename: string
        value: number | string
        dataType?: 'Number' | 'String'
        scale?: number
        sortOrder?: number
        localizedName?: LocalizedText
    }
) => {
    const dataType = values.dataType ?? 'Number'
    if (values.scale !== undefined || values.sortOrder !== undefined) {
        const localizedName = values.localizedName ?? { en: values.name, ru: values.name }
        const response = await apiSend(api, 'POST', `/api/v1/metahub/${metahubId}/entities/set/instance/${setId}/fixed-values`, {
            codename: buildVLC(values.codename, values.codename),
            dataType: fixedValueApiDataType(dataType),
            name: localizedInput(localizedName.en, localizedName.ru),
            namePrimaryLocale: 'en',
            validationRules: { scale: values.scale ?? 0 },
            value: values.value,
            sortOrder: values.sortOrder
        })
        if (!response.ok) {
            throw new Error(
                `Creating fixed value ${values.codename} failed with ${response.status} ${response.statusText}: ${await response.text()}`
            )
        }
        const created = await parseJsonResponse<CreatedEntityResponse>(response, `Creating fixed value ${values.codename}`)
        const createdId = created.id ?? created.data?.id
        if (!createdId) throw new Error(`Create fixed value response did not contain an id for ${values.codename}`)
        return createdId
    }
    await page.goto(`/metahub/${metahubId}/entities/set/instance/${setId}/fixed-values`)
    await expect(page.getByRole('heading', { name: /(Fixed Values|Constants)/i })).toBeVisible()
    await page.getByTestId(toolbarSelectors.primaryAction).click()
    const dialog = page.getByRole('dialog', { name: /Create (Constant|Fixed Value)/i })
    await expect(dialog).toBeVisible()
    if (values.localizedName) await fillLocalizedInlineField(page, dialog, 'Name', values.localizedName)
    else await fillNameAndCodename(dialog, values)
    if (values.localizedName) await dialog.getByLabel('Codename').first().fill(values.codename)
    await dialog.getByLabel('Data Type').click()
    await page.getByRole('option', { name: dataType }).click()
    await dialog.getByRole('tab', { name: 'Value' }).click()
    await expect(dialog.getByRole('textbox', { name: 'Value' })).toBeVisible({ timeout: 15_000 })
    await dialog.getByRole('textbox', { name: 'Value' }).fill(String(values.value))

    const createResponse = waitForSettledMutationResponse(
        page,
        (response) =>
            response.request().method() === 'POST' &&
            response.url().endsWith(`/api/v1/metahub/${metahubId}/entities/set/instance/${setId}/fixed-values`),
        { label: `Creating fixed value ${values.codename}` }
    )
    await dialog.getByTestId(entityDialogSelectors.submitButton).click()
    const created = await parseJsonResponse<CreatedEntityResponse>(await createResponse, `Creating fixed value ${values.codename}`)
    const createdId = created.id ?? created.data?.id
    if (!createdId) {
        throw new Error('Create fixed value response did not contain an id')
    }
    await expect(page.getByText(values.name, { exact: true })).toBeVisible()
    return createdId
}

export const createSimulationConstantsThroughBrowser = async (
    page: Page,
    metahubId: string,
    api: ApiContext,
    definition: ConstantSetDefinition
) => {
    const setId = await createStandardEntityThroughBrowser(page, metahubId, 'set', {
        name: definition.name.en,
        codename: definition.codename,
        localizedName: definition.name
    })
    await expect
        .poll(async () => {
            const payload = await listValueGroups(api, metahubId, { limit: 100, offset: 0 })
            return payload.items?.some((item: { id?: string }) => item.id === setId) ?? false
        })
        .toBe(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByText(definition.name.en, { exact: true }).first()).toBeVisible({ timeout: 60_000 })

    const constants: ConstantValueDefinition[] = definition.values
    for (const constant of constants) {
        const createdId = await createFixedValueThroughBrowser(page, api, metahubId, setId, {
            name: constant.name.en,
            codename: constant.codename,
            value: constant.value,
            dataType: constant.dataType,
            scale: constant.scale,
            sortOrder: constant.sortOrder,
            localizedName: constant.name
        })
        await expect
            .poll(async () => {
                const payload = await listFixedValues(api, metahubId, setId, { limit: 100, offset: 0 })
                return payload.items?.some((item: { id?: string }) => item.id === createdId) ?? false
            })
            .toBe(true)
    }
}

const resolveEntityIdByCodename = async (api: ApiContext, metahubId: string, kind: 'page', codename: string): Promise<string> => {
    let entityId: string | null = null
    await expect
        .poll(async () => {
            const response = await apiGet(api, `/api/v1/metahub/${metahubId}/entities/${kind}/instances?limit=100&offset=0`)
            if (!response.ok) return false
            const payload = (await response.json()) as {
                items?: Array<{ id?: string; codename?: { _primary?: string; locales?: Record<string, { content?: string }> } }>
            }
            const match = payload.items?.find((item) => {
                const primary = item.codename?._primary ?? 'en'
                return item.codename?.locales?.[primary]?.content === codename || item.codename?.locales?.en?.content === codename
            })
            entityId = typeof match?.id === 'string' ? match.id : null
            return Boolean(entityId)
        })
        .toBe(true)

    if (!entityId) {
        throw new Error(`Could not resolve ${kind} entity by codename ${codename}`)
    }
    return entityId
}

const replaceFirstEditorJsBlockThroughBrowser = async (page: Page, text: string) => {
    const editorRoot = page.getByTestId('editorjs-block-editor')
    await expect(editorRoot).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('editorjs-block-editor-loading')).toHaveCount(0, { timeout: 20_000 })
    const previousCommittedSequence = await editorRoot.getAttribute('data-editorjs-committed-sequence')
    await editorRoot.click({ position: { x: 24, y: 24 } })

    const editableBlock = editorRoot.locator('[contenteditable="true"]').first()
    await expect(editableBlock).toBeVisible({ timeout: 20_000 })
    await editableBlock.click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.keyboard.insertText(text)
    await expect(editorRoot.getByText(text)).toBeVisible()
    await expect(editableBlock).toContainText(text)
    await expect
        .poll(() => editorRoot.getAttribute('data-editorjs-committed-sequence'), {
            message: 'Editor.js page content must commit the latest visible text before saving',
            timeout: 20_000
        })
        .not.toBe(previousCommittedSequence)
}

export const authorWelcomePageThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    definition: WelcomePageDefinition
) => {
    const welcomePageId = await resolveEntityIdByCodename(api, metahubId, 'page', definition.codename)
    const heading = definition.name.en
    const content = definition.text
    await page.goto(`/metahub/${metahubId}/entities/page/instance/${welcomePageId}/content`)
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible({ timeout: 60_000 })
    await replaceFirstEditorJsBlockThroughBrowser(page, content)

    const saveButton = page.getByRole('button', { name: 'Save' })
    if (await saveButton.isDisabled()) {
        await expect(page.getByRole('heading', { name: content, level: 2 })).toBeVisible()
        return
    }

    const saveResponse = waitForSettledMutationResponse(
        page,
        (response) =>
            response.request().method() === 'PATCH' &&
            (response.url().endsWith(`/api/v1/metahub/${metahubId}/entities/page/instance/${welcomePageId}`) ||
                response.url().endsWith(`/api/v1/metahub/${metahubId}/entity/${welcomePageId}`)),
        { label: 'Saving MMOOMM welcome page content' }
    )
    await saveButton.click()
    await parseJsonResponse<CreatedEntityResponse>(await saveResponse, 'Saving MMOOMM welcome page content')
    await expect(saveButton).toBeDisabled()
}

const setCapabilityThroughBrowser = async (page: Page, label: string, checked: boolean) => {
    const checkbox = page.getByRole('checkbox', { name: label })
    if ((await checkbox.count()) === 0) {
        if (checked) {
            throw new Error(`Requested module capability is not visible for the selected role: ${label}`)
        }
        return
    }
    await expect(checkbox).toBeVisible()
    const current = await checkbox.isChecked()
    if (current !== checked) {
        await checkbox.click()
        await expect(checkbox).toBeChecked({ checked })
    }
}

const fillModuleSourceThroughBrowser = async (page: Page, sourceCode: string) => {
    const editorShell = page.getByTestId('entity-modules-editor-shell')
    await expect(editorShell).toBeVisible()
    const editorContent = editorShell.locator('.cm-content')
    await expect(editorContent).toBeVisible()
    const initialEditorText = await editorContent.textContent()
    await editorContent.click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.keyboard.insertText(sourceCode)
    // CodeMirror virtualizes long documents, so the first line can be absent
    // from the DOM even after a successful edit.  Compare the rendered slice
    // with its pre-edit value instead of asserting a particular line is
    // visible in the current scroll position.
    await expect.poll(async () => editorContent.textContent(), { timeout: 20_000 }).not.toBe(initialEditorText)
}

export const createRuntimeModuleThroughBrowser = async (
    page: Page,
    api: ApiSessionLike,
    metahubId: string,
    module: {
        name: string
        localizedName?: LocalizedText
        codename: string
        role: 'module' | 'widget' | 'library'
        scope?: 'metahub' | 'general'
        sourceCode: string
        capabilities: string[]
    }
) => {
    const openModuleScope = async () => {
        await page.goto(`/metahub/${metahubId}/resources`, {
            waitUntil: 'domcontentloaded',
            timeout: AUTHORING_TIMEOUT_MS
        })
        await expect(page.getByRole('heading', { name: 'Resources' })).toBeVisible({ timeout: 60_000 })
        await page.getByRole('tab', { name: 'Modules', exact: true }).click()
        await page.getByRole('tab', { name: module.scope === 'general' ? 'Shared modules' : 'Metahub modules', exact: true }).click()
        await expect(page.getByTestId('entity-modules-root')).toBeVisible({ timeout: 60_000 })
    }

    await openModuleScope()
    const newButton = page.getByRole('button', { name: 'New' })
    if (await newButton.isEnabled().catch(() => false)) {
        await newButton.click()
    }
    const createModuleButton = page.getByRole('button', { name: 'Create module', exact: true })
    await expect(createModuleButton).toBeVisible()

    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(module.name)
    await page.getByRole('textbox', { name: 'Codename' }).fill(module.codename)
    const roleLabel = module.role === 'widget' ? 'Widget' : module.role === 'library' ? 'Library' : 'Module'
    const moduleRoleSelect = page.getByLabel('Module role')
    if (await moduleRoleSelect.isEnabled()) {
        await moduleRoleSelect.click()
        await page.getByRole('option', { name: roleLabel, exact: true }).click()
    } else {
        // General/shared modules intentionally expose only the Library role;
        // MUI disables the select when no alternative is valid.
        await expect(moduleRoleSelect).toHaveText(roleLabel)
    }

    const capabilityLabels = new Map<string, string>([
        ['records.read', 'Read records'],
        ['records.write', 'Write records'],
        ['metadata.read', 'Read metadata'],
        ['rpc.client', 'Call server methods from client code'],
        ['lifecycle', 'Receive lifecycle events'],
        ['posting', 'Run posting handlers'],
        ['ledger.read', 'Read ledgers'],
        ['ledger.write', 'Write ledgers']
    ])
    for (const [capability, label] of capabilityLabels) {
        await setCapabilityThroughBrowser(page, label, module.capabilities.includes(capability))
    }
    await fillModuleSourceThroughBrowser(page, module.sourceCode)

    const createResponse = waitForSettledMutationResponse(
        page,
        (response) =>
            response.request().method() === 'POST' &&
            response.url().endsWith(`/api/v1/metahub/${metahubId}/modules`) &&
            readRequestJson(response)?.codename === module.codename,
        { label: `Creating runtime module ${module.codename}` }
    )
    await createModuleButton.click()
    const created = await parseJsonResponse<CreatedEntityResponse>(await createResponse, `Creating runtime module ${module.codename}`)
    const createdId = created.id ?? created.data?.id
    if (!createdId) {
        throw new Error(`Create runtime module ${module.codename} response did not contain an id`)
    }
    if (module.localizedName) {
        const localizedNameResponse = await apiSend(api, 'PATCH', `/api/v1/metahub/${metahubId}/module/${createdId}`, {
            name: module.localizedName,
            namePrimaryLocale: 'en'
        })
        if (!localizedNameResponse.ok) {
            throw new Error(
                `Localizing runtime module ${module.codename} failed with ${
                    localizedNameResponse.status
                } ${await localizedNameResponse.text()}`
            )
        }
    }

    await expect
        .poll(
            async () => {
                const response = await apiGet(
                    api,
                    `/api/v1/metahub/${metahubId}/modules?attachedToKind=${encodeURIComponent(module.scope ?? 'metahub')}`
                )
                if (!response.ok) return false
                const payload = (await response.json()) as {
                    items?: Array<{ id?: string; presentation?: { name?: unknown } }>
                }
                const createdModule = payload.items?.find((item) => item.id === createdId)
                if (!createdModule) return false
                return (
                    !module.localizedName ||
                    (readLocalizedContent(createdModule.presentation?.name, 'en') === module.localizedName.en &&
                        readLocalizedContent(createdModule.presentation?.name, 'ru') === module.localizedName.ru)
                )
            },
            { timeout: AUTHORING_TIMEOUT_MS, message: `Created runtime module ${module.codename} must be visible through the API` }
        )
        .toBe(true)

    const moduleName = page.getByTestId('entity-modules-root').getByText(module.name, { exact: true }).first()
    try {
        await expect(moduleName).toBeVisible({ timeout: 20_000 })
    } catch {
        // The module mutation invalidates the query asynchronously. Re-open the
        // same browser surface after the durable API check so a stale list cache
        // cannot turn a successful authoring step into a false negative.
        await openModuleScope()
        await expect(page.getByTestId('entity-modules-root').getByText(module.name, { exact: true }).first()).toBeVisible({
            timeout: AUTHORING_TIMEOUT_MS
        })
    }
    return createdId
}

// ---------------------------------------------------------------------------
// MMOOMM economy MVP authoring (Phase F)
// ---------------------------------------------------------------------------

export type EconomyComponentSpec = EconomyComponentDefinition

const waitForObjectComponentPersisted = async (
    api: ApiContext,
    metahubId: string,
    objectCollectionId: string,
    codename: string,
    label: string
) => {
    await expect
        .poll(
            async () => {
                const payload = (await listComponentsQuiet(api, metahubId, objectCollectionId)) as {
                    items?: Array<{ codename?: unknown }>
                }
                return payload.items?.some((item) => readCodenameText(item.codename) === codename) ?? false
            },
            { timeout: AUTHORING_TIMEOUT_MS, message: `${label} must be visible through the API` }
        )
        .toBe(true)
}

const listComponentsQuiet = async (api: ApiContext, metahubId: string, objectCollectionId: string) => {
    const response = await apiGet(
        api,
        `/api/v1/metahub/${metahubId}/entities/object/instance/${objectCollectionId}/components?limit=200&offset=0`
    )
    if (!response.ok) {
        throw new Error(`Listing components for object ${objectCollectionId} failed with ${response.status}`)
    }
    return response.json()
}

/** Resolves a planned object codename to its persisted metahub UUID. */
export const resolveObjectIdByCodename = async (api: ApiContext, metahubId: string, codename: string): Promise<string> => {
    let objectId: string | null = null
    await expect
        .poll(
            async () => {
                const payload = (await listObjectCollections(api, metahubId, { limit: 200, offset: 0 })) as {
                    items?: Array<{ id?: string; codename?: unknown }>
                }
                const match = payload.items?.find((item) => readCodenameText(item.codename) === codename)
                objectId = typeof match?.id === 'string' ? match.id : null
                return Boolean(objectId)
            },
            { timeout: AUTHORING_TIMEOUT_MS, message: `Object ${codename} must be resolvable by codename` }
        )
        .toBe(true)
    if (!objectId) {
        throw new Error(`Could not resolve object entity by codename ${codename}`)
    }
    return objectId
}

const resolveEnumerationIdByCodename = async (api: ApiContext, metahubId: string, codename: string): Promise<string> => {
    let enumerationId: string | null = null
    await expect
        .poll(
            async () => {
                const payload = (await listOptionLists(api, metahubId, { limit: 200, offset: 0 })) as {
                    items?: Array<{ id?: string; codename?: unknown }>
                }
                const match = payload.items?.find((item) => readCodenameText(item.codename) === codename)
                enumerationId = typeof match?.id === 'string' ? match.id : null
                return Boolean(enumerationId)
            },
            { timeout: AUTHORING_TIMEOUT_MS, message: `Enumeration ${codename} must be resolvable by codename` }
        )
        .toBe(true)
    if (!enumerationId) {
        throw new Error(`Could not resolve enumeration entity by codename ${codename}`)
    }
    return enumerationId
}

/** Resolves the established enumeration/value reference leaves in seed data. */
export const resolveSeedEnumerationReferences = async (
    api: ApiContext,
    metahubId: string,
    value: unknown,
    cache: Map<string, string>
): Promise<unknown> => {
    if (Array.isArray(value)) {
        return Promise.all(value.map((entry) => resolveSeedEnumerationReferences(api, metahubId, entry, cache)))
    }
    if (!value || typeof value !== 'object') return value
    const item = value as Record<string, unknown>
    if (typeof item.enumerationCodename === 'string' && typeof item.valueCodename === 'string') {
        const enumerationId = await resolveEnumerationIdByCodename(api, metahubId, item.enumerationCodename)
        const cacheKey = `${item.enumerationCodename}/${item.valueCodename}`
        let valueId = cache.get(cacheKey)
        if (!valueId) {
            valueId = await resolveEnumerationValueIdByCodename(api, metahubId, enumerationId, item.valueCodename)
            cache.set(cacheKey, valueId)
        }
        return valueId
    }
    return Object.fromEntries(
        await Promise.all(
            Object.entries(item).map(async ([key, entry]) => [key, await resolveSeedEnumerationReferences(api, metahubId, entry, cache)])
        )
    )
}

const resolveEnumerationValueIdByCodename = async (
    api: ApiContext,
    metahubId: string,
    enumerationId: string,
    codename: string
): Promise<string> => {
    let valueId: string | null = null
    await expect
        .poll(
            async () => {
                const payload = (await listOptionValues(api, metahubId, enumerationId, { limit: 200, offset: 0 })) as {
                    items?: Array<{ id?: string; codename?: unknown }>
                }
                const match = payload.items?.find((item) => readCodenameText(item.codename) === codename)
                valueId = typeof match?.id === 'string' ? match.id : null
                return Boolean(valueId)
            },
            { timeout: AUTHORING_TIMEOUT_MS, message: `Enumeration value ${codename} must be resolvable by codename` }
        )
        .toBe(true)
    if (!valueId) {
        throw new Error(`Could not resolve enumeration value by codename ${codename}`)
    }
    return valueId
}

/**
 * Creates components for an object collection. Scalar components (STRING /
 * NUMBER / DATE / BOOLEAN) are authored through the real Components tab UI.
 * REF components are created through the same REST endpoint the frontend uses
 * (`POST /api/v1/metahub/:id/entities/object/instance/:id/components` with
 * `targetEntityKind` / `targetEntityId`): the dialog's ref targeting lives
 * behind a collapsed "Type settings" section plus a MUI Autocomplete, which is
 * the brittle surface this helper deliberately avoids (documented Phase F
 * deviation). Codenames double as EN display names so that Behavior/Ledger
 * select options are addressable by the codename itself.
 */
export const createObjectComponentsThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    objectCollectionId: string,
    components: EconomyComponentSpec[]
): Promise<void> => {
    const refComponents = components.filter((component) => component.dataType === 'REF')
    const scalarComponents = components.filter((component) => component.dataType !== 'REF')
    const persistServerOwnedFlags = async () => {
        const serverOwned = components.filter((component) => component.serverOwned === true)
        if (serverOwned.length === 0) return
        const persisted = (await listComponentsQuiet(api, metahubId, objectCollectionId)) as {
            items?: Array<{ id?: unknown; codename?: unknown }>
        }
        const componentIds = new Map(
            (persisted.items ?? [])
                .filter((component) => typeof component.id === 'string')
                .map((component) => [readCodenameText(component.codename), String(component.id)])
        )
        for (const component of serverOwned) {
            const componentId = componentIds.get(component.codename)
            expect(componentId, `Component ${component.codename} must exist before serverOwned is applied`).toBeTruthy()
            await updateComponent(api, metahubId, objectCollectionId, String(componentId), { uiConfig: { serverOwned: true } })
        }
    }

    for (const component of refComponents) {
        if (!component.ref) {
            throw new Error(`REF component ${component.codename} is missing its ref target`)
        }
        const targetId =
            component.ref.kind === 'enumeration'
                ? await resolveEnumerationIdByCodename(api, metahubId, component.ref.codename)
                : await resolveObjectIdByCodename(api, metahubId, component.ref.codename)
        await createComponent(api, metahubId, objectCollectionId, {
            name: { en: component.codename },
            namePrimaryLocale: 'en',
            codename: createCodenameVLC('en', component.codename),
            dataType: 'REF',
            isRequired: component.required === true,
            targetEntityKind: component.ref.kind,
            targetEntityId: targetId
        })
        await waitForObjectComponentPersisted(api, metahubId, objectCollectionId, component.codename, `REF component ${component.codename}`)
    }

    if (scalarComponents.length === 0) {
        await persistServerOwnedFlags()
        return
    }

    const componentsPath = `/metahub/${metahubId}/entities/object/instance/${objectCollectionId}/components`
    await page.goto(componentsPath, { waitUntil: 'domcontentloaded', timeout: AUTHORING_TIMEOUT_MS })
    const language = (await page.locator('html').getAttribute('lang'))?.toLowerCase() ?? 'en'
    const isRussian = language.startsWith('ru')
    const componentsTitle = isRussian ? 'Компоненты' : 'Components'
    await expect(page.getByTestId('view-header-title-region').getByText(componentsTitle, { exact: true })).toBeVisible({
        timeout: AUTHORING_TIMEOUT_MS
    })

    for (const [scalarIndex, component] of scalarComponents.entries()) {
        await expect(page.getByTestId(toolbarSelectors.primaryAction)).toBeVisible({ timeout: AUTHORING_TIMEOUT_MS })
        await page.getByTestId(toolbarSelectors.primaryAction).click()
        const dialog = page.getByRole('dialog', { name: isRussian ? 'Создать компонент' : 'Create Component' })
        await expect(dialog).toBeVisible()
        await fillLocalizedInlineField(page, dialog, isRussian ? 'Название' : 'Name', { en: component.codename, ru: component.codename })
        await dialog.getByLabel(isRussian ? 'Тип данных' : 'Data Type').click()
        const dataTypeLabels = isRussian
            ? {
                  STRING: 'Строка',
                  NUMBER: 'Число',
                  DATE: 'Дата',
                  BOOLEAN: 'Булево'
              }
            : {
                  STRING: 'String',
                  NUMBER: 'Number',
                  DATE: 'Date',
                  BOOLEAN: 'Boolean'
              }
        await page.getByRole('option', { name: dataTypeLabels[component.dataType] }).click()
        const typeSettingsLabel = isRussian ? 'Настройки типа' : 'Type Settings'
        const needsTypeSettings =
            (component.dataType === 'NUMBER' && (typeof component.precision === 'number' || typeof component.scale === 'number')) ||
            component.dataType === 'STRING'
        if (needsTypeSettings) {
            // Precision/Scale/Max Length sit inside the collapsed 'Type Settings' section.
            const typeSettingsToggle = dialog.getByRole('button', { name: typeSettingsLabel })
            if ((await typeSettingsToggle.getAttribute('aria-expanded')) !== 'true') {
                await typeSettingsToggle.click()
            }
        }
        if (component.dataType === 'NUMBER' && typeof component.precision === 'number') {
            await dialog.getByLabel(isRussian ? 'Длина' : 'Length').fill(String(component.precision))
        }
        if (component.dataType === 'NUMBER' && typeof component.scale === 'number') {
            // Default scale is 0; fractional seed values (TZ §7.6 VolumePerUnit 0.001)
            // need the decimal Places rule widened before the record is validated.
            await dialog.getByLabel(isRussian ? 'Точность (после запятой)' : 'Decimal places').fill(String(component.scale))
        }
        if (component.dataType === 'STRING') {
            // The dialog defaults STRING maxLength to 10 (localizedFormDefaults), but
            // economy STRING values include UUIDs (36 chars) — clear the limit so the
            // column is TEXT ('Leave empty when the value should not have a fixed
            // length limit.' per the field helper text).
            await dialog.getByLabel(isRussian ? 'Макс. длина' : 'Max Length').fill('')
        }
        const requiredSwitch = dialog.getByRole('switch', { name: isRussian ? 'Обязательный' : 'Required' })
        const desiredRequired = component.required === true
        const requiredSwitchEnabled = await requiredSwitch.isEnabled()
        if (requiredSwitchEnabled) {
            for (let attempt = 0; attempt < 2; attempt += 1) {
                if ((await requiredSwitch.isChecked()) === desiredRequired) break
                try {
                    if (desiredRequired) {
                        await requiredSwitch.check({ timeout: 10_000 })
                    } else {
                        await requiredSwitch.uncheck({ timeout: 10_000 })
                    }
                } catch (error) {
                    const currentRequired = await requiredSwitch.isChecked().catch(() => null)
                    if (currentRequired === desiredRequired) break
                    if (attempt === 1) throw error
                }
            }
            expect(await requiredSwitch.isChecked(), `Component ${component.codename} required state`).toBe(desiredRequired)
        } else {
            // The first component on a fresh object is forced into the display
            // component slot (which implies required) — the switch is locked and
            // already checked, so the only acceptable spec there is required.
            expect(desiredRequired, `Component ${component.codename} is forced required as the first component`).toBe(true)
            expect(await requiredSwitch.isChecked()).toBe(true)
        }
        await dialog
            .getByLabel(isRussian ? 'Кодовое имя' : 'Codename')
            .first()
            .fill(component.codename)

        const createResponse = waitForSettledMutationResponse(
            page,
            (response) => response.request().method() === 'POST' && response.url().includes(`/instance/${objectCollectionId}/components`),
            { label: `Creating component ${component.codename}`, timeout: 120_000 }
        )
        await dialog.getByTestId(entityDialogSelectors.submitButton).click()
        await parseJsonResponse<CreatedEntityResponse>(await createResponse, `Creating component ${component.codename}`)
        await expect(dialog).toHaveCount(0)
        await waitForObjectComponentPersisted(api, metahubId, objectCollectionId, component.codename, `Component ${component.codename}`)
        if (scalarIndex === 0 && refComponents.length === 0 && scalarComponents.length > 1) {
            // A fresh collection forces its first component to be required and
            // the display component. Re-enter the route after that component is
            // persisted so the next create dialog derives defaults from the
            // now non-empty collection and can preserve optional components.
            await page.goto(componentsPath, { waitUntil: 'domcontentloaded', timeout: AUTHORING_TIMEOUT_MS })
            await expect(page.getByTestId('view-header-title-region').getByText(componentsTitle, { exact: true })).toBeVisible({
                timeout: AUTHORING_TIMEOUT_MS
            })
            await expect(
                page.getByRole('row', { name: new RegExp(`\\b${escapeRegExp(component.codename)}\\b`) }).first(),
                `Component ${component.codename} must be visible before creating the next component`
            ).toBeVisible({ timeout: AUTHORING_TIMEOUT_MS })
        }
    }
    await persistServerOwnedFlags()
}

export const createEconomyEnumerationsThroughBrowser = async (
    page: Page,
    metahubId: string,
    api: ApiContext,
    definitions: EnumerationDefinition[]
): Promise<void> => {
    for (const enumeration of definitions) {
        const enumerationId = await createStandardEntityThroughBrowser(page, metahubId, 'enumeration', {
            name: enumeration.name.en,
            codename: enumeration.codename,
            localizedName: enumeration.name
        })
        await expect
            .poll(async () => {
                const payload = (await listOptionLists(api, metahubId, { limit: 200, offset: 0 })) as { items?: Array<{ id?: string }> }
                return payload.items?.some((item) => item.id === enumerationId) ?? false
            })
            .toBe(true)
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expect(page.getByText(enumeration.name.en, { exact: true }).first()).toBeVisible({ timeout: 60_000 })

        for (const value of enumeration.values) {
            const createdId = await createEnumerationValueThroughBrowser(page, metahubId, enumerationId, {
                name: value.name.en,
                codename: value.codename,
                isDefault: value.isDefault,
                localizedName: value.name
            })
            await expect
                .poll(async () => {
                    const payload = (await listOptionValues(api, metahubId, enumerationId, { limit: 200, offset: 0 })) as {
                        items?: Array<{ id?: string }>
                    }
                    return payload.items?.some((item) => item.id === createdId) ?? false
                })
                .toBe(true)
        }
    }
}

export const createEconomyConstantsThroughBrowser = async (
    page: Page,
    metahubId: string,
    api: ApiContext,
    definition: ConstantSetDefinition
): Promise<void> => {
    const setId = await createStandardEntityThroughBrowser(page, metahubId, 'set', {
        name: definition.name.en,
        codename: definition.codename,
        localizedName: definition.name
    })
    await expect
        .poll(async () => {
            const payload = (await listValueGroups(api, metahubId, { limit: 200, offset: 0 })) as { items?: Array<{ id?: string }> }
            return payload.items?.some((item) => item.id === setId) ?? false
        })
        .toBe(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByText(definition.name.en, { exact: true }).first()).toBeVisible({ timeout: 60_000 })

    const constants: ConstantValueDefinition[] = definition.values
    for (const constant of constants) {
        const createdId = await createFixedValueThroughBrowser(page, api, metahubId, setId, {
            name: constant.name.en,
            codename: constant.codename,
            value: constant.value,
            dataType: constant.dataType,
            scale: constant.scale,
            sortOrder: constant.sortOrder,
            localizedName: constant.name
        })
        await expect
            .poll(async () => {
                const payload = (await listFixedValues(api, metahubId, setId, { limit: 100, offset: 0 })) as {
                    items?: Array<{ id?: string }>
                }
                return payload.items?.some((item) => item.id === createdId) ?? false
            })
            .toBe(true)
    }
}

/**
 * Mining belt metadata (mining TZ §7.3/§7.4): the `AsteroidStatus` enumeration
 * (Active/Depleted) and the `MiningConstants` set with the nine baked values
 * the runtime service resolves fail-closed.
 */
export const createMiningEnumerationAndConstantsThroughBrowser = async (
    page: Page,
    metahubId: string,
    api: ApiContext,
    definitions: StepParamsByType['createMiningEnumerationAndConstants']
): Promise<void> => {
    const enumeration = definitions.enumeration
    const constants = definitions.constants
    const statusEnumId = await createStandardEntityThroughBrowser(page, metahubId, 'enumeration', {
        name: enumeration.name.en,
        codename: enumeration.codename,
        localizedName: enumeration.name
    })
    await expect
        .poll(async () => {
            const payload = (await listOptionLists(api, metahubId, { limit: 200, offset: 0 })) as { items?: Array<{ id?: string }> }
            return payload.items?.some((item) => item.id === statusEnumId) ?? false
        })
        .toBe(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByText(enumeration.name.en, { exact: true }).first()).toBeVisible({ timeout: 60_000 })

    for (const value of enumeration.values) {
        const createdId = await createEnumerationValueThroughBrowser(page, metahubId, statusEnumId, {
            name: value.name.en,
            codename: value.codename,
            isDefault: value.isDefault,
            localizedName: value.name
        })
        await expect
            .poll(async () => {
                const payload = (await listOptionValues(api, metahubId, statusEnumId, { limit: 200, offset: 0 })) as {
                    items?: Array<{ id?: string }>
                }
                return payload.items?.some((item) => item.id === createdId) ?? false
            })
            .toBe(true)
    }

    const miningSetId = await createStandardEntityThroughBrowser(page, metahubId, 'set', {
        name: constants.name.en,
        codename: constants.codename,
        localizedName: constants.name
    })
    await expect
        .poll(async () => {
            const payload = (await listValueGroups(api, metahubId, { limit: 200, offset: 0 })) as { items?: Array<{ id?: string }> }
            return payload.items?.some((item) => item.id === miningSetId) ?? false
        })
        .toBe(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByText(constants.name.en, { exact: true }).first()).toBeVisible({ timeout: 60_000 })

    for (const constant of constants.values) {
        const createdId = await createFixedValueThroughBrowser(page, api, metahubId, miningSetId, {
            name: constant.name.en,
            codename: constant.codename,
            value: constant.value,
            dataType: constant.dataType,
            scale: constant.scale,
            sortOrder: constant.sortOrder,
            localizedName: constant.name
        })
        await expect
            .poll(async () => {
                const payload = (await listFixedValues(api, metahubId, miningSetId, { limit: 100, offset: 0 })) as {
                    items?: Array<{ id?: string }>
                }
                return payload.items?.some((item) => item.id === createdId) ?? false
            })
            .toBe(true)
    }
}

const openObjectEditDialogThroughBrowser = async (page: Page, metahubId: string, entityId: string, objectName: string) => {
    await page.goto(`/metahub/${metahubId}/entities/object/instances`, { waitUntil: 'domcontentloaded', timeout: AUTHORING_TIMEOUT_MS })
    await expect(page.getByRole('heading', { name: 'Objects' })).toBeVisible({ timeout: AUTHORING_TIMEOUT_MS })
    // The instances surface renders entity cards (Card View by default), so target the
    // BaseEntityMenu trigger by its stable data-testid instead of a row role.
    const menuTrigger = page.getByTestId(`entity-menu-trigger-object-${entityId}`)
    await expect(menuTrigger, `Objects card menu for ${objectName} must be visible`).toBeVisible({ timeout: AUTHORING_TIMEOUT_MS })
    await menuTrigger.click()
    await page.getByTestId(`entity-menu-item-object-edit-${entityId}`).click()
    const editDialog = page.getByRole('dialog', { name: 'Edit Object' })
    await expect(editDialog).toBeVisible({ timeout: AUTHORING_TIMEOUT_MS })
    await expect(editDialog.getByLabel('Name').first()).toHaveValue(objectName)
    return editDialog
}

const selectDialogOption = async (page: Page, label: string) => {
    await page.getByRole('option', { name: label, exact: true }).click()
}

const assertLedgerConfigThroughApi = async (
    api: ApiContext,
    metahubId: string,
    codename: string,
    expectedProjectionCodenames: readonly string[]
) => {
    let ledgerConfig: Record<string, unknown> | null = null
    await expect
        .poll(
            async () => {
                const payload = (await listObjectCollections(api, metahubId, { limit: 200, offset: 0 })) as {
                    items?: Array<{ id?: string; codename?: unknown; config?: Record<string, unknown> | null }>
                }
                const match = payload.items?.find((item) => readCodenameText(item.codename) === codename)
                const config = match?.config
                ledgerConfig =
                    config && typeof config === 'object' && !Array.isArray(config)
                        ? (config.ledger as Record<string, unknown>) ?? null
                        : null
                if (!ledgerConfig) return false
                const projections = Array.isArray(ledgerConfig.projections)
                    ? (ledgerConfig.projections as Array<{ codename?: unknown }>)
                    : []
                return expectedProjectionCodenames.every((expected) =>
                    projections.some((projection) => typeof projection.codename === 'string' && projection.codename.includes(expected))
                )
            },
            { timeout: AUTHORING_TIMEOUT_MS, message: `Ledger config for ${codename} must be persisted with its projections` }
        )
        .toBe(true)
    if (!ledgerConfig) {
        throw new Error(`Ledger config for ${codename} did not persist`)
    }
    expect(ledgerConfig.sourcePolicy).toBe('registrar')
    return ledgerConfig
}

export type LedgerRegisterConfig = {
    codename: string
    name?: LocalizedText
    components: EconomyComponentSpec[]
    fieldRoles: Array<{ fieldCodename: string; role: 'dimension' | 'resource' | 'component'; aggregate?: 'sum' }>
    projections: Array<{ codename: string; kind: 'balance' | 'turnover'; dimensions: string[]; resources: string[] }>
}

/**
 * Creates a register entity (object kind + `config.ledger`, the LMS pattern
 * pinned by D1): object → components → reopen the Edit dialog → Ledger schema
 * tab → enable the ledger, configure mode/mutation/source/periodicity/
 * effective date/registrar kinds/field roles/projections → submit.
 *
 * The projections are added while the ledger periodicity is temporarily 'day'
 * (new projections inherit the current periodicity), then the periodicity is
 * restored to 'instant' — the UI exposes no per-projection period control.
 */
/**
 * D6: Wallet/Operation runtime record reads must scope to their creator.
 * `runtimeRecordAccess` has no authoring UI (backend-only config), so the
 * generator merges it into the entity config through the entity PATCH API
 * after the UI authoring pass has produced the rest of the config.
 */
export const applyEconomyRecordAccessThroughApi = async (
    api: ApiContext,
    metahubId: string,
    entityId: string,
    recordAccess: EconomyRecordAccessDefinition
): Promise<void> => {
    const entity = (await getMetahubEntity(api, metahubId, entityId)) as {
        version?: number
        config?: Record<string, unknown>
    }
    const config = { ...(entity.config ?? {}), runtimeRecordAccess: recordAccess }
    await updateMetahubEntityConfig(api, metahubId, entityId, config, Number(entity.version ?? 0))
    await expect
        .poll(async () => {
            const refreshed = (await getMetahubEntity(api, metahubId, entityId)) as { config?: Record<string, unknown> }
            const access = (refreshed.config?.runtimeRecordAccess ?? {}) as Record<string, unknown>
            return access.mode === recordAccess.mode && access.ownerColumnName === recordAccess.ownerColumnName
        })
        .toBe(true)
}

export const configureLedgerRegisterThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    register: LedgerRegisterConfig
): Promise<void> => {
    const entityId = await createStandardEntityThroughBrowser(page, metahubId, 'object', {
        name: register.name.en,
        codename: register.codename,
        localizedName: register.name
    })
    await expect
        .poll(async () => {
            const payload = (await listObjectCollections(api, metahubId, { limit: 200, offset: 0 })) as { items?: Array<{ id?: string }> }
            return payload.items?.some((item) => item.id === entityId) ?? false
        })
        .toBe(true)

    await createObjectComponentsThroughBrowser(page, api, metahubId, entityId, register.components)

    const editDialog = await openObjectEditDialogThroughBrowser(page, metahubId, entityId, register.name.en)
    await editDialog.getByRole('tab', { name: 'Ledger schema' }).click()
    const enableLedger = editDialog.getByRole('checkbox', { name: 'Use this entity as a ledger' })
    await expect(enableLedger).toBeVisible()
    if (!(await enableLedger.isChecked())) {
        await enableLedger.check()
    }

    // Periodicity first so every projection added below inherits 'day'.
    await editDialog.getByTestId('ledger-periodicity-select').locator('..').click()
    await selectDialogOption(page, 'Day')
    await editDialog.getByTestId('ledger-mode-select').locator('..').click()
    await selectDialogOption(page, 'Facts')
    await editDialog.getByTestId('ledger-mutation-policy-select').locator('..').click()
    await selectDialogOption(page, 'Append only')
    await editDialog.getByTestId('ledger-source-policy-select').locator('..').click()
    await selectDialogOption(page, 'Registrar only')
    await editDialog.getByTestId('ledger-effective-date-select').locator('..').click()
    await selectDialogOption(page, 'OccurredAt')
    await editDialog.getByTestId('ledger-registrar-kinds').locator('..').click()
    // Registrar kind options carry the entity kind key as their value; the
    // visible label is the localized entity type name, so select by value.
    const objectKindOption = page.locator('li[role="option"][data-value="object"]')
    await expect(objectKindOption).toBeVisible()
    await objectKindOption.click()
    await page.keyboard.press('Escape')

    for (const [roleIndex, role] of register.fieldRoles.entries()) {
        await editDialog.getByTestId('ledger-field-role-add').click()
        const fieldSelect = editDialog.getByRole('combobox', { name: 'Field', exact: true }).nth(roleIndex)
        await fieldSelect.click()
        await selectDialogOption(page, role.fieldCodename)
        const roleSelect = editDialog.getByRole('combobox', { name: 'Role', exact: true }).nth(roleIndex)
        await roleSelect.click()
        const roleLabels = { dimension: 'Dimension', resource: 'Resource', component: 'Component' } as const
        await selectDialogOption(page, roleLabels[role.role])
        // Aggregate defaults to 'sum' in LedgerSchemaFields for resource roles — no click needed.
    }

    for (const [projectionIndex, projection] of register.projections.entries()) {
        await editDialog.getByTestId('ledger-projection-add').click()
        await editDialog.getByTestId('ledger-projection-codename').nth(projectionIndex).fill(projection.codename)
        const kindSelect = editDialog.getByRole('combobox', { name: 'Kind', exact: true }).nth(projectionIndex)
        await kindSelect.click()
        await selectDialogOption(page, projection.kind === 'balance' ? 'Balance' : 'Turnover')
        await editDialog.getByTestId('ledger-projection-dimensions').nth(projectionIndex).fill(projection.dimensions.join(', '))
        await editDialog.getByTestId('ledger-projection-resources').nth(projectionIndex).fill(projection.resources.join(', '))
    }

    // Restore the ledger periodicity after the projections captured 'day'.
    await editDialog.getByTestId('ledger-periodicity-select').locator('..').click()
    await selectDialogOption(page, 'instant')

    const updateResponse = waitForSettledMutationResponse(
        page,
        (response) =>
            response.request().method() === 'PATCH' &&
            (response.url().endsWith(`/api/v1/metahub/${metahubId}/entity/${entityId}`) ||
                response.url().endsWith(`/api/v1/metahub/${metahubId}/entities/object/instance/${entityId}`)),
        { label: `Saving ledger config for ${register.codename}`, timeout: 120_000 }
    )
    await editDialog.getByTestId(entityDialogSelectors.submitButton).click()
    await parseJsonResponse<CreatedEntityResponse>(await updateResponse, `Saving ledger config for ${register.codename}`)
    await expect(editDialog).toHaveCount(0)

    const persisted = await assertLedgerConfigThroughApi(
        api,
        metahubId,
        register.codename,
        register.projections.map((projection) => projection.codename)
    )
    expect(persisted.mutationPolicy).toBe('appendOnly')
}

export type PlannedEconomyObjectIds = { objectIds: Record<string, string> }

export type PlannedMiningObjectIds = { objectIds: Record<string, string> }

export const createEconomyObjectsThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    objects: EconomyObjectDefinition[]
): Promise<PlannedEconomyObjectIds> => {
    const objectIds: Record<string, string> = {}
    for (const object of objects) {
        const objectId = await createStandardEntityThroughBrowser(page, metahubId, 'object', {
            name: object.name.en,
            codename: object.codename,
            localizedName: object.name
        })
        await createObjectComponentsThroughBrowser(page, api, metahubId, objectId, object.components)
        if (object.recordAccess) await applyEconomyRecordAccessThroughApi(api, metahubId, objectId, object.recordAccess)
        objectIds[object.codename] = objectId
    }
    return { objectIds }
}

export const createMiningObjectsThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    object: MiningObjectDefinition
): Promise<PlannedMiningObjectIds> => {
    const objectId = await createStandardEntityThroughBrowser(page, metahubId, 'object', {
        name: object.name.en,
        codename: object.codename,
        localizedName: object.name
    })
    await createObjectComponentsThroughBrowser(page, api, metahubId, objectId, object.components)
    return { objectIds: { [object.codename]: objectId } }
}

export const seedAsteroidRowsThroughApi = async (
    api: ApiContext,
    metahubId: string,
    asteroidId: string,
    rows: AsteroidSeedRowDefinition[]
): Promise<void> => {
    const codes = rows.map((row) => row.Code)
    if (new Set(codes).size !== codes.length) throw new Error('Asteroid belt records must have unique Code values')
    const referenceCache = new Map<string, string>()
    for (const row of rows) {
        const data = (await resolveSeedEnumerationReferences(api, metahubId, row, referenceCache)) as Record<string, unknown>
        await createRecord(api, metahubId, asteroidId, { data })
    }
}

export const configureEconomyRegistersThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    registers: LedgerRegisterDefinition[]
): Promise<void> => {
    for (const register of registers) await configureLedgerRegisterThroughBrowser(page, api, metahubId, register)
}

export const configureOperationPostingThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    operationName: string,
    behavior: OperationBehaviorDefinition
): Promise<void> => {
    const operationId = await resolveObjectIdByCodename(api, metahubId, behavior.objectCodename)
    const editDialog = await openObjectEditDialogThroughBrowser(page, metahubId, operationId, operationName)
    await editDialog.getByRole('tab', { name: 'Behavior' }).click()

    await editDialog.getByTestId('behavior-record-mode-select').locator('..').click()
    await selectDialogOption(page, behavior.mode === 'transactional' ? 'Transactional' : behavior.mode)
    await editDialog.getByTestId('behavior-posting-mode-select').locator('..').click()
    await selectDialogOption(page, behavior.postingMode === 'manual' ? 'Manual' : behavior.postingMode)

    await editDialog.getByTestId('behavior-posting-targets').locator('..').click()
    for (const ledgerCodename of behavior.targetLedgers) {
        const option = page.locator(`li[role="option"][data-value="${ledgerCodename}"]`)
        await expect(option).toBeVisible()
        await option.click()
    }
    await page.keyboard.press('Escape')
    for (const ledgerCodename of behavior.targetLedgers) {
        await expect(editDialog.getByTestId('behavior-posting-targets').locator('..').getByText(ledgerCodename)).toBeVisible()
    }

    await editDialog.getByTestId('behavior-posting-module').locator('..').click()
    const postingModuleOption = page.locator(`li[role="option"][data-value="${behavior.moduleCodename}"]`)
    await expect(postingModuleOption).toBeVisible()
    await postingModuleOption.click()

    await editDialog.getByRole('checkbox', { name: 'Enable lifecycle states' }).check()
    for (const [stateIndex, state] of behavior.lifecycleStates.entries()) {
        await editDialog.getByTestId('behavior-state-add').click()
        await editDialog.getByLabel('State codename', { exact: true }).nth(stateIndex).fill(state.codename)
        await editDialog.getByLabel('State title', { exact: true }).nth(stateIndex).fill(state.codename)
        if (state.isInitial) {
            const initialCheckbox = editDialog.getByRole('checkbox', { name: 'Initial', exact: true }).nth(stateIndex)
            if (!(await initialCheckbox.isChecked())) await initialCheckbox.check()
        }
    }

    await editDialog.getByRole('checkbox', { name: 'Enable record numbering' }).check()
    await editDialog.getByLabel('Prefix', { exact: true }).fill(behavior.recordNumberPrefix)

    await editDialog.getByRole('checkbox', { name: 'Enable effective date' }).check()
    await editDialog.getByTestId('behavior-effective-date-select').locator('..').click()
    await selectDialogOption(page, behavior.effectiveDateFieldCodename)

    await editDialog.getByRole('combobox', { name: 'Immutability', exact: true }).click()
    await selectDialogOption(page, behavior.immutability === 'posted' ? 'Posted records' : behavior.immutability)

    const updateResponse = waitForSettledMutationResponse(
        page,
        (response) =>
            response.request().method() === 'PATCH' &&
            (response.url().endsWith(`/api/v1/metahub/${metahubId}/entity/${operationId}`) ||
                response.url().endsWith(`/api/v1/metahub/${metahubId}/entities/object/instance/${operationId}`)),
        { label: `Saving ${operationName} record behavior`, timeout: 120_000 }
    )
    await editDialog.getByTestId(entityDialogSelectors.submitButton).click()
    await parseJsonResponse<CreatedEntityResponse>(await updateResponse, `Saving ${operationName} record behavior`)
    await expect(editDialog).toHaveCount(0)

    let recordBehavior: Record<string, unknown> | null = null
    await expect
        .poll(
            async () => {
                const payload = (await listObjectCollections(api, metahubId, { limit: 200, offset: 0 })) as {
                    items?: Array<{ id?: string; codename?: unknown; config?: Record<string, unknown> | null }>
                }
                const match = payload.items?.find((item) => readCodenameText(item.codename) === behavior.objectCodename)
                const config = match?.config
                recordBehavior =
                    config && typeof config === 'object' && !Array.isArray(config)
                        ? (config.recordBehavior as Record<string, unknown>) ?? null
                        : null
                return operationBehaviorMatchesPlan(recordBehavior, behavior)
            },
            { timeout: AUTHORING_TIMEOUT_MS, message: `${operationName} recordBehavior must persist every planned value` }
        )
        .toBe(true)
    if (!recordBehavior) throw new Error(`${operationName} recordBehavior config did not persist`)
}

export const addFlightStationMarketComponentsThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    definitions: StepParamsByType['addFlightStationMarketComponents']
): Promise<void> => {
    const flightStationId = await resolveObjectIdByCodename(api, metahubId, definitions.objectCodename)
    // FlightStation carries no components before this step, so both market
    // components hit the UI's forced-first-component rule; the plan declares them required.
    await createObjectComponentsThroughBrowser(page, api, metahubId, flightStationId, definitions.components)
}

export const seedEconomyRowsThroughApi = async (api: ApiContext, metahubId: string, rows: EconomySeedRowDefinition[]): Promise<void> => {
    const referenceCache = new Map<string, string>()
    for (const row of rows) {
        const objectId = await resolveObjectIdByCodename(api, metahubId, row.objectCodename)
        const data = (await resolveSeedEnumerationReferences(api, metahubId, row.data, referenceCache)) as Record<string, unknown>
        try {
            await createRecord(api, metahubId, objectId, { data })
        } catch (error) {
            throw new Error(`Seeding planned economy row ${row.key} failed: ${error instanceof Error ? error.message : String(error)}`)
        }
    }
}
