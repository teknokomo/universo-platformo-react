import type { ObjectRuntimeMenuIcon } from '@universo-react/types'

export const MMOOMM_SHADOW_PLAN_STEP_TYPES = [
    'deleteCanonicalMmoommMetahubs',
    'createMetahub',
    'connectPackages',
    'createProject',
    'setDefaultProject',
    'authorScene',
    'createObjectCollections',
    'createMovementCommands',
    'createSimulationConstants',
    'authorWelcomePage',
    'createEconomyEnumerations',
    'createEconomyConstants',
    'createEconomyObjects',
    'configureEconomyRegisters',
    'createEconomyPostingModule',
    'configureOperationPosting',
    'addFlightStationMarketComponents',
    'seedEconomyRows',
    'createMiningEnumerationAndConstants',
    'createMiningObjects',
    'createDomainObjects',
    'seedAsteroidRows',
    'seedDomainRows',
    'authorScripts',
    'bindSceneScripts',
    'createRuntimeModules',
    'publishProjects',
    'createLayouts',
    'configureRuntimeLayout',
    'publishAndCreateApplication',
    'verifyRuntime',
    'exportSnapshot'
] as const

export type MmoommShadowStepType = (typeof MMOOMM_SHADOW_PLAN_STEP_TYPES)[number]

export type LocalizedText = { en: string; ru: string }
export type Sha256 = string
export type ShadowJsonValue = string | number | boolean | null | ShadowJsonValue[] | { [key: string]: ShadowJsonValue }
export type ShadowJsonObject = { [key: string]: ShadowJsonValue }

export type SourceDescriptor = {
    file: string
    sha256: Sha256
    text?: string
}

export type PlatformCompatibility = {
    platformRevision: string
    editor: string
    editorBuildLockHash: string
    runtimeEngine: string
    colyseusProtocol: number
}

export type MmoommShadowPlan = {
    schemaVersion: 1
    product: 'universo-mmoomm'
    productVersion: string
    platformCompatibility: PlatformCompatibility
    sourceBundle: Record<string, unknown>
    steps: MmoommShadowPlanStep[]
}

export type MmoommShadowPlanStep = {
    id: string
    type: MmoommShadowStepType
    dependsOn?: string[]
    params: Record<string, unknown>
}

export type MetahubIdentity = {
    name: LocalizedText
    description: LocalizedText
    codename: string
    template: 'playcanvas'
}

export type PackageConnection = {
    label: string
    packageName: string
    version: string
    target: 'client' | 'server' | null
    upstreamVersion: string
}

export type ProjectManifest = { file: string; sha256: Sha256 }
export type ProjectDefinition = { codename: string; name: LocalizedText; manifest: ProjectManifest }

export type SceneDefinition = {
    projectCodename: string
    codename: string
    name: LocalizedText
    payloadSchemaVersion: '1'
    source: ProjectManifest
    payloadSha256: Sha256
    payload: Record<string, unknown>
}

export type ScriptDefinition = {
    assetId: string
    scriptName: string
    source: SourceDescriptor & { text: string }
}

export type SceneScriptBinding = {
    sceneEntityStableId: string
    scriptName: string
    attributeValues: Record<string, unknown>
    sortOrder: number
    enabled: boolean
}

export type RuntimeModuleDefinition = {
    codename: string
    name: LocalizedText
    role: 'library' | 'module'
    scope: 'metahub' | 'general'
    capabilities: string[]
    source: SourceDescriptor & { text: string }
}

export type EconomyPostingModuleDefinition = {
    codename: string
    name: LocalizedText
    role: 'module'
    scope: 'metahub'
    capabilities: string[]
    attachedToObjectCodename: string
    source: SourceDescriptor & { text: string }
}

export type ObjectCollectionDefinition = {
    codename: string
    name: LocalizedText
    showInMenu?: boolean
    menuIcon?: ObjectRuntimeMenuIcon
}

export type EnumerationValueDefinition = {
    codename: string
    name: LocalizedText
    isDefault: boolean
}

export type EnumerationDefinition = {
    codename: string
    name: LocalizedText
    values: EnumerationValueDefinition[]
}

export type ConstantValueDefinition = {
    codename: string
    name: LocalizedText
    value: string | number
    dataType?: 'Number' | 'String'
    scale?: number
    sortOrder?: number
}

export type ConstantSetDefinition = {
    codename: string
    name: LocalizedText
    values: ConstantValueDefinition[]
}

export type WelcomePageDefinition = {
    codename: string
    name: LocalizedText
    text: string
}

export type EconomyComponentDefinition = {
    codename: string
    dataType: 'STRING' | 'NUMBER' | 'DATE' | 'BOOLEAN' | 'REF'
    precision?: number
    scale?: number
    required?: boolean
    serverOwned?: boolean
    ref?: { kind: 'object' | 'enumeration'; codename: string }
}

export type EconomyRecordAccessDefinition = {
    mode: 'ownerOnly'
    ownerColumnName: string
}

export type EconomyObjectDefinition = {
    codename: string
    name: LocalizedText
    recordAccess?: EconomyRecordAccessDefinition
    components: EconomyComponentDefinition[]
}

export type LedgerFieldRoleDefinition = {
    fieldCodename: string
    role: 'dimension' | 'resource' | 'component'
    aggregate?: 'sum'
}

export type LedgerProjectionDefinition = {
    codename: string
    kind: 'balance' | 'turnover'
    dimensions: string[]
    resources: string[]
}

export type LedgerRegisterDefinition = {
    codename: string
    name: LocalizedText
    components: EconomyComponentDefinition[]
    fieldRoles: LedgerFieldRoleDefinition[]
    projections: LedgerProjectionDefinition[]
}

export type OperationLifecycleStateDefinition = { codename: string; isInitial: boolean }

export type OperationBehaviorDefinition = {
    objectCodename: string
    mode: 'transactional'
    postingMode: 'manual'
    moduleCodename: string
    targetLedgers: string[]
    lifecycleStates: OperationLifecycleStateDefinition[]
    recordNumberPrefix: string
    effectiveDateFieldCodename: string
    immutability: 'posted'
}

export type EnumerationSeedReference = { enumerationCodename: string; valueCodename: string }

export type EconomySeedRowDefinition = {
    objectCodename: string
    key: string
    data: ShadowJsonObject
}

export type MiningObjectDefinition = {
    codename: string
    name: LocalizedText
    components: EconomyComponentDefinition[]
}

export type DomainObjectDefinition = {
    codename: string
    name: LocalizedText
    components: EconomyComponentDefinition[]
}

export type DomainSeedValue =
    | string
    | number
    | boolean
    | null
    | { $objectRef: { objectCodename: string; key: string } }
    | EnumerationSeedReference

export type DomainSeedRowDefinition = {
    objectCodename: string
    key: string
    data: Record<string, DomainSeedValue>
}

export type AsteroidSeedRowDefinition = {
    Code: string
    Name: string
    ResourceCode: string
    PositionX: number
    PositionY: number
    PositionZ: number
    Scale: number
    TotalQuantityKg: number
    RemainingQuantityKg: number
    Status: EnumerationSeedReference
    VisualVariant: number
    ChunkMinKg: number
    ChunkMaxKg: number
}

export type LayoutBehaviorConfig = { objectBehavior: { showCreateButton: false } }

export type ScopedLayoutDefinition = {
    key: string
    name: LocalizedText
    scopeObjectCodename: string
    behaviorConfig: LayoutBehaviorConfig
}

export type RuntimeWelcomeDefinition = {
    layoutKey: string
    title: LocalizedText
    text: string
    behaviorConfig: LayoutBehaviorConfig
}

export type RuntimeLayoutWidget = {
    layoutKey: string
    widgetKey: 'playcanvas-canvas'
    title: LocalizedText
    projectCodename: string
    sceneCodename: string
    realtimeServerModuleCodename?: string
}

export type RuntimeViewport = { name: string; width: number; height: number }

export type RuntimeProjectVerification = {
    projectCodename: string
    expectedScriptNames: string[]
    expectNoScripts?: boolean
}

export type ShadowExportParams = {
    format: 'platformo-shadow-export-v1'
    include: ['metahub', 'snapshot']
    snapshotOwner: 'platformo'
}

export type StepParamsByType = {
    deleteCanonicalMmoommMetahubs: { codenames: string[]; names: LocalizedText[] }
    createMetahub: MetahubIdentity
    connectPackages: { packages: PackageConnection[] }
    createProject: { projects: ProjectDefinition[] }
    setDefaultProject: { projectCodename: string }
    authorScene: { scenes: SceneDefinition[] }
    createObjectCollections: { objects: ObjectCollectionDefinition[] }
    createMovementCommands: EnumerationDefinition
    createSimulationConstants: ConstantSetDefinition
    authorWelcomePage: WelcomePageDefinition
    createEconomyEnumerations: { enumerations: EnumerationDefinition[] }
    createEconomyConstants: { constants: ConstantSetDefinition }
    createEconomyObjects: { objects: EconomyObjectDefinition[] }
    configureEconomyRegisters: { registers: LedgerRegisterDefinition[] }
    createEconomyPostingModule: EconomyPostingModuleDefinition
    configureOperationPosting: { behavior: OperationBehaviorDefinition }
    addFlightStationMarketComponents: { objectCodename: string; components: EconomyComponentDefinition[] }
    seedEconomyRows: { rows: EconomySeedRowDefinition[] }
    createMiningEnumerationAndConstants: { enumeration: EnumerationDefinition; constants: ConstantSetDefinition }
    createMiningObjects: { object: MiningObjectDefinition }
    createDomainObjects: { objects: DomainObjectDefinition[] }
    seedAsteroidRows: { objectCodename: string; rows: AsteroidSeedRowDefinition[] }
    seedDomainRows: { rows: DomainSeedRowDefinition[] }
    authorScripts: { projectCodename: string; scripts: ScriptDefinition[] }
    bindSceneScripts: {
        projectCodename: string
        sceneCodename: string
        bindings: SceneScriptBinding[]
    }
    createRuntimeModules: { modules: RuntimeModuleDefinition[] }
    publishProjects: { projectCodenames: string[] }
    createLayouts: {
        baseLayout: { key: 'default'; name: LocalizedText; isDefault: true }
        scopedLayouts: ScopedLayoutDefinition[]
    }
    configureRuntimeLayout: {
        baseLayoutKey: 'default'
        welcome: RuntimeWelcomeDefinition
        widgets: RuntimeLayoutWidget[]
    }
    publishAndCreateApplication: {
        publication: { key: string; name: LocalizedText }
        application: { key: string; name: LocalizedText }
        createConnectorSchema: true
    }
    verifyRuntime: {
        projects: RuntimeProjectVerification[]
        scopedLayoutCount: number
        viewports: RuntimeViewport[]
    }
    exportSnapshot: ShadowExportParams
}

export type ParameterizedShadowStep<T extends keyof StepParamsByType> = Omit<MmoommShadowPlanStep, 'type' | 'params'> & {
    type: T
    params: StepParamsByType[T]
}

export function paramsFor<T extends keyof StepParamsByType>(step: MmoommShadowPlanStep, type: T): StepParamsByType[T] {
    if (step.type !== type) throw new Error(`Expected ${type} params, received ${step.type}`)
    return step.params as StepParamsByType[T]
}
