import { CODENAME_PATTERN, type SourceInventory, array, codename, fail, record, text, unique } from './validation-core'
import {
    assertBindings,
    assertConnectPackages,
    assertConstantSet,
    assertCreateMetahub,
    assertDelete,
    assertEnumerationDefinition,
    assertObjectCollections,
    assertProjects,
    assertScenes,
    assertScripts,
    assertWelcomePage
} from './authoring-validation'
import {
    assertAsteroidRows,
    assertComponents,
    assertEconomyObjects,
    assertEconomyRows,
    assertMiningObjects,
    assertOperationBehavior,
    assertPostingModule,
    assertRegisters
} from './economy-validation'
import { assertExport, assertLayouts, assertModules, assertPublication, assertRuntimeLayout, assertVerify } from './runtime-validation'
import { assertDomainObjects, assertDomainRows } from './domain-validation'
import type { MmoommShadowPlanStep, MmoommShadowStepType } from './types'

const PARAMETER_KEYS: Record<MmoommShadowStepType, readonly string[]> = {
    deleteCanonicalMmoommMetahubs: ['codenames', 'names'],
    createMetahub: ['name', 'description', 'codename', 'template'],
    connectPackages: ['packages'],
    createProject: ['projects'],
    setDefaultProject: ['projectCodename'],
    authorScene: ['scenes'],
    createObjectCollections: ['objects'],
    createMovementCommands: ['codename', 'name', 'values'],
    createSimulationConstants: ['codename', 'name', 'values'],
    authorWelcomePage: ['codename', 'name', 'text'],
    createEconomyEnumerations: ['enumerations'],
    createEconomyConstants: ['constants'],
    createEconomyObjects: ['objects'],
    configureEconomyRegisters: ['registers'],
    createEconomyPostingModule: ['codename', 'name', 'role', 'scope', 'capabilities', 'attachedToObjectCodename', 'source'],
    configureOperationPosting: ['behavior'],
    addFlightStationMarketComponents: ['objectCodename', 'components'],
    seedEconomyRows: ['rows'],
    createMiningEnumerationAndConstants: ['enumeration', 'constants'],
    createMiningObjects: ['object'],
    createDomainObjects: ['objects'],
    seedAsteroidRows: ['objectCodename', 'rows'],
    seedDomainRows: ['rows'],
    authorScripts: ['projectCodename', 'scripts'],
    bindSceneScripts: ['projectCodename', 'sceneCodename', 'bindings'],
    createRuntimeModules: ['modules'],
    publishProjects: ['projectCodenames'],
    createLayouts: ['baseLayout', 'scopedLayouts'],
    configureRuntimeLayout: ['baseLayoutKey', 'welcome', 'widgets'],
    publishAndCreateApplication: ['publication', 'application', 'createConnectorSchema'],
    verifyRuntime: ['projects', 'scopedLayoutCount', 'viewports'],
    exportSnapshot: ['format', 'include', 'snapshotOwner']
}

export const validateStepParams = (step: MmoommShadowPlanStep, path: string, inventory: SourceInventory): void => {
    const params = record(step.params, `${path}.params`)
    const allowedKeys = PARAMETER_KEYS[step.type]
    if (allowedKeys && Object.keys(params).some((key) => !allowedKeys.includes(key))) {
        fail(`${path}.params`, 'unknown parameter fields are not accepted by the shadow adapter')
    }
    switch (step.type) {
        case 'deleteCanonicalMmoommMetahubs':
            assertDelete(params, `${path}.params`)
            break
        case 'createMetahub':
            assertCreateMetahub(params, `${path}.params`)
            break
        case 'connectPackages':
            assertConnectPackages(params, `${path}.params`)
            break
        case 'createProject':
            assertProjects(params, `${path}.params`, inventory)
            break
        case 'setDefaultProject':
            text(params.projectCodename, `${path}.params.projectCodename`, { pattern: CODENAME_PATTERN })
            break
        case 'authorScene':
            assertScenes(params, `${path}.params`, inventory)
            break
        case 'createObjectCollections':
            assertObjectCollections(params, `${path}.params`)
            break
        case 'createMovementCommands':
            assertEnumerationDefinition(params, `${path}.params`)
            break
        case 'createSimulationConstants':
            assertConstantSet(params, `${path}.params`)
            break
        case 'authorWelcomePage':
            assertWelcomePage(params, `${path}.params`)
            break
        case 'createEconomyEnumerations': {
            const enumerations = array(params.enumerations, `${path}.params.enumerations`, true)
            const codenames: string[] = []
            enumerations.forEach((entry, index) => {
                assertEnumerationDefinition(entry, `${path}.params.enumerations[${index}]`)
                codenames.push(
                    codename(
                        record(entry, `${path}.params.enumerations[${index}]`).codename,
                        `${path}.params.enumerations[${index}].codename`
                    )
                )
            })
            unique(codenames, `${path}.params.enumerations.codename`)
            break
        }
        case 'createEconomyConstants':
            assertConstantSet(params.constants, `${path}.params.constants`)
            break
        case 'createEconomyObjects':
            assertEconomyObjects(params, `${path}.params`)
            break
        case 'configureEconomyRegisters':
            assertRegisters(params, `${path}.params`)
            break
        case 'createEconomyPostingModule':
            assertPostingModule(params, `${path}.params`, inventory)
            break
        case 'configureOperationPosting':
            assertOperationBehavior(params, `${path}.params`)
            break
        case 'addFlightStationMarketComponents':
            codename(params.objectCodename, `${path}.params.objectCodename`)
            assertComponents(params.components, `${path}.params.components`)
            break
        case 'seedEconomyRows':
            assertEconomyRows(params, `${path}.params`)
            break
        case 'createMiningEnumerationAndConstants':
            assertEnumerationDefinition(params.enumeration, `${path}.params.enumeration`)
            assertConstantSet(params.constants, `${path}.params.constants`)
            break
        case 'createMiningObjects':
            assertMiningObjects(params, `${path}.params`)
            break
        case 'createDomainObjects':
            assertDomainObjects(params, `${path}.params`)
            break
        case 'seedAsteroidRows':
            assertAsteroidRows(params, `${path}.params`)
            break
        case 'seedDomainRows':
            assertDomainRows(params, `${path}.params`)
            break
        case 'authorScripts':
            assertScripts(params, `${path}.params`, inventory)
            break
        case 'bindSceneScripts':
            assertBindings(params, `${path}.params`)
            break
        case 'createRuntimeModules':
            assertModules(params, `${path}.params`, inventory)
            break
        case 'publishProjects': {
            const codenames = array(params.projectCodenames, `${path}.params.projectCodenames`, true).map((entry, index) =>
                text(entry, `${path}.params.projectCodenames[${index}]`, { pattern: CODENAME_PATTERN })
            )
            unique(codenames, `${path}.params.projectCodenames`)
            break
        }
        case 'createLayouts':
            assertLayouts(params, `${path}.params`)
            break
        case 'configureRuntimeLayout':
            assertRuntimeLayout(params, `${path}.params`)
            break
        case 'publishAndCreateApplication':
            assertPublication(params, `${path}.params`)
            break
        case 'verifyRuntime':
            assertVerify(params, `${path}.params`)
            break
        case 'exportSnapshot':
            assertExport(params, `${path}.params`)
            break
        default:
            record(params, `${path}.params`)
    }
}
