import fs from 'node:fs'
import path from 'node:path'
import type { Page, TestInfo } from '@playwright/test'
import type { PlayCanvasRuntimeManifest } from '@universo-react/types'
import { createCodenameVLC, createLocalizedContent, updateLocalizedContentLocale } from '@universo-react/utils'
import { expect } from '../../fixtures/test'
import {
    getMetahub,
    getMetahubLayout,
    getTemplate,
    listLayouts,
    listMetahubModules,
    listObjectCollections,
    updateLayout,
    updateMetahub
} from '../backend/api-session.mjs'
import { expectNoPageHorizontalOverflow, expectRuntimeUxViewportMatrix } from '../browser/runtimeUx'
import { resolvePathInsideRepository } from '../fixtureOutputPath'
import {
    authorMmoommNativeSceneScriptBindingsThroughEditorAndExpectReload,
    authorMmoommScriptAssetsThroughEditor
} from '../mmoommPlaycanvasScriptAuthoring'
import { exportMetahubSnapshotThroughBrowser } from '../mmoommPlaycanvasSceneAuthoring'
import { expectMmoommCanvasPainted } from '../mmoommRuntimeProof.canvas'
import { expectPlayCanvasEditorIframeLoaded } from '../playcanvasEditorAuthoring'
import { assertMmoommSceneScriptBindingsProjection } from '../mmoomm-app-export/mmoommShadowBindings'
import {
    addFlightStationMarketComponentsThroughBrowser,
    authorWelcomePageThroughBrowser,
    configureEconomyRegistersThroughBrowser,
    configureOperationPostingThroughBrowser,
    connectPackageThroughBrowser,
    createEconomyConstantsThroughBrowser,
    createEconomyEnumerationsThroughBrowser,
    createEconomyObjectsThroughBrowser,
    createMetahubThroughBrowser,
    createMiningEnumerationAndConstantsThroughBrowser,
    createMiningObjectsThroughBrowser,
    createMovementCommandsThroughBrowser,
    createObjectCollectionsThroughBrowser,
    createProjectInstanceAndBindThroughBrowser,
    createRuntimeModuleThroughBrowser,
    createSimulationConstantsThroughBrowser,
    deleteExistingCanonicalMmoommMetahubs,
    seedAsteroidRowsThroughApi,
    seedEconomyRowsThroughApi
} from '../mmoomm-app-export/metahub-authoring'
import {
    configureRuntimeLayoutThroughBrowser,
    createPublishedRuntimeBeforeExport,
    createScopedDashboardLayout,
    openFullscreenEditorThroughBrowser,
    publishPlayCanvasProjectThroughBrowser,
    setEditorDefaultProjectThroughBrowser
} from '../mmoomm-app-export/runtime-authoring'
import {
    apiGet,
    apiSend,
    readCodenameText,
    readLocalizedContent,
    requirePlayCanvasProjectByName,
    requirePublishedManifestForProject,
    expectFullscreenEditorProject
} from '../mmoomm-app-export/shared'
import type { ApiContext, PublishedRuntimeManifestSummary, TargetedPublishedRuntimeManifestSummary } from '../mmoomm-app-export/shared'
import {
    fetchPlayCanvasEditorCompatibilityConfig,
    readPlayCanvasEditorCompatibilityScene,
    saveSerializedPlayCanvasEditorSceneThroughCompatibilityRest
} from '../playcanvasEditorAuthoring'
import { createMmoommShadowScreenshotCapture } from './capture-screenshots'
import { completeMmoommFirstFlight } from '../mmoommFirstFlight'
import { saveMmoommPilotPreferencesThroughUi } from '../mmoommPilotPreferencesProof'
import type { RuntimeUxScreenshotEvidence } from '../browser/captureRuntimeUxScreenshot'
import { assertPlanExport } from './export-contract'
import { createDomainObjectsThroughBrowser, seedDomainRowsThroughApi } from './domain-authoring'
import { validateMmoommShadowPlan } from './plan-validation'
import { assertShadowPrimitiveCompatibility } from './primitive-contract'
import { MmoommShadowStepContext, type MmoommShadowRunResult } from './step-context'
import {
    paramsFor,
    type LocalizedText,
    type MmoommShadowPlan,
    type MmoommShadowPlanStep,
    type ProjectDefinition,
    type RuntimeProjectVerification,
    type SceneDefinition
} from './types'

type LayoutSummary = { id?: string; name?: unknown; isDefault?: boolean; baseLayoutId?: string | null; scopeEntityId?: string | null }
type ObjectSummary = { id?: string; codename?: unknown }
type ScriptAssetSummary = { id?: string; scriptName?: string; parseStatus?: string }

export type RunMmoommShadowPlanOptions = {
    page: Page
    api: ApiContext
    plan: MmoommShadowPlan
    planPath: string
    planSha256: string
    runId: string
    testInfo: TestInfo
}

const requireString = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} did not resolve a durable identity`)
    return value
}

const requireOkJson = async <T>(response: Response, label: string): Promise<T> => {
    const body = await response.text()
    if (!response.ok) throw new Error(`${label} failed with ${response.status} ${response.statusText}: ${body}`)
    return JSON.parse(body) as T
}

const stepByType = (plan: MmoommShadowPlan, type: MmoommShadowPlanStep['type']): MmoommShadowPlanStep => {
    const step = plan.steps.find((candidate) => candidate.type === type)
    if (!step) throw new Error(`Validated shadow plan is missing ${type}`)
    return step
}

const projectDefinitions = (plan: MmoommShadowPlan): ProjectDefinition[] =>
    paramsFor(stepByType(plan, 'createProject'), 'createProject').projects
const sceneDefinitions = (plan: MmoommShadowPlan): SceneDefinition[] => paramsFor(stepByType(plan, 'authorScene'), 'authorScene').scenes
const runtimeVerifications = (plan: MmoommShadowPlan): RuntimeProjectVerification[] =>
    paramsFor(stepByType(plan, 'verifyRuntime'), 'verifyRuntime').projects
const economyObjects = (plan: MmoommShadowPlan) => paramsFor(stepByType(plan, 'createEconomyObjects'), 'createEconomyObjects').objects
const operationBehavior = (plan: MmoommShadowPlan) =>
    paramsFor(stepByType(plan, 'configureOperationPosting'), 'configureOperationPosting').behavior

const localizedSnapshotText = (value: LocalizedText) => updateLocalizedContentLocale(createLocalizedContent('en', value.en), 'ru', value.ru)

const expectPersistedScenePreservesProductPayload = (actual: unknown, expected: Record<string, unknown>, label: string): void => {
    expect(actual, `${label} must persist a scene payload`).toBeTruthy()
    expect(Array.isArray(actual), `${label} scene payload must be an object`).toBe(false)
    expect(typeof actual, `${label} scene payload must be an object`).toBe('object')

    const actualPayload = actual as Record<string, unknown>
    expect(actualPayload, `${label} must preserve all product-authored top-level fields`).toMatchObject({
        ...expected,
        entities: expect.any(Array)
    })

    const expectedEntities = Array.isArray(expected.entities) ? expected.entities : []
    const actualEntities = Array.isArray(actualPayload.entities) ? actualPayload.entities : []
    const entityId = (entity: unknown): string | null => {
        if (!entity || typeof entity !== 'object' || Array.isArray(entity)) return null
        const id = (entity as Record<string, unknown>).id
        return typeof id === 'string' && id.length > 0 ? id : null
    }
    const expectedIds = expectedEntities.map(entityId)
    const actualIds = actualEntities.map(entityId)
    expect(
        expectedIds.every((id): id is string => id !== null),
        `${label} product scene entity IDs must be valid`
    ).toBe(true)
    expect(
        actualIds.every((id): id is string => id !== null),
        `${label} persisted scene entity IDs must be valid`
    ).toBe(true)
    expect([...actualIds].sort(), `${label} must preserve the exact product scene entity set`).toEqual([...expectedIds].sort())

    for (const expectedEntity of expectedEntities) {
        const id = entityId(expectedEntity)
        if (!id) continue
        const persistedEntity = actualEntities.find((candidate) => entityId(candidate) === id)
        expect(persistedEntity, `${label} must preserve product entity ${id}`).toMatchObject(expectedEntity as Record<string, unknown>)
    }
}

const listProjectManifests = async (api: ApiContext, metahubId: string): Promise<PublishedRuntimeManifestSummary[]> => {
    const response = await apiGet(api, `/api/v1/metahub/${metahubId}/playcanvas/published-runtime-manifests`)
    const payload = await requireOkJson<{ items?: PublishedRuntimeManifestSummary[] }>(response, 'Reading published runtime manifests')
    return payload.items ?? []
}

const assertManifestScripts = (manifest: PlayCanvasRuntimeManifest, project: RuntimeProjectVerification): void => {
    if (project.expectNoScripts === true && project.expectedScriptNames.length !== 0) {
        throw new Error(`Runtime verification for ${project.projectCodename} contradicts expectNoScripts`)
    }
    const actual = [...new Set((manifest.scripts ?? []).map((script) => script.scriptName))].sort()
    const expected = [...project.expectedScriptNames].sort()
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(
            `Published scripts for ${project.projectCodename} differ from the plan: expected ${expected.join(', ')}, received ${actual.join(
                ', '
            )}`
        )
    }
}

const resolveDefaultLayout = async (api: ApiContext, metahubId: string): Promise<LayoutSummary & { id: string }> => {
    const payload = await listLayouts(api, metahubId)
    const items: LayoutSummary[] = Array.isArray(payload?.items) ? payload.items : Array.isArray(payload) ? payload : []
    const layout = items.find((item) => item.isDefault === true) ?? items[0]
    if (!layout?.id) throw new Error('Shadow adapter could not resolve the template default layout')
    return layout as LayoutSummary & { id: string }
}

const runAuthorScene = async (options: RunMmoommShadowPlanOptions, context: MmoommShadowStepContext): Promise<void> => {
    const { page, api, plan } = options
    const metahubId = context.requireMetahubId()
    const definitions = sceneDefinitions(plan)
    for (const project of projectDefinitions(plan)) {
        const projectScenes = definitions.filter((scene) => scene.projectCodename === project.codename)
        if (projectScenes.length !== 1) throw new Error(`Shadow project ${project.codename} must have exactly one base scene`)
        await setEditorDefaultProjectThroughBrowser(page, metahubId, project.name.en)
        const projectId = context.requireProjectId(project.codename)
        const editorPage = await openFullscreenEditorThroughBrowser(page, metahubId, projectId)
        try {
            await expectFullscreenEditorProject(editorPage, metahubId, projectId, `${project.name.en} shadow Editor`)
            await expectPlayCanvasEditorIframeLoaded(editorPage)
            const config = await fetchPlayCanvasEditorCompatibilityConfig(editorPage, metahubId)
            const sceneId = requireString(config.defaultSceneId, `${project.name.en} default scene`)
            const scene = projectScenes[0]
            await saveSerializedPlayCanvasEditorSceneThroughCompatibilityRest(editorPage, metahubId, scene.payload, {
                sceneId,
                sceneCodename: scene.codename,
                sceneName: scene.name
            })
            const persisted = (await readPlayCanvasEditorCompatibilityScene(editorPage, config, sceneId)) as {
                item?: { payload?: unknown }
            }
            expectPersistedScenePreservesProductPayload(
                persisted.item?.payload,
                scene.payload,
                `${project.name.en}/${scene.codename} base payload`
            )
            const scenesResponse = await apiGet(api, `/api/v1/metahub/${metahubId}/playcanvas/projects/${projectId}/scenes`)
            const scenesPayload = await requireOkJson<{
                items?: Array<{ id?: string; codename?: unknown; displayName?: unknown }>
            }>(scenesResponse, 'Resolving authored PlayCanvas scene identities')
            const persistedScene = scenesPayload.items?.find((item) => item.id === sceneId)
            expect(readCodenameText(persistedScene?.codename), `${project.name.en}/${scene.codename} codename must persist`).toBe(
                scene.codename
            )
            expect(readLocalizedContent(persistedScene?.displayName, 'en'), `${project.name.en}/${scene.codename} name must persist`).toBe(
                scene.name.en
            )
            expect(
                readLocalizedContent(persistedScene?.displayName, 'ru'),
                `${project.name.en}/${scene.codename} Russian name must persist`
            ).toBe(scene.name.ru)
            context.setSceneId(project.codename, scene.codename, sceneId)
            await editorPage.reload({ waitUntil: 'domcontentloaded' })
            await expectPlayCanvasEditorIframeLoaded(editorPage, 'en', { readyTimeoutMs: 150_000 })
        } finally {
            await editorPage.close()
        }
    }
}

const runAuthorScripts = async (
    options: RunMmoommShadowPlanOptions,
    context: MmoommShadowStepContext,
    step: MmoommShadowPlanStep
): Promise<void> => {
    const { page, api } = options
    const params = paramsFor(step, 'authorScripts')
    const project = projectDefinitions(options.plan).find((candidate) => candidate.codename === params.projectCodename)
    if (!project) throw new Error('Shadow script project is not defined')
    const metahubId = context.requireMetahubId()
    const projectId = context.requireProjectId(project.codename)
    await setEditorDefaultProjectThroughBrowser(page, metahubId, project.name.en)
    const editorPage = await openFullscreenEditorThroughBrowser(page, metahubId, projectId)
    try {
        await expectFullscreenEditorProject(editorPage, metahubId, projectId, `${project.name.en} script Editor`)
        await authorMmoommScriptAssetsThroughEditor(
            editorPage,
            params.scripts.map((script) => ({
                filename: path.basename(script.source.file),
                scriptName: script.scriptName,
                source: script.source.text
            }))
        )
    } finally {
        await editorPage.close()
    }
    const response = await apiGet(api, `/api/v1/metahub/${metahubId}/playcanvas/projects/${projectId}/script-assets`)
    const payload = await requireOkJson<{ items?: ScriptAssetSummary[] }>(response, 'Resolving durable script asset ids')
    for (const script of params.scripts) {
        const matches = (payload.items ?? []).filter((asset) => asset.scriptName === script.scriptName)
        if (matches.length !== 1) throw new Error(`Expected one durable script asset for ${script.scriptName}, received ${matches.length}`)
        const asset = matches[0]
        if (!asset.parseStatus || !['ready', 'parsed', 'valid'].includes(asset.parseStatus)) {
            throw new Error(`Script ${script.scriptName} has a missing or unsuccessful parse status: ${asset.parseStatus ?? '(missing)'}`)
        }
        context.setScriptAsset(script.scriptName, {
            id: requireString(asset.id, `Script ${script.scriptName}`),
            scriptName: script.scriptName
        })
    }
}

const runBindSceneScripts = async (
    options: RunMmoommShadowPlanOptions,
    context: MmoommShadowStepContext,
    step: MmoommShadowPlanStep
): Promise<void> => {
    const { page, api } = options
    const params = paramsFor(step, 'bindSceneScripts')
    const scene = context.requireScene(params.projectCodename, params.sceneCodename)
    const project = projectDefinitions(options.plan).find((candidate) => candidate.codename === params.projectCodename)
    if (!project) throw new Error('Shadow binding project is not defined')
    const metahubId = context.requireMetahubId()
    const definition = sceneDefinitions(options.plan).find(
        (candidate) => candidate.projectCodename === params.projectCodename && candidate.codename === params.sceneCodename
    )
    const entityIds = new Set((definition?.payload.entities as Array<{ id?: unknown }> | undefined)?.map((entity) => entity.id) ?? [])
    for (const binding of params.bindings) {
        if (!entityIds.has(binding.sceneEntityStableId))
            throw new Error(`Shadow binding references missing scene entity ${binding.sceneEntityStableId}`)
    }
    await setEditorDefaultProjectThroughBrowser(page, metahubId, project.name.en)
    const editorPage = await openFullscreenEditorThroughBrowser(page, metahubId, scene.projectId)
    try {
        await expectFullscreenEditorProject(editorPage, metahubId, scene.projectId, `${project.name.en} binding Editor`)
        const nativeBindings = await authorMmoommNativeSceneScriptBindingsThroughEditorAndExpectReload(
            editorPage,
            metahubId,
            params.bindings
        )
        await assertMmoommSceneScriptBindingsProjection({
            api,
            metahubId,
            projectId: scene.projectId,
            sceneId: scene.sceneId,
            bindings: nativeBindings,
            scriptAssets: context.requireScriptAssets(params.bindings.map((binding) => binding.scriptName))
        })
    } finally {
        await editorPage.close()
    }
}

const runPublishProjects = async (
    options: RunMmoommShadowPlanOptions,
    context: MmoommShadowStepContext,
    step: MmoommShadowPlanStep
): Promise<void> => {
    const { page, api, plan } = options
    const params = paramsFor(step, 'publishProjects')
    const metahubId = context.requireMetahubId()
    for (const codename of params.projectCodenames) {
        const project = projectDefinitions(plan).find((candidate) => candidate.codename === codename)
        if (!project) throw new Error(`Shadow publish project ${codename} is not defined`)
        await publishPlayCanvasProjectThroughBrowser(page, api, metahubId, project.name.en)
    }
    const published = await listProjectManifests(api, metahubId)
    for (const codename of params.projectCodenames) {
        const projectId = context.requireProjectId(codename)
        const project = projectDefinitions(plan).find((candidate) => candidate.codename === codename)!
        const manifest = requirePublishedManifestForProject(published, projectId, project.name.en)
        const verification = runtimeVerifications(plan).find((candidate) => candidate.projectCodename === codename)
        if (!verification) throw new Error(`Shadow project ${codename} has no runtime script expectation`)
        assertManifestScripts(manifest, verification)
        context.setManifest(codename, manifest)
    }
}

const runCreateLayouts = async (
    options: RunMmoommShadowPlanOptions,
    context: MmoommShadowStepContext,
    step: MmoommShadowPlanStep
): Promise<void> => {
    const { api } = options
    const params = paramsFor(step, 'createLayouts')
    const metahubId = context.requireMetahubId()
    const base = await resolveDefaultLayout(api, metahubId)
    const currentBase = (await getMetahubLayout(api, metahubId, base.id)) as { version?: number; name?: unknown }
    await updateLayout(api, metahubId, base.id, {
        name: params.baseLayout.name,
        namePrimaryLocale: 'en',
        expectedVersion: currentBase.version
    })
    context.setLayoutId(params.baseLayout.key, base.id)
    const objects = (await listObjectCollections(api, metahubId, { limit: 100, offset: 0 })) as { items?: ObjectSummary[] }
    for (const definition of params.scopedLayouts) {
        const scope = objects.items?.find((item) => readCodenameText(item.codename) === definition.scopeObjectCodename)
        const scopeEntityId = requireString(scope?.id, `Scoped layout object ${definition.scopeObjectCodename}`)
        const layoutId = await createScopedDashboardLayout(api, metahubId, base.id, scopeEntityId, definition.name, {
            behaviorConfig: definition.behaviorConfig
        })
        context.setLayoutId(definition.key, layoutId)
    }
}

const runConfigureRuntimeLayout = async (
    options: RunMmoommShadowPlanOptions,
    context: MmoommShadowStepContext,
    step: MmoommShadowPlanStep
): Promise<void> => {
    const { page, api, plan } = options
    const params = paramsFor(step, 'configureRuntimeLayout')
    const metahubId = context.requireMetahubId()
    const targetedManifest = (widget: (typeof params.widgets)[number]): TargetedPublishedRuntimeManifestSummary => {
        const project = projectDefinitions(plan).find((candidate) => candidate.codename === widget.projectCodename)
        if (!project) throw new Error('Shadow layout widget project is not defined')
        context.requireScene(widget.projectCodename, widget.sceneCodename)
        return { ...context.requireManifest(widget.projectCodename), projectName: project.name.en }
    }
    const firstWidget = params.widgets[0]
    const secondWidget = params.widgets[1] ?? firstWidget
    if (!firstWidget || !secondWidget) throw new Error('Shadow runtime layout has no planned widgets')
    const postingModule = paramsFor(stepByType(plan, 'createEconomyPostingModule'), 'createEconomyPostingModule')
    const runtimeModules = paramsFor(stepByType(plan, 'createRuntimeModules'), 'createRuntimeModules').modules
    const realtimeServerModuleNames = Object.fromEntries(
        [postingModule, ...runtimeModules].map((module) => [module.codename, module.name.en])
    )
    await configureRuntimeLayoutThroughBrowser(page, api, metahubId, context.requireLayoutId(params.baseLayoutKey), {
        welcome: params.welcome,
        widgets: params.widgets,
        layoutIds: Object.fromEntries(params.widgets.map((widget) => [widget.layoutKey, context.requireLayoutId(widget.layoutKey)])),
        runtimeManifests: Object.fromEntries(params.widgets.map((widget) => [widget.projectCodename, targetedManifest(widget)])),
        realtimeServerModuleNames
    })
    for (const widget of params.widgets) {
        if (widget.realtimeServerModuleCodename) context.requireRuntimeModuleId(widget.realtimeServerModuleCodename)
    }
}

const runVerifyRuntime = async (
    options: RunMmoommShadowPlanOptions,
    context: MmoommShadowStepContext,
    step: MmoommShadowPlanStep
): Promise<void> => {
    const { page, api, plan, testInfo } = options
    const params = paramsFor(step, 'verifyRuntime')
    const { applicationId } = context.requirePublishedRuntime()
    const layouts = paramsFor(stepByType(plan, 'createLayouts'), 'createLayouts')
    const scopedLayoutIds = layouts.scopedLayouts.map((layout) => context.requireLayoutId(layout.key))
    const response = await apiGet(api, `/api/v1/applications/${applicationId}/layouts?limit=100&offset=0`)
    const payload = await requireOkJson<{ items?: Array<{ id?: string; sourceLayoutId?: string }> }>(
        response,
        'Reading synchronized application layouts'
    )
    const synchronizedScoped = (payload.items ?? []).filter(
        (layout) => layout.sourceLayoutId && scopedLayoutIds.includes(layout.sourceLayoutId)
    )
    if (synchronizedScoped.length !== params.scopedLayoutCount || params.scopedLayoutCount !== scopedLayoutIds.length) {
        throw new Error(`Shadow runtime expected ${params.scopedLayoutCount} scoped layouts, received ${synchronizedScoped.length}`)
    }
    for (const project of params.projects) assertManifestScripts(context.requireManifest(project.projectCodename), project)

    const mainProject = params.projects.find((project) => project.expectedScriptNames.length > 0)
    const labProject = params.projects.find((project) => project.expectNoScripts === true)
    if (!mainProject || !labProject) throw new Error('Shadow runtime proof requires planned main and script-free projects')
    const mainProjectName = projectDefinitions(plan).find((project) => project.codename === mainProject.projectCodename)!.name.en
    const labProjectName = projectDefinitions(plan).find((project) => project.codename === labProject.projectCodename)!.name.en
    const runtimeLayoutsResponse = await apiGet(api, `/api/v1/applications/${applicationId}/layouts?limit=100&offset=0`)
    const runtimeLayoutsPayload = await requireOkJson<{
        items?: Array<{
            templateKey?: string
            scopeEntityId?: string | null
            isDefault?: boolean
            config?: { runtimeManifest?: { projectId?: string; sceneId?: string | null; checksum?: string } }
        }>
    }>(runtimeLayoutsResponse, 'Reading PlayCanvas application layouts')
    const runtimeLayouts = runtimeLayoutsPayload.items ?? []
    const primaryManifest = context.requireManifest(mainProject.projectCodename)
    const defaultPlayCanvasLayout = runtimeLayouts.find(
        (layout) => layout.templateKey === 'playcanvas' && (layout.scopeEntityId ?? null) === null && layout.isDefault === true
    )
    if (!defaultPlayCanvasLayout) throw new Error('The generated MMOOMM application must default to its full-window PlayCanvas template')
    const primaryBinding = defaultPlayCanvasLayout.config?.runtimeManifest
    if (
        primaryBinding?.projectId !== primaryManifest.projectId ||
        primaryBinding.sceneId !== (primaryManifest.sceneId ?? null) ||
        primaryBinding.checksum !== primaryManifest.checksum
    ) {
        throw new Error('The default PlayCanvas application layout must pin the primary MMOOMM published scene')
    }
    const labManifest = context.requireManifest(labProject.projectCodename)
    const labLayout = runtimeLayouts.find((layout) => {
        const binding = layout.config?.runtimeManifest
        return (
            layout.templateKey === 'playcanvas' &&
            typeof layout.scopeEntityId === 'string' &&
            layout.isDefault === true &&
            binding?.projectId === labManifest.projectId &&
            binding.sceneId === (labManifest.sceneId ?? null) &&
            binding.checksum === labManifest.checksum
        )
    })
    if (!labLayout?.scopeEntityId) throw new Error('The script-free Visual Linkup Lab must have its own PlayCanvas application layout')
    const screenshots: RuntimeUxScreenshotEvidence[] = []
    const captureMainScreenshot = createMmoommShadowScreenshotCapture({
        page,
        testInfo,
        runId: context.runId,
        label: 'mmoomm-space-playcanvas-runtime',
        locale: 'en',
        theme: 'light'
    })
    const captureLabScreenshot = createMmoommShadowScreenshotCapture({
        page,
        testInfo,
        runId: context.runId,
        label: 'mmoomm-visual-lab-playcanvas-runtime',
        locale: 'en',
        theme: 'light'
    })
    await page.goto(`/a/${applicationId}?locale=en&themeVariant=light`)
    const mainRuntime = page.locator('[data-playcanvas-runtime]')
    await completeMmoommFirstFlight(page, `${mainProjectName} shadow runtime`, 'required')
    await expectRuntimeUxViewportMatrix(page, `${mainProjectName} shadow runtime plan viewports`, {
        viewports: params.viewports,
        beforeEachViewport: async () => {
            await expect(mainRuntime, `${mainProjectName} must render through the PlayCanvas application template`).toBeVisible()
            await expect(
                page.locator('[class^="Mui"], [class*=" Mui"]'),
                'The published MMOOMM runtime must not render MUI surfaces'
            ).toHaveCount(0)
            const gameUi = mainRuntime.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui')
            await expect(gameUi).toBeVisible()
            await expect(gameUi.locator('.pcui-button').first()).toBeVisible()
            await expect(mainRuntime.locator('canvas')).toHaveAttribute('data-local-ship-id-assigned', 'true')
            await expect(mainRuntime.getByText('Realtime connected', { exact: true })).toBeVisible()
            await expectMmoommCanvasPainted(page, mainRuntime.locator('canvas'))
            await expectNoPageHorizontalOverflow(page, `${mainProjectName} shadow runtime plan viewport`)
        },
        afterEachViewport: async (viewport) => {
            screenshots.push(await captureMainScreenshot(viewport))
        }
    })
    await saveMmoommPilotPreferencesThroughUi(page, `${mainProjectName} shadow pilot preferences`)
    const labQuery = new URLSearchParams({
        targetKind: 'object',
        entityTypeId: labLayout.scopeEntityId,
        locale: 'en',
        themeVariant: 'light'
    })
    await page.goto(`/a/${applicationId}?${labQuery.toString()}`)
    const labRuntime = page.locator('[data-playcanvas-runtime]')
    await expectRuntimeUxViewportMatrix(page, `${labProjectName} shadow script-free plan viewports`, {
        viewports: params.viewports,
        beforeEachViewport: async () => {
            await expect(labRuntime, `${labProjectName} must render through the PlayCanvas application template`).toBeVisible()
            await expect(
                page.locator('[class^="Mui"], [class*=" Mui"]'),
                'The published MMOOMM runtime must not render MUI surfaces'
            ).toHaveCount(0)
            await expectMmoommCanvasPainted(page, labRuntime.locator('canvas'))
            await expectNoPageHorizontalOverflow(page, `${labProjectName} shadow script-free plan viewport`)
        },
        afterEachViewport: async (viewport) => {
            screenshots.push(await captureLabScreenshot(viewport))
        }
    })
    context.setRuntimeVerification(params.scopedLayoutCount, params.viewports)
    await testInfo.attach('mmoomm-shadow-runtime-verification.json', {
        body: Buffer.from(
            JSON.stringify(
                {
                    applicationId,
                    scopedLayoutCount: synchronizedScoped.length,
                    runtimeTemplate: 'playcanvas',
                    projects: params.projects,
                    viewports: params.viewports,
                    screenshots
                },
                null,
                2
            )
        ),
        contentType: 'application/json'
    })
}

const runExportSnapshot = async (
    options: RunMmoommShadowPlanOptions,
    context: MmoommShadowStepContext,
    step: MmoommShadowPlanStep
): Promise<void> => {
    const { page, testInfo, plan, planPath } = options
    const params = paramsFor(step, 'exportSnapshot')
    const relativeDir = path.join('tools', 'testing', 'e2e', '.artifacts', 'mmoomm-shadow', context.runId)
    const runDir = resolvePathInsideRepository(relativeDir, 'MMOOMM shadow run directory')
    const snapshotPath = resolvePathInsideRepository(path.join(relativeDir, 'snapshot.json'), 'MMOOMM shadow snapshot')
    const evidencePath = resolvePathInsideRepository(path.join(relativeDir, 'evidence.json'), 'MMOOMM shadow evidence')
    const downloadPath = resolvePathInsideRepository(path.join(relativeDir, 'platformo-export.download.json'), 'MMOOMM shadow download')
    fs.mkdirSync(runDir, { recursive: true })
    const envelope = await exportMetahubSnapshotThroughBrowser(page, context.requireMetahubId(), downloadPath)
    const identity = paramsFor(stepByType(plan, 'createMetahub'), 'createMetahub')
    assertPlanExport(envelope, params, plan)
    fs.writeFileSync(snapshotPath, `${JSON.stringify(envelope, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    const configuredGeneratedPath = process.env.MMOOMM_SHADOW_GENERATED_FIXTURE_PATH?.trim()
    const generatedFixturePath = configuredGeneratedPath
        ? resolvePathInsideRepository(configuredGeneratedPath, 'MMOOMM shadow generated fixture')
        : snapshotPath
    if (configuredGeneratedPath) {
        fs.mkdirSync(path.dirname(generatedFixturePath), { recursive: true })
        fs.copyFileSync(snapshotPath, generatedFixturePath)
    }
    context.setArtifact({ snapshotPath, evidencePath })
    const result = context.toResult()
    const evidence = {
        kind: 'platformo-mmoomm-shadow-generator-evidence',
        stage: 'P8-canonical-shadow-generator',
        canonicalCutover: true,
        notice: 'The validated product CLI plan is the sole MMOOMM fixture generator authority.',
        runId: context.runId,
        planPath,
        planSha256: context.planSha256,
        product: plan.product,
        productVersion: plan.productVersion,
        platformCompatibility: plan.platformCompatibility,
        completedStepIds: plan.steps.map((entry) => entry.id),
        metahub: identity,
        result,
        generatedFixturePath,
        snapshotHash: envelope.snapshotHash,
        validated: { platformoEnvelope: true, planExportContract: true, trackedFixtureWritten: false }
    }
    fs.writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    await testInfo.attach('mmoomm-shadow-evidence.json', {
        body: Buffer.from(JSON.stringify(evidence, null, 2)),
        contentType: 'application/json'
    })
}

/** Executes one already-validated step; exported for focused dispatcher coverage. */
export const executeStep = async (
    options: RunMmoommShadowPlanOptions,
    context: MmoommShadowStepContext,
    step: MmoommShadowPlanStep
): Promise<void> => {
    const { page, api } = options
    if (step.type === 'deleteCanonicalMmoommMetahubs') {
        const params = paramsFor(step, 'deleteCanonicalMmoommMetahubs')
        await deleteExistingCanonicalMmoommMetahubs(
            api,
            params.codenames.map((codename, index) => ({ name: params.names[index].en, codename }))
        )
        return
    }
    if (step.type === 'createMetahub') {
        const identity = paramsFor(step, 'createMetahub')
        const id = await createMetahubThroughBrowser(page, {
            name: identity.name.en,
            codename: identity.codename,
            description: identity.description.en,
            template: identity.template
        })
        await updateMetahub(api, id, {
            name: identity.name,
            namePrimaryLocale: 'en',
            description: identity.description,
            codename: createCodenameVLC('en', identity.codename)
        })
        const persisted = await getMetahub(api, id)
        expect(readLocalizedContent(persisted.name, 'en')).toBe(identity.name.en)
        expect(readLocalizedContent(persisted.name, 'ru')).toBe(identity.name.ru)
        expect(readLocalizedContent(persisted.description, 'en')).toBe(identity.description.en)
        expect(readLocalizedContent(persisted.description, 'ru')).toBe(identity.description.ru)
        expect(readCodenameText(persisted.codename)).toBe(identity.codename)
        const template = await getTemplate(api, persisted.templateId)
        expect(readCodenameText(template?.codename), 'Created metahub must retain the planned template').toBe(identity.template)
        context.setMetahubId(id)
        return
    }
    const metahubId = context.requireMetahubId()
    switch (step.type) {
        case 'connectPackages':
            await page.goto(`/metahub/${metahubId}/resources`)
            await expect(page.getByRole('heading', { name: 'Resources' })).toBeVisible()
            for (const entry of paramsFor(step, 'connectPackages').packages) {
                await connectPackageThroughBrowser(page, entry.label, { api, metahubId, expected: entry })
            }
            return
        case 'createProject':
            for (const project of paramsFor(step, 'createProject').projects) {
                const id = await createProjectInstanceAndBindThroughBrowser(page, api, project.name.en, metahubId, {
                    instanceCodename: project.codename
                })
                const localizedProjectResponse = await apiSend(api, 'PATCH', `/api/v1/metahub/${metahubId}/playcanvas/projects/${id}`, {
                    displayName: localizedSnapshotText(project.name)
                })
                if (!localizedProjectResponse.ok) {
                    throw new Error(
                        `Localizing PlayCanvas project ${project.codename} failed with ${
                            localizedProjectResponse.status
                        } ${await localizedProjectResponse.text()}`
                    )
                }
                const persistedProject = await requirePlayCanvasProjectByName(api, metahubId, project.name.en)
                expect(persistedProject.id).toBe(id)
                expect(readLocalizedContent(persistedProject.displayName, 'ru')).toBe(project.name.ru)
                context.setProjectId(project.codename, requireString(id, `Project ${project.codename}`))
            }
            return
        case 'setDefaultProject': {
            const codename = paramsFor(step, 'setDefaultProject').projectCodename
            const project = projectDefinitions(options.plan).find((candidate) => candidate.codename === codename)!
            await setEditorDefaultProjectThroughBrowser(page, metahubId, project.name.en)
            return
        }
        case 'authorScene':
            return runAuthorScene(options, context)
        case 'createObjectCollections':
            await createObjectCollectionsThroughBrowser(page, metahubId, api, paramsFor(step, 'createObjectCollections').objects)
            return
        case 'createMovementCommands':
            await createMovementCommandsThroughBrowser(page, metahubId, api, paramsFor(step, 'createMovementCommands'))
            return
        case 'createSimulationConstants':
            await createSimulationConstantsThroughBrowser(page, metahubId, api, paramsFor(step, 'createSimulationConstants'))
            return
        case 'authorWelcomePage':
            await authorWelcomePageThroughBrowser(page, api, metahubId, paramsFor(step, 'authorWelcomePage'))
            return
        case 'createEconomyEnumerations':
            await createEconomyEnumerationsThroughBrowser(page, metahubId, api, paramsFor(step, 'createEconomyEnumerations').enumerations)
            return
        case 'createEconomyConstants':
            await createEconomyConstantsThroughBrowser(page, metahubId, api, paramsFor(step, 'createEconomyConstants').constants)
            return
        case 'createEconomyObjects': {
            const params = paramsFor(step, 'createEconomyObjects')
            const ids = await createEconomyObjectsThroughBrowser(page, api, metahubId, params.objects)
            for (const [codename, id] of Object.entries(ids.objectIds)) context.setEconomyObjectId(codename, id)
            context.setOperationId(context.requireEconomyObjectId(operationBehavior(options.plan).objectCodename))
            return
        }
        case 'configureEconomyRegisters':
            await configureEconomyRegistersThroughBrowser(page, api, metahubId, paramsFor(step, 'configureEconomyRegisters').registers)
            return
        case 'createEconomyPostingModule': {
            const params = paramsFor(step, 'createEconomyPostingModule')
            const attachedToId = context.requireEconomyObjectId(params.attachedToObjectCodename)
            const moduleId = await createRuntimeModuleThroughBrowser(page, api, metahubId, {
                name: params.name.en,
                localizedName: params.name,
                codename: params.codename,
                role: params.role,
                scope: params.scope,
                capabilities: params.capabilities,
                sourceCode: params.source.text
            })
            const attachResponse = await apiSend(api, 'PATCH', `/api/v1/metahub/${metahubId}/module/${moduleId}`, {
                attachedToKind: 'object',
                attachedToId
            })
            if (!attachResponse.ok) {
                throw new Error(`Attaching the economy posting module failed with ${attachResponse.status} ${await attachResponse.text()}`)
            }
            const modules = (await listMetahubModules(api, metahubId, {
                attachedToKind: 'object',
                attachedToId
            })) as { items?: Array<{ id?: string; codename?: unknown }> }
            const module = modules.items?.find((entry) => readCodenameText(entry.codename) === params.codename)
            context.setRuntimeModuleId(params.codename, requireString(module?.id, `Posting module ${params.codename}`))
            return
        }
        case 'configureOperationPosting': {
            const behavior = paramsFor(step, 'configureOperationPosting').behavior
            const operation = economyObjects(options.plan).find((object) => object.codename === behavior.objectCodename)
            if (!operation) throw new Error(`Planned operation object ${behavior.objectCodename} is not defined`)
            await configureOperationPostingThroughBrowser(page, api, metahubId, operation.name.en, behavior)
            return
        }
        case 'addFlightStationMarketComponents':
            await addFlightStationMarketComponentsThroughBrowser(page, api, metahubId, paramsFor(step, 'addFlightStationMarketComponents'))
            return
        case 'seedEconomyRows':
            await seedEconomyRowsThroughApi(api, metahubId, paramsFor(step, 'seedEconomyRows').rows)
            return
        case 'createMiningEnumerationAndConstants':
            await createMiningEnumerationAndConstantsThroughBrowser(
                page,
                metahubId,
                api,
                paramsFor(step, 'createMiningEnumerationAndConstants')
            )
            return
        case 'createMiningObjects': {
            const params = paramsFor(step, 'createMiningObjects')
            const ids = await createMiningObjectsThroughBrowser(page, api, metahubId, params.object)
            for (const [codename, id] of Object.entries(ids.objectIds)) context.setMiningObjectId(codename, id)
            context.setAsteroidId(context.requireMiningObjectId(params.object.codename))
            return
        }
        case 'createDomainObjects':
            await createDomainObjectsThroughBrowser(page, api, metahubId, paramsFor(step, 'createDomainObjects').objects)
            return
        case 'seedAsteroidRows': {
            const params = paramsFor(step, 'seedAsteroidRows')
            await seedAsteroidRowsThroughApi(api, metahubId, context.requireMiningObjectId(params.objectCodename), params.rows)
            return
        }
        case 'seedDomainRows':
            await seedDomainRowsThroughApi(api, metahubId, paramsFor(step, 'seedDomainRows').rows)
            return
        case 'authorScripts':
            return runAuthorScripts(options, context, step)
        case 'bindSceneScripts':
            return runBindSceneScripts(options, context, step)
        case 'createRuntimeModules':
            for (const module of paramsFor(step, 'createRuntimeModules').modules) {
                const id = await createRuntimeModuleThroughBrowser(page, api, metahubId, {
                    name: module.name.en,
                    localizedName: module.name,
                    codename: module.codename,
                    role: module.role,
                    scope: module.scope,
                    capabilities: module.capabilities,
                    sourceCode: module.source.text
                })
                context.setRuntimeModuleId(module.codename, id)
            }
            return
        case 'publishProjects':
            return runPublishProjects(options, context, step)
        case 'createLayouts':
            return runCreateLayouts(options, context, step)
        case 'configureRuntimeLayout':
            return runConfigureRuntimeLayout(options, context, step)
        case 'publishAndCreateApplication': {
            const params = paramsFor(step, 'publishAndCreateApplication')
            const layouts = paramsFor(stepByType(options.plan, 'createLayouts'), 'createLayouts')
            const runtimeWidgets = paramsFor(stepByType(options.plan, 'configureRuntimeLayout'), 'configureRuntimeLayout').widgets
            const runtimeBindings = runtimeWidgets.map((widget) => ({
                projectCodename: widget.projectCodename,
                title: widget.title,
                manifest: context.requireManifest(widget.projectCodename),
                isPrimary: Boolean(widget.realtimeServerModuleCodename)
            }))
            const ids = await createPublishedRuntimeBeforeExport(
                page,
                api,
                metahubId,
                layouts.scopedLayouts.map((layout) => context.requireLayoutId(layout.key)),
                options.testInfo,
                params,
                runtimeBindings
            )
            context.setPublishedRuntime(ids)
            return
        }
        case 'verifyRuntime':
            return runVerifyRuntime(options, context, step)
        case 'exportSnapshot':
            return runExportSnapshot(options, context, step)
    }
}

/**
 * Executes a validated product plan through existing Platformo primitives in
 * shadow mode. All compatibility and definition guards run before side effects.
 */
export const runMmoommShadowPlan = async (options: RunMmoommShadowPlanOptions): Promise<MmoommShadowRunResult> => {
    const plan = validateMmoommShadowPlan(options.plan)
    const runOptions = { ...options, plan }
    assertShadowPrimitiveCompatibility(plan)
    const context = new MmoommShadowStepContext(plan, options.runId, options.planSha256)
    for (const step of plan.steps) await executeStep(runOptions, context, step)
    const result = context.toResult()
    if (!fs.existsSync(result.artifact.snapshotPath) || !fs.existsSync(result.artifact.evidencePath)) {
        throw new Error('MMOOMM shadow export did not produce both ignored artifact files')
    }
    return result
}
