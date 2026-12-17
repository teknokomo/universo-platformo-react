import { type JsonRecord, fail } from './validation-core'
import { assertDomainRowsMatchObjects } from './domain-validation'
import { paramsFor, type MmoommShadowPlan, type MmoommShadowStepType } from './types'

const paramsOf = <T extends MmoommShadowStepType>(plan: MmoommShadowPlan, type: T) => {
    const step = plan.steps.find((candidate) => candidate.type === type)
    if (!step) fail('$.steps', `validated plan is missing ${type}`)
    return paramsFor(step, type)
}

const requireReference = (values: ReadonlySet<string>, value: string, path: string): void => {
    if (!values.has(value)) fail(path, `references unknown planned codename ${value}`)
}

const requireSameIdentities = (actual: readonly string[], expected: readonly string[], path: string): void => {
    if (actual.length !== expected.length || actual.some((value) => !expected.includes(value))) {
        fail(path, 'must reference every planned identity exactly once')
    }
}

const assertSeedReferences = (value: unknown, enumerations: ReadonlyMap<string, ReadonlySet<string>>, path: string): void => {
    if (Array.isArray(value)) {
        value.forEach((entry, index) => assertSeedReferences(entry, enumerations, `${path}[${index}]`))
        return
    }
    if (!value || typeof value !== 'object') return
    const item = value as JsonRecord
    if (Object.prototype.hasOwnProperty.call(item, 'enumerationCodename')) {
        const enumerationCodename = String(item.enumerationCodename)
        const values = enumerations.get(enumerationCodename)
        if (!values) fail(`${path}.enumerationCodename`, `references unknown enumeration ${enumerationCodename}`)
        requireReference(values, String(item.valueCodename), `${path}.valueCodename`)
    }
    Object.entries(item).forEach(([key, entry]) => assertSeedReferences(entry, enumerations, `${path}.${key}`))
}

/** Validates codename references only after every step shape and embedded hash has passed. */
export const assertPlanReferences = (plan: MmoommShadowPlan): void => {
    const identity = paramsOf(plan, 'createMetahub')
    const deletion = paramsOf(plan, 'deleteCanonicalMmoommMetahubs')
    if (!deletion.codenames.includes(identity.codename)) {
        fail('$.steps.deleteCanonicalMmoommMetahubs.params.codenames', 'must include the planned metahub codename')
    }
    if (!deletion.names.some((name) => name.en === identity.name.en && name.ru === identity.name.ru)) {
        fail('$.steps.deleteCanonicalMmoommMetahubs.params.names', 'must include the planned localized metahub name')
    }

    const projects = paramsOf(plan, 'createProject').projects
    const projectCodenames = projects.map((project) => project.codename)
    const projectSet = new Set(projectCodenames)
    const bundleProjects = plan.sourceBundle.projects as Array<{ codename?: unknown }>
    requireSameIdentities(
        bundleProjects.map((project) => String(project.codename)),
        projectCodenames,
        '$.steps.createProject.params.projects'
    )
    const defaultProjectCodename = paramsOf(plan, 'setDefaultProject').projectCodename
    requireReference(projectSet, defaultProjectCodename, '$.steps.setDefaultProject.params.projectCodename')

    const scenes = paramsOf(plan, 'authorScene').scenes
    if (scenes.length !== projects.length) fail('$.steps.authorScene.params.scenes', 'must contain one base scene per planned project')
    for (const scene of scenes) {
        requireReference(projectSet, scene.projectCodename, '$.steps.authorScene.params.scenes.projectCodename')
    }
    for (const projectCodename of projectCodenames) {
        if (scenes.filter((scene) => scene.projectCodename === projectCodename).length !== 1) {
            fail('$.steps.authorScene.params.scenes', `must contain exactly one scene for ${projectCodename}`)
        }
    }
    const sceneIdentities = new Set(scenes.map((scene) => `${scene.projectCodename}/${scene.codename}`))

    const scripts = paramsOf(plan, 'authorScripts')
    if (scripts.projectCodename !== defaultProjectCodename) {
        fail('$.steps.authorScripts.params.projectCodename', 'must target the planned default project')
    }
    const scriptNames = new Set(scripts.scripts.map((script) => script.scriptName))
    const bindings = paramsOf(plan, 'bindSceneScripts')
    requireReference(sceneIdentities, `${bindings.projectCodename}/${bindings.sceneCodename}`, '$.steps.bindSceneScripts.params')
    const boundScene = scenes.find(
        (scene) => scene.projectCodename === bindings.projectCodename && scene.codename === bindings.sceneCodename
    )!
    const entityIds = new Set((boundScene.payload.entities as Array<{ id?: unknown }>).map((entity) => entity.id))
    for (const binding of bindings.bindings) {
        requireReference(scriptNames, binding.scriptName, '$.steps.bindSceneScripts.params.bindings.scriptName')
        if (!entityIds.has(binding.sceneEntityStableId)) {
            fail(
                '$.steps.bindSceneScripts.params.bindings.sceneEntityStableId',
                'references an entity missing from the planned scene payload'
            )
        }
    }
    requireSameIdentities(
        bindings.bindings.map((binding) => binding.scriptName),
        [...scriptNames],
        '$.steps.bindSceneScripts.params.bindings.scriptName'
    )
    requireSameIdentities(
        paramsOf(plan, 'publishProjects').projectCodenames,
        projectCodenames,
        '$.steps.publishProjects.params.projectCodenames'
    )

    const objectCollections = paramsOf(plan, 'createObjectCollections').objects
    const economyObjects = paramsOf(plan, 'createEconomyObjects').objects
    const miningObject = paramsOf(plan, 'createMiningObjects').object
    const domainObjects = paramsOf(plan, 'createDomainObjects').objects
    const registers = paramsOf(plan, 'configureEconomyRegisters').registers
    const objectCodenames = [
        ...objectCollections.map((object) => object.codename),
        ...domainObjects.map((object) => object.codename),
        ...economyObjects.map((object) => object.codename),
        miningObject.codename,
        ...registers.map((register) => register.codename)
    ]
    if (new Set(objectCodenames).size !== objectCodenames.length) {
        fail('$.steps', 'planned object codenames must be globally unique')
    }
    const objectSet = new Set(objectCodenames)

    const enumerations = [
        paramsOf(plan, 'createMovementCommands'),
        ...paramsOf(plan, 'createEconomyEnumerations').enumerations,
        paramsOf(plan, 'createMiningEnumerationAndConstants').enumeration
    ]
    const enumerationCodenames = enumerations.map((enumeration) => enumeration.codename)
    if (new Set(enumerationCodenames).size !== enumerationCodenames.length) {
        fail('$.steps', 'planned enumeration codenames must be globally unique')
    }
    const enumerationValues = new Map(
        enumerations.map((enumeration) => [enumeration.codename, new Set(enumeration.values.map((value) => value.codename))])
    )
    const constantSets = [
        paramsOf(plan, 'createSimulationConstants'),
        paramsOf(plan, 'createEconomyConstants').constants,
        paramsOf(plan, 'createMiningEnumerationAndConstants').constants
    ]
    if (new Set(constantSets.map((constants) => constants.codename)).size !== constantSets.length) {
        fail('$.steps', 'planned constant-set codenames must be globally unique')
    }

    const componentDefinitions = [
        ...economyObjects.flatMap((object) => object.components),
        ...registers.flatMap((register) => register.components),
        ...miningObject.components,
        ...domainObjects.flatMap((object) => object.components),
        ...paramsOf(plan, 'addFlightStationMarketComponents').components
    ]
    for (const component of componentDefinitions) {
        if (component.dataType !== 'REF') continue
        const targets = component.ref?.kind === 'enumeration' ? new Set(enumerationCodenames) : objectSet
        requireReference(targets, component.ref!.codename, '$.steps.components.ref.codename')
    }

    const posting = paramsOf(plan, 'createEconomyPostingModule')
    requireReference(objectSet, posting.attachedToObjectCodename, '$.steps.createEconomyPostingModule.params.attachedToObjectCodename')
    const operation = paramsOf(plan, 'configureOperationPosting').behavior
    requireReference(objectSet, operation.objectCodename, '$.steps.configureOperationPosting.params.behavior.objectCodename')
    if (posting.attachedToObjectCodename !== operation.objectCodename) {
        fail('$.steps.createEconomyPostingModule.params.attachedToObjectCodename', 'must match the planned operation object')
    }
    if (operation.moduleCodename !== posting.codename) {
        fail('$.steps.configureOperationPosting.params.behavior.moduleCodename', 'must reference the planned posting module')
    }
    const registerCodenames = registers.map((register) => register.codename)
    requireSameIdentities(operation.targetLedgers, registerCodenames, '$.steps.configureOperationPosting.params.behavior.targetLedgers')
    const operationComponents =
        [...economyObjects, miningObject, ...registers].find((object) => object.codename === operation.objectCodename)?.components ?? []
    if (!operationComponents.some((component) => component.codename === operation.effectiveDateFieldCodename)) {
        fail(
            '$.steps.configureOperationPosting.params.behavior.effectiveDateFieldCodename',
            'must reference a component on the planned object'
        )
    }

    const market = paramsOf(plan, 'addFlightStationMarketComponents')
    requireReference(objectSet, market.objectCodename, '$.steps.addFlightStationMarketComponents.params.objectCodename')
    for (const row of paramsOf(plan, 'seedEconomyRows').rows) {
        requireReference(objectSet, row.objectCodename, '$.steps.seedEconomyRows.params.rows.objectCodename')
        assertSeedReferences(row.data, enumerationValues, '$.steps.seedEconomyRows.params.rows.data')
    }
    const domainRows = paramsOf(plan, 'seedDomainRows').rows
    for (const [index, row] of domainRows.entries()) {
        requireReference(objectSet, row.objectCodename, `$.steps.seedDomainRows.params.rows[${index}].objectCodename`)
    }
    assertDomainRowsMatchObjects(domainObjects, domainRows, enumerationValues, '$.steps.seedDomainRows.params.rows')
    const asteroidRows = paramsOf(plan, 'seedAsteroidRows')
    if (asteroidRows.objectCodename !== miningObject.codename) {
        fail('$.steps.seedAsteroidRows.params.objectCodename', 'must reference the planned mining object')
    }
    for (const row of asteroidRows.rows) {
        assertSeedReferences(row.Status, enumerationValues, '$.steps.seedAsteroidRows.params.rows.Status')
    }

    const runtimeModules = paramsOf(plan, 'createRuntimeModules').modules
    const moduleCodenames = [posting.codename, ...runtimeModules.map((module) => module.codename)]
    if (new Set(moduleCodenames).size !== moduleCodenames.length)
        fail('$.steps', 'planned runtime module codenames must be globally unique')
    const moduleSet = new Set(moduleCodenames)
    const layouts = paramsOf(plan, 'createLayouts')
    const layoutKeys = new Set(layouts.scopedLayouts.map((layout) => layout.key))
    for (const layout of layouts.scopedLayouts) {
        requireReference(objectSet, layout.scopeObjectCodename, '$.steps.createLayouts.params.scopedLayouts.scopeObjectCodename')
    }
    const runtimeLayout = paramsOf(plan, 'configureRuntimeLayout')
    if (runtimeLayout.welcome.layoutKey !== layouts.baseLayout.key || runtimeLayout.baseLayoutKey !== layouts.baseLayout.key) {
        fail('$.steps.configureRuntimeLayout.params.welcome.layoutKey', 'must reference the planned base layout')
    }
    for (const widget of runtimeLayout.widgets) {
        requireReference(layoutKeys, widget.layoutKey, '$.steps.configureRuntimeLayout.params.widgets.layoutKey')
        requireReference(
            sceneIdentities,
            `${widget.projectCodename}/${widget.sceneCodename}`,
            '$.steps.configureRuntimeLayout.params.widgets'
        )
        if (widget.realtimeServerModuleCodename) {
            requireReference(
                moduleSet,
                widget.realtimeServerModuleCodename,
                '$.steps.configureRuntimeLayout.params.widgets.realtimeServerModuleCodename'
            )
        }
    }

    const verification = paramsOf(plan, 'verifyRuntime')
    requireSameIdentities(
        verification.projects.map((project) => project.projectCodename),
        projectCodenames,
        '$.steps.verifyRuntime.params.projects'
    )
    for (const project of verification.projects) {
        const expectedScripts =
            project.projectCodename === scripts.projectCodename ? scripts.scripts.map((script) => script.scriptName) : []
        requireSameIdentities(project.expectedScriptNames, expectedScripts, '$.steps.verifyRuntime.params.projects.expectedScriptNames')
        if (project.expectNoScripts !== undefined && project.expectNoScripts !== (expectedScripts.length === 0)) {
            fail('$.steps.verifyRuntime.params.projects.expectNoScripts', 'must agree with the planned script definitions')
        }
    }
    if (verification.scopedLayoutCount !== layouts.scopedLayouts.length) {
        fail('$.steps.verifyRuntime.params.scopedLayoutCount', 'must match the planned scoped layouts')
    }
}
