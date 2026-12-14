import { createHash } from 'crypto'
import stableStringify from 'json-stable-stringify'
import type { EntityDefinition, Component } from '@universo-react/schema-ddl'
import {
    MetaEntityKind,
    SHARED_OBJECT_KINDS,
    isBuiltinEntityKind,
    isEnabledCapabilityConfig,
    normalizeLedgerConfigFromConfig,
    supportsLedgerSchema,
    validateLedgerConfigReferences,
    type ObjectSystemFieldsSnapshot,
    type EntityTypeCapabilities,
    type EntityKind,
    type EntityTypeUIConfig,
    type EnumerationValueDefinition,
    type MetahubRuntimePolicySnapshot,
    type MetahubModuleDefinition,
    type MetahubSnapshotPackage,
    CURRENT_METAHUB_SNAPSHOT_FORMAT_VERSION,
    type MetahubSnapshotVersionEnvelope,
    type PlayCanvasProjectSnapshotSection,
    type PlayCanvasRuntimeManifest,
    type SharedBehavior,
    type SharedEntityKind,
    type VersionedLocalizedContent
} from '@universo-react/types'
import { serialization } from '@universo-react/utils'
import { MetahubObjectsService } from '../../metahubs/services/MetahubObjectsService'
import { MetahubComponentsService } from '../../metahubs/services/MetahubComponentsService'
import { MetahubRecordsService } from '../../metahubs/services/MetahubRecordsService'
import { MetahubTreeEntitiesService } from '../../metahubs/services/MetahubTreeEntitiesService'
import { MetahubOptionValuesService } from '../../metahubs/services/MetahubOptionValuesService'
import { MetahubFixedValuesService } from '../../metahubs/services/MetahubFixedValuesService'
import { MetahubModulesService } from '../../modules/services/MetahubModulesService'
import { MetahubPackagesService } from '../../packages/services/MetahubPackagesService'
import { PlayCanvasProjectSnapshotService } from '../../playcanvas-projects/services/PlayCanvasProjectSnapshotService'
import { EntityTypeService } from '../../entities/services/EntityTypeService'
import { ActionService } from '../../entities/services/ActionService'
import { EventBindingService } from '../../entities/services/EventBindingService'
import { CURRENT_STRUCTURE_VERSION, structureVersionToSemver } from '../../metahubs/services/structureVersions'
import { generateTableName } from '../../ddl'
import { getCodenameText } from '../../shared/codename'
import { buildMergedSharedEntityList, type SharedEntityListItem } from '../../shared/mergedSharedEntityList'
import { SharedContainerService } from '../../shared/services/SharedContainerService'
import { SharedEntityOverridesService, type SharedEntityOverrideRow } from '../../shared/services/SharedEntityOverridesService'
import { MetahubValidationError } from '../../shared/domainErrors'
import { createLogger } from '../../../utils/logger'

const log = createLogger('SnapshotSerializer')

const resolveEntityMetadataKind = (kind: unknown, _config?: unknown): 'object' | 'hub' | 'set' | 'enumeration' | 'page' | 'ledger' | null =>
    typeof kind === 'string' && isBuiltinEntityKind(kind) ? kind : null

export type SnapshotCodenameValue = VersionedLocalizedContent<string> | string

const mergeEntitySnapshotConfig = (
    definitionConfig: unknown,
    entityConfig: unknown,
    definitionComponents?: unknown
): Record<string, unknown> => {
    const baseDefinitionConfig = ensureRecord(definitionConfig)
    const baseEntityConfig = ensureRecord(entityConfig)
    const componentContract = ensureRecord(definitionComponents)
    const definitionCompatibility = ensureRecord(baseDefinitionConfig.compatibility)
    const entityCompatibility = ensureRecord(baseEntityConfig.compatibility)
    const capabilities = Object.keys(componentContract).length > 0 ? { capabilities: componentContract } : {}

    if (Object.keys(definitionCompatibility).length === 0 && Object.keys(entityCompatibility).length === 0) {
        return {
            ...baseDefinitionConfig,
            ...baseEntityConfig,
            ...capabilities
        }
    }

    return {
        ...baseDefinitionConfig,
        ...baseEntityConfig,
        ...capabilities,
        compatibility: {
            ...definitionCompatibility,
            ...entityCompatibility
        }
    }
}

const collectPlayCanvasRuntimeProjectIds = (packages: MetahubSnapshotPackage[]): string[] => {
    const ids = new Set<string>()
    for (const item of packages) {
        const config = item.config
        if (config?.kind !== 'display') continue
        const projectId = config.playcanvasProject?.defaultProjectId
        if (typeof projectId === 'string' && projectId.trim()) {
            ids.add(projectId)
        }
    }
    return [...ids]
}

export interface MetahubSnapshot {
    version: 1
    versionEnvelope: MetahubSnapshotVersionEnvelope
    generatedAt: string
    metahubId: string
    entities: Record<string, MetaEntitySnapshot>
    entityTypeDefinitions?: Record<string, MetahubEntityTypeDefinitionSnapshot>
    elements?: Record<string, MetaElementSnapshot[]>
    optionValues?: Record<string, MetaEnumerationValueSnapshot[]>
    fixedValues?: Record<string, MetaFixedValueSnapshot[]>
    sharedComponents?: MetaFieldSnapshot[]
    sharedFixedValues?: MetaFixedValueSnapshot[]
    sharedOptionValues?: MetaEnumerationValueSnapshot[]
    sharedEntityOverrides?: MetahubSharedEntityOverrideSnapshot[]
    systemFields?: Record<string, ObjectSystemFieldsSnapshot>
    modules?: MetahubSnapshotModule[]
    packages?: MetahubSnapshotPackage[]
    playcanvasProjects?: PlayCanvasProjectSnapshotSection
    playcanvasRuntimeManifests?: PlayCanvasRuntimeManifest[]
    /** Active UI layouts captured at publication time for the selected template. */
    layouts?: MetahubLayoutSnapshot[]
    scopedLayouts?: MetahubScopedLayoutSnapshot[]
    /**
     * Zone/widget assignments for layouts.
     */
    layoutZoneWidgets?: MetahubLayoutZoneWidgetSnapshot[]
    layoutWidgetOverrides?: MetahubLayoutWidgetOverrideSnapshot[]
    settings?: MetahubSettingSnapshot[]
    /**
     * Default layout id (must reference one of `layouts` when present).
     */
    defaultLayoutId?: string | null
    /** Canonical application layouts and widgets are serialized in their scoped collections above. */
    runtimePolicy?: MetahubRuntimePolicySnapshot
    /** Exact metahub source dependencies captured when this publication version was created. */
    sourceGraph?: MetahubPublicationSourceSnapshot
}

export interface MetahubPublicationSourceSnapshot {
    schemaVersion: 1
    sourceId: string
    namespace: string
    owner: { kind: 'user'; id: string }
    dependencies: Array<{
        sourceId: string
        namespace: string
        sourceMetahubId: string
        publicationId: string
        publicationVersionId: string
        snapshotHash: string
        required: boolean
    }>
}

export interface MetahubSettingSnapshot {
    key: string
    value: Record<string, unknown>
}

const TEMPLATE_PRESET_TOGGLES_SETTING_KEY = 'system.templatePresetToggles'

interface MetahubLayoutSnapshotFields {
    id: string
    templateKey: string
    name: Record<string, unknown>
    description?: Record<string, unknown> | null
    config: Record<string, unknown>
    isDefault: boolean
    isActive: boolean
    sortOrder: number
}

export interface MetahubLayoutSnapshot extends MetahubLayoutSnapshotFields {
    compositionMode: 'independent'
    baseLayoutId: null
}

export interface MetahubScopedLayoutSnapshot extends MetahubLayoutSnapshotFields {
    scopeEntityId: string
    scopeEntityKind?: string | null
    /**
     * A non-null base means that this is a sparse overlay of a global layout.
     * Null is explicit and means that the scoped layout is independent and must
     * not inherit widgets or configuration from the global layout.
     */
    baseLayoutId: string | null
    compositionMode: 'overlay' | 'independent'
}

export interface MetahubSnapshotModule extends Omit<MetahubModuleDefinition, 'codename' | 'sourceCode'> {
    codename: SnapshotCodenameValue
    sourceCode?: string
}

export interface MetahubEntityTypeDefinitionSnapshot {
    id: string
    kindKey: EntityKind | string
    codename: SnapshotCodenameValue
    presentation: Record<string, unknown>
    capabilities: EntityTypeCapabilities
    ui: EntityTypeUIConfig
    config: Record<string, unknown>
    published?: boolean
}

export interface MetahubEntityActionSnapshot {
    id: string
    codename: SnapshotCodenameValue
    presentation: Record<string, unknown>
    actionType: 'module' | 'builtin'
    moduleId: string | null
    config: Record<string, unknown>
    sortOrder: number
}

export interface MetahubEventBindingSnapshot {
    id: string
    eventName: string
    actionId: string
    priority: number
    isActive: boolean
    config: Record<string, unknown>
}

export interface MetahubSharedEntityOverrideSnapshot {
    id: string
    entityKind: SharedEntityKind
    sharedEntityId: string
    targetObjectId: string
    isExcluded: boolean
    isActive: boolean | null
    sortOrder: number | null
}

export interface MetahubLayoutZoneWidgetSnapshot {
    id: string
    layoutId: string
    instanceKey: string
    parentWidgetId: string | null
    slotKey: string | null
    zone: string
    widgetKey: string
    sortOrder: number
    config: Record<string, unknown>
    isActive: boolean
}

export interface MetahubLayoutWidgetOverrideSnapshot {
    id: string
    layoutId: string
    baseWidgetId: string
    zone?: string | null
    sortOrder?: number | null
    config?: Record<string, unknown> | null
    isActive?: boolean | null
    isDeletedOverride?: boolean
}

export interface MetaEntitySnapshot extends Omit<EntityDefinition, 'codename' | 'fields'> {
    codename: SnapshotCodenameValue
    fields: MetaFieldSnapshot[]
    hubs: string[]
    tableName?: string
    config?: Record<string, unknown>
    actions?: MetahubEntityActionSnapshot[]
    eventBindings?: MetahubEventBindingSnapshot[]
}

type SnapshotComponentRecord = {
    id: string
    codename: SnapshotCodenameValue
    dataType: Component['dataType']
    isRequired: boolean
    isDisplayComponent?: boolean | null
    targetEntityId?: string | null
    targetEntityKind?: EntityKind | null
    targetConstantId?: string | null
    name?: VersionedLocalizedContent<string> | null
    description?: VersionedLocalizedContent<string> | null
    validationRules?: Record<string, unknown> | null
    uiConfig?: Record<string, unknown> | null
    sortOrder?: number | null
    parentComponentId?: string | null
    system?: {
        isSystem?: boolean | null
    } | null
}

type SnapshotFixedValueRecord = {
    id: string
    valueGroupId?: string | null
    codename: SnapshotCodenameValue
    dataType: string
    name?: VersionedLocalizedContent<string> | null
    validationRules?: Record<string, unknown> | null
    uiConfig?: Record<string, unknown> | null
    value?: unknown
    sortOrder?: number | null
}

type SnapshotEnumerationValueRecord = {
    id: string
    objectId?: string | null
    codename: SnapshotCodenameValue
    presentation?: EnumerationValueDefinition['presentation'] | null
    name?: VersionedLocalizedContent<string> | null
    description?: VersionedLocalizedContent<string> | null
    sortOrder?: number | null
    isDefault?: boolean | null
}

export interface MetaFieldSnapshot extends Omit<Component, 'codename' | 'childFields'> {
    codename: SnapshotCodenameValue
    childFields?: MetaFieldSnapshot[]
    sortOrder: number
}

export interface MetaEnumerationValueSnapshot extends Omit<EnumerationValueDefinition, 'codename'> {
    codename: SnapshotCodenameValue
}

export interface MetaElementSnapshot {
    id: string
    objectId: string
    data: Record<string, unknown>
    sortOrder: number
}

export interface MetaFixedValueSnapshot {
    id: string
    objectId: string
    codename: SnapshotCodenameValue
    dataType: string
    presentation: Record<string, unknown>
    validationRules: Record<string, unknown>
    uiConfig: Record<string, unknown>
    value: unknown
    sortOrder: number
}

export class SnapshotSerializer {
    constructor(
        private readonly objectsService: MetahubObjectsService,
        private readonly componentsService: MetahubComponentsService,
        private readonly recordsService?: MetahubRecordsService,
        private readonly treeEntitiesService?: MetahubTreeEntitiesService, // Hub repository removed - hubs are now in isolated schemas (_mhb_hubs)
        private readonly optionValuesService?: MetahubOptionValuesService,
        private readonly fixedValuesService?: MetahubFixedValuesService,
        private readonly modulesService?: MetahubModulesService,
        private readonly sharedContainerService?: SharedContainerService,
        private readonly sharedEntityOverridesService?: SharedEntityOverridesService,
        private readonly entityTypeService?: EntityTypeService,
        private readonly actionService?: ActionService,
        private readonly eventBindingService?: EventBindingService,
        private readonly settingsService?: {
            findAll(metahubId: string): Promise<Array<{ key: string; value: unknown }>>
        },
        private readonly packagesService?: MetahubPackagesService,
        private readonly playCanvasProjectSnapshotService?: PlayCanvasProjectSnapshotService
    ) {}

    private static toSnapshotCodenameValue(value: unknown): SnapshotCodenameValue {
        return typeof value === 'string' || (value && typeof value === 'object') ? (value as SnapshotCodenameValue) : ''
    }

    private static buildFieldSnapshots(components: SnapshotComponentRecord[]): MetaFieldSnapshot[] {
        const rootComponents = components.filter((component) => !component.parentComponentId)
        const childComponentsByParent = new Map<string, SnapshotComponentRecord[]>()

        for (const cmp of components) {
            if (!cmp.parentComponentId) {
                continue
            }

            const list = childComponentsByParent.get(cmp.parentComponentId) ?? []
            list.push(cmp)
            childComponentsByParent.set(cmp.parentComponentId, list)
        }

        return rootComponents.map((cmp) => {
            const resolvedTargetEntityId = cmp.targetEntityId ?? undefined
            const resolvedTargetEntityKind: EntityKind | undefined = cmp.targetEntityKind ?? undefined

            const fieldDef: MetaFieldSnapshot = {
                id: cmp.id,
                codename: SnapshotSerializer.toSnapshotCodenameValue(cmp.codename),
                dataType: cmp.dataType,
                isRequired: cmp.isRequired,
                isDisplayComponent: cmp.isDisplayComponent ?? false,
                targetEntityId: resolvedTargetEntityId,
                targetEntityKind: resolvedTargetEntityKind,
                targetConstantId: cmp.targetConstantId ?? null,
                presentation: {
                    name: (cmp.name || {}) as MetaFieldSnapshot['presentation']['name'],
                    description: (cmp.description || {}) as MetaFieldSnapshot['presentation']['description']
                },
                validationRules: cmp.validationRules || {},
                uiConfig: cmp.uiConfig || {},
                sortOrder: cmp.sortOrder ?? 0
            }

            if (cmp.dataType === 'TABLE') {
                const children = childComponentsByParent.get(cmp.id) ?? []
                fieldDef.childFields = children.map((child) => ({
                    id: child.id,
                    codename: SnapshotSerializer.toSnapshotCodenameValue(child.codename),
                    dataType: child.dataType,
                    isRequired: child.isRequired,
                    isDisplayComponent: child.isDisplayComponent ?? false,
                    targetEntityId: child.targetEntityId ?? undefined,
                    targetEntityKind: child.targetEntityKind ?? undefined,
                    targetConstantId: child.targetConstantId ?? null,
                    presentation: {
                        name: (child.name || {}) as MetaFieldSnapshot['presentation']['name'],
                        description: (child.description || {}) as MetaFieldSnapshot['presentation']['description']
                    },
                    validationRules: child.validationRules || {},
                    uiConfig: child.uiConfig || {},
                    sortOrder: child.sortOrder ?? 0,
                    parentComponentId: cmp.id
                }))
            }

            return fieldDef
        })
    }

    private static validateLedgerSnapshotConfig(entity: MetaEntitySnapshot, definition: { capabilities: EntityTypeCapabilities }): void {
        if (
            !supportsLedgerSchema(definition.capabilities) ||
            !entity.config ||
            !Object.prototype.hasOwnProperty.call(entity.config, 'ledger')
        ) {
            return
        }

        const referenceErrors = validateLedgerConfigReferences({
            config: normalizeLedgerConfigFromConfig(entity.config),
            fields: entity.fields.map((field) => ({
                codename: getCodenameText(field.codename),
                dataType: field.dataType
            }))
        })

        if (referenceErrors.length > 0) {
            throw new MetahubValidationError('Ledger schema config contains invalid field references', {
                field: 'config.ledger',
                entityId: entity.id,
                kind: entity.kind,
                errors: referenceErrors
            })
        }
    }

    private static mapFixedValueSnapshots(fixedValues: SnapshotFixedValueRecord[], fallbackObjectId: string): MetaFixedValueSnapshot[] {
        return fixedValues.map((fixedValue) => ({
            id: fixedValue.id,
            objectId: fixedValue.valueGroupId ?? fallbackObjectId,
            codename: SnapshotSerializer.toSnapshotCodenameValue(fixedValue.codename),
            dataType: fixedValue.dataType,
            presentation: {
                name: fixedValue.name ?? {}
            },
            validationRules: (fixedValue.validationRules ?? {}) as Record<string, unknown>,
            uiConfig: (fixedValue.uiConfig ?? {}) as Record<string, unknown>,
            value: fixedValue.value ?? null,
            sortOrder: fixedValue.sortOrder ?? 0
        }))
    }

    private static mapEnumerationValueSnapshots(
        values: SnapshotEnumerationValueRecord[],
        fallbackObjectId: string
    ): MetaEnumerationValueSnapshot[] {
        return values.map((value) => ({
            id: value.id,
            objectId: value.objectId ?? fallbackObjectId,
            codename: SnapshotSerializer.toSnapshotCodenameValue(value.codename),
            presentation:
                value.presentation && typeof value.presentation === 'object'
                    ? value.presentation
                    : {
                          name: (value.name ?? {}) as EnumerationValueDefinition['presentation']['name'],
                          description: (value.description ?? {}) as EnumerationValueDefinition['presentation']['description']
                      },
            sortOrder: value.sortOrder ?? 0,
            isDefault: value.isDefault ?? false
        }))
    }

    private static stripSharedMetadata<T extends object>(item: SharedEntityListItem<T>): T {
        const { isShared, isActive, isExcluded, effectiveSortOrder, sharedBehavior, ...rawItem } = item
        void isShared
        void isActive
        void isExcluded
        void effectiveSortOrder
        void sharedBehavior
        return rawItem as T
    }

    private static resolveRuntimeSharedOverrides(
        snapshot: MetahubSnapshot,
        entityKind: SharedEntityKind,
        targetObjectId: string
    ): SharedEntityOverrideRow[] {
        return (snapshot.sharedEntityOverrides ?? [])
            .filter((override) => override.entityKind === entityKind && override.targetObjectId === targetObjectId)
            .map((override) => ({
                id: override.id,
                entityKind: override.entityKind,
                sharedEntityId: override.sharedEntityId,
                targetObjectId: override.targetObjectId,
                isExcluded: override.isExcluded,
                isActive: override.isActive,
                sortOrder: override.sortOrder,
                version: 1
            }))
    }

    public static materializeSharedEntitiesForRuntime(snapshot: MetahubSnapshot): MetahubSnapshot {
        const sharedComponents = snapshot.sharedComponents ?? []
        const sharedFixedValues = snapshot.sharedFixedValues ?? []
        const sharedOptionValues = snapshot.sharedOptionValues ?? []
        const sharedOverrides = snapshot.sharedEntityOverrides ?? []

        if (
            sharedComponents.length === 0 &&
            sharedFixedValues.length === 0 &&
            sharedOptionValues.length === 0 &&
            sharedOverrides.length === 0
        ) {
            return snapshot
        }

        const entities = Object.fromEntries(
            Object.entries(snapshot.entities ?? {}).map(([entityId, entity]) => {
                if (resolveEntityMetadataKind(entity.kind, entity.config) !== MetaEntityKind.OBJECT || sharedComponents.length === 0) {
                    return [entityId, entity]
                }

                const mergedFields = buildMergedSharedEntityList({
                    localItems: entity.fields ?? [],
                    sharedItems: sharedComponents,
                    overrides: SnapshotSerializer.resolveRuntimeSharedOverrides(snapshot, 'component', entityId),
                    getId: (item) => item.id,
                    getSortOrder: (item) => item.sortOrder,
                    getSharedBehavior: (item) =>
                        ((item.uiConfig as Record<string, unknown> | undefined)?.sharedBehavior as SharedBehavior | undefined) ?? undefined,
                    includeInactive: false
                }).map((item) => SnapshotSerializer.stripSharedMetadata(item))

                return [entityId, { ...entity, fields: mergedFields }]
            })
        )

        const fixedValuesByObjectId: Record<string, MetaFixedValueSnapshot[]> = { ...(snapshot.fixedValues ?? {}) }
        for (const entity of Object.values(snapshot.entities ?? {})) {
            if (resolveEntityMetadataKind(entity.kind, entity.config) !== MetaEntityKind.SET) {
                continue
            }

            const localFixedValues = snapshot.fixedValues?.[entity.id] ?? []
            const mergedConstants = buildMergedSharedEntityList({
                localItems: localFixedValues,
                sharedItems: sharedFixedValues,
                overrides: SnapshotSerializer.resolveRuntimeSharedOverrides(snapshot, 'constant', entity.id),
                getId: (item) => item.id,
                getSortOrder: (item) => item.sortOrder,
                getSharedBehavior: (item) =>
                    ((item.uiConfig as Record<string, unknown> | undefined)?.sharedBehavior as SharedBehavior | undefined) ?? undefined,
                includeInactive: false
            }).map((item) => SnapshotSerializer.stripSharedMetadata(item))

            if (mergedConstants.length > 0) {
                fixedValuesByObjectId[entity.id] = mergedConstants
            } else {
                delete fixedValuesByObjectId[entity.id]
            }
        }

        const optionValuesByObjectId: Record<string, MetaEnumerationValueSnapshot[]> = {
            ...(snapshot.optionValues ?? {})
        }
        for (const entity of Object.values(snapshot.entities ?? {})) {
            if (resolveEntityMetadataKind(entity.kind, entity.config) !== MetaEntityKind.ENUMERATION) {
                continue
            }

            const localValues = snapshot.optionValues?.[entity.id] ?? []
            const mergedValues = buildMergedSharedEntityList({
                localItems: localValues,
                sharedItems: sharedOptionValues,
                overrides: SnapshotSerializer.resolveRuntimeSharedOverrides(snapshot, 'value', entity.id),
                getId: (item) => item.id,
                getSortOrder: (item) => item.sortOrder,
                getSharedBehavior: (item) =>
                    ((item.presentation as unknown as Record<string, unknown> | undefined)?.sharedBehavior as SharedBehavior | undefined) ??
                    undefined,
                includeInactive: false
            }).map((item) => SnapshotSerializer.stripSharedMetadata(item))

            if (mergedValues.length > 0) {
                optionValuesByObjectId[entity.id] = mergedValues
            } else {
                delete optionValuesByObjectId[entity.id]
            }
        }

        return {
            ...snapshot,
            entities,
            fixedValues: Object.keys(fixedValuesByObjectId).length > 0 ? fixedValuesByObjectId : undefined,
            optionValues: Object.keys(optionValuesByObjectId).length > 0 ? optionValuesByObjectId : undefined
        }
    }

    private static mapEntityActionSnapshots(
        actions: Array<{
            id: string
            codename: unknown
            presentation: unknown
            actionType: 'module' | 'builtin'
            moduleId: string | null
            config: unknown
            sortOrder: number
        }>
    ): MetahubEntityActionSnapshot[] {
        return actions.map((action) => ({
            id: action.id,
            codename: SnapshotSerializer.toSnapshotCodenameValue(action.codename),
            presentation: ensureRecord(action.presentation),
            actionType: action.actionType,
            moduleId: action.moduleId ?? null,
            config: ensureRecord(action.config),
            sortOrder: Number(action.sortOrder ?? 0)
        }))
    }

    private static mapEventBindingSnapshots(
        eventBindings: Array<{
            id: string
            eventName: string
            actionId: string
            priority: number
            isActive: boolean
            config: unknown
        }>
    ): MetahubEventBindingSnapshot[] {
        return eventBindings.map((binding) => ({
            id: binding.id,
            eventName: binding.eventName,
            actionId: binding.actionId,
            priority: Number(binding.priority ?? 0),
            isActive: binding.isActive !== false,
            config: ensureRecord(binding.config)
        }))
    }

    private async loadSnapshotTypeDefinitions(metahubId: string): Promise<{
        typeByKind: Map<string, { capabilities: EntityTypeCapabilities; config?: Record<string, unknown> }>
        entityTypeDefinitions?: Record<string, MetahubEntityTypeDefinitionSnapshot>
    }> {
        const typeByKind = new Map<string, { capabilities: EntityTypeCapabilities; config?: Record<string, unknown> }>()

        if (!this.entityTypeService) {
            return { typeByKind }
        }

        const definitions = await this.entityTypeService.listTypes(metahubId)
        const entityTypeDefinitions: Record<string, MetahubEntityTypeDefinitionSnapshot> = {}

        for (const definition of definitions) {
            typeByKind.set(definition.kindKey, {
                capabilities: definition.capabilities,
                config: ensureRecord(definition.config)
            })
            entityTypeDefinitions[definition.kindKey] = {
                id: definition.id ?? definition.kindKey,
                kindKey: definition.kindKey,
                codename: SnapshotSerializer.toSnapshotCodenameValue(definition.codename),
                presentation: ensureRecord(definition.presentation),
                capabilities: definition.capabilities,
                ui: definition.ui,
                config: ensureRecord(definition.config),
                published: definition.published === true
            }
        }

        return {
            typeByKind,
            entityTypeDefinitions: Object.keys(entityTypeDefinitions).length > 0 ? entityTypeDefinitions : undefined
        }
    }

    private async loadSystemFieldsSnapshotForObject(
        metahubId: string,
        objectId: string,
        kind: string,
        typeConfig?: Record<string, unknown>
    ): Promise<ObjectSystemFieldsSnapshot | null> {
        if (
            resolveEntityMetadataKind(kind, typeConfig) === MetaEntityKind.OBJECT &&
            typeof this.componentsService.getObjectSystemFieldsSnapshot === 'function'
        ) {
            return this.componentsService.getObjectSystemFieldsSnapshot(metahubId, objectId)
        }

        if (
            typeof this.componentsService.listObjectSystemComponents !== 'function' ||
            typeof this.componentsService.getObjectSystemFieldsSnapshot !== 'function'
        ) {
            return null
        }

        const systemComponents = await this.componentsService.listObjectSystemComponents(metahubId, objectId)
        if (!systemComponents.length) {
            return null
        }

        return this.componentsService.getObjectSystemFieldsSnapshot(metahubId, objectId)
    }

    /**
     * Serializes the entire Metahub metadata tree into a JSON snapshot.
     *
     * **Important:** The snapshot returned here does NOT include layout data.
     * Callers MUST also invoke `attachLayoutsToSnapshot()` (from publicationsRoutes)
     * after this method to inject layout and zone-widget information into the
     * snapshot before it is persisted or published.
     */
    async serializeMetahub(
        metahubId: string,
        options?: Partial<MetahubSnapshotVersionEnvelope> & {
            runtimePolicy?: MetahubRuntimePolicySnapshot
            packageMode?: 'runtime' | 'metahub'
            playCanvasMode?: 'runtime' | 'snapshot' | 'snapshot-runtime' | 'none'
        }
    ): Promise<MetahubSnapshot> {
        const { runtimePolicy, packageMode = 'runtime', playCanvasMode = 'runtime', ...versionEnvelope } = options ?? {}
        const structureVersion = Object.prototype.hasOwnProperty.call(versionEnvelope, 'structureVersion')
            ? structureVersionToSemver(versionEnvelope.structureVersion)
            : structureVersionToSemver(CURRENT_STRUCTURE_VERSION)
        const { typeByKind, entityTypeDefinitions } = await this.loadSnapshotTypeDefinitions(metahubId)
        const objectKinds = [...typeByKind.keys()].filter((kind) => {
            const definition = typeByKind.get(kind)
            return resolveEntityMetadataKind(kind, definition?.config) !== MetaEntityKind.HUB
        })
        const objectsByKindEntries = await Promise.all(
            objectKinds.map(async (kind) => [kind, await this.objectsService.findAllByKind(metahubId, kind)] as const)
        )
        const serializedObjects = objectsByKindEntries.flatMap(([kind, objects]) => objects.map((object) => ({ kind, object })))

        const entities: Record<string, MetaEntitySnapshot> = {}
        const elementsByObject: Record<string, MetaElementSnapshot[]> = {}
        const optionValuesByObject: Record<string, MetaEnumerationValueSnapshot[]> = {}
        const fixedValuesByObject: Record<string, MetaFixedValueSnapshot[]> = {}
        const sharedComponents: MetaFieldSnapshot[] = []
        const sharedFixedValues: MetaFixedValueSnapshot[] = []
        const sharedOptionValues: MetaEnumerationValueSnapshot[] = []
        const sharedEntityOverrides: MetahubSharedEntityOverrideSnapshot[] = []
        const systemFieldsByObject: Record<string, ObjectSystemFieldsSnapshot> = {}
        const publishedModules = this.modulesService
            ? (await this.modulesService.listPublishedModules(metahubId)).map<MetahubSnapshotModule>((module) => ({
                  id: module.id,
                  codename: module.codename,
                  presentation: module.presentation,
                  attachedToKind: module.attachedToKind,
                  attachedToId: module.attachedToId,
                  moduleRole: module.moduleRole,
                  sourceKind: module.sourceKind,
                  sdkApiVersion: module.sdkApiVersion,
                  sourceCode: module.sourceCode ?? undefined,
                  sourceStorage: module.sourceStorage,
                  manifest: module.manifest,
                  serverBundle: module.serverBundle,
                  clientBundle: module.clientBundle,
                  checksum: module.checksum,
                  isActive: module.isActive,
                  config: module.config
              }))
            : []
        const publishedPackages = this.packagesService
            ? packageMode === 'metahub'
                ? await this.packagesService.listMetahubSnapshotPackages(metahubId)
                : await this.packagesService.listPublishedPackages(metahubId)
            : []
        const settings = this.settingsService
            ? (await this.settingsService.findAll(metahubId))
                  .filter(
                      (setting) =>
                          typeof setting.key === 'string' &&
                          setting.value &&
                          typeof setting.value === 'object' &&
                          (packageMode === 'metahub' || setting.key !== TEMPLATE_PRESET_TOGGLES_SETTING_KEY)
                  )
                  .map<MetahubSettingSnapshot>((setting) => ({
                      key: setting.key,
                      value: setting.value as Record<string, unknown>
                  }))
            : []
        const includePlayCanvasRuntime = playCanvasMode === 'runtime' || playCanvasMode === 'snapshot-runtime'
        const includePlayCanvasSnapshot = playCanvasMode === 'snapshot' || playCanvasMode === 'snapshot-runtime'
        const playCanvasRuntimeConfigPackages =
            this.packagesService && this.playCanvasProjectSnapshotService && includePlayCanvasRuntime
                ? packageMode === 'metahub'
                    ? publishedPackages
                    : await this.packagesService.listMetahubSnapshotPackages(metahubId)
                : []
        const playCanvasRuntimeProjectIds = includePlayCanvasRuntime
            ? collectPlayCanvasRuntimeProjectIds(playCanvasRuntimeConfigPackages)
            : undefined
        const includePlayCanvasRuntimeManifests = includePlayCanvasRuntime && (playCanvasRuntimeProjectIds?.length ?? 0) > 0
        let playcanvasProjects: PlayCanvasProjectSnapshotSection | undefined
        let playcanvasRuntimeManifests: PlayCanvasProjectSnapshotSection['runtimeManifests'] | undefined
        if (this.playCanvasProjectSnapshotService) {
            if (playCanvasMode === 'snapshot') {
                playcanvasProjects = await this.playCanvasProjectSnapshotService.exportSnapshot(metahubId, {
                    includeRuntimeManifests: false,
                    projectIds: undefined
                })
            } else if (playCanvasMode === 'runtime' && includePlayCanvasRuntimeManifests) {
                const runtimeProjects = await this.playCanvasProjectSnapshotService.exportSnapshot(metahubId, {
                    includeRuntimeManifests: true,
                    projectIds: playCanvasRuntimeProjectIds
                })
                playcanvasRuntimeManifests = runtimeProjects?.runtimeManifests?.length ? runtimeProjects.runtimeManifests : undefined
            } else if (playCanvasMode === 'snapshot-runtime') {
                playcanvasProjects = await this.playCanvasProjectSnapshotService.exportSnapshot(metahubId, {
                    includeRuntimeManifests: false,
                    projectIds: undefined
                })
                if (includePlayCanvasRuntimeManifests) {
                    const runtimeProjects = await this.playCanvasProjectSnapshotService.exportSnapshot(metahubId, {
                        includeRuntimeManifests: true,
                        projectIds: playCanvasRuntimeProjectIds
                    })
                    if (playcanvasProjects) {
                        playcanvasProjects = {
                            ...playcanvasProjects,
                            runtimeManifests: runtimeProjects?.runtimeManifests?.length ? runtimeProjects.runtimeManifests : undefined
                        }
                    }
                }
            }
        }

        const elementObjectIds = serializedObjects
            .filter(({ kind, object }) => {
                const resolvedKind = typeof object.kind === 'string' ? object.kind : kind
                const definition = typeByKind.get(String(resolvedKind))
                return definition ? isEnabledCapabilityConfig(definition.capabilities.records) : false
            })
            .map(({ object }) => object.id)
        const allElements =
            this.recordsService && elementObjectIds.length > 0
                ? await this.recordsService.findAllByObjectIds(metahubId, elementObjectIds)
                : []
        const elementsMap = new Map<string, MetaElementSnapshot[]>()

        for (const element of allElements) {
            const list = elementsMap.get(element.objectId) ?? []
            list.push(element)
            elementsMap.set(element.objectId, list)
        }

        const hubs = await this.fetchAllHubs(metahubId)

        if (this.sharedContainerService) {
            const [sharedObjectPoolId, sharedSetPoolId, sharedEnumerationPoolId] = await Promise.all([
                this.sharedContainerService.findContainerObjectId(metahubId, SHARED_OBJECT_KINDS.SHARED_OBJECT_POOL),
                this.sharedContainerService.findContainerObjectId(metahubId, SHARED_OBJECT_KINDS.SHARED_SET_POOL),
                this.sharedContainerService.findContainerObjectId(metahubId, SHARED_OBJECT_KINDS.SHARED_ENUM_POOL)
            ])

            if (sharedObjectPoolId) {
                const allSharedComponents = (await this.componentsService.findAllFlatForSnapshot(
                    metahubId,
                    sharedObjectPoolId,
                    undefined,
                    'all'
                )) as SnapshotComponentRecord[]
                sharedComponents.push(
                    ...SnapshotSerializer.buildFieldSnapshots(
                        allSharedComponents.filter((component) => component.system?.isSystem !== true)
                    )
                )
            }

            if (sharedSetPoolId && this.fixedValuesService) {
                sharedFixedValues.push(
                    ...SnapshotSerializer.mapFixedValueSnapshots(
                        (await this.fixedValuesService.findAll(metahubId, sharedSetPoolId)) as SnapshotFixedValueRecord[],
                        sharedSetPoolId
                    )
                )
            }

            if (sharedEnumerationPoolId && this.optionValuesService) {
                sharedOptionValues.push(
                    ...SnapshotSerializer.mapEnumerationValueSnapshots(
                        (await this.optionValuesService.findAll(metahubId, sharedEnumerationPoolId)) as SnapshotEnumerationValueRecord[],
                        sharedEnumerationPoolId
                    )
                )
            }
        }

        if (this.sharedEntityOverridesService) {
            sharedEntityOverrides.push(
                ...(await this.sharedEntityOverridesService.findAll(metahubId)).map((override) => ({
                    id: override.id,
                    entityKind: override.entityKind,
                    sharedEntityId: override.sharedEntityId,
                    targetObjectId: override.targetObjectId,
                    isExcluded: override.isExcluded,
                    isActive: override.isActive,
                    sortOrder: override.sortOrder
                }))
            )
        }

        for (const hub of hubs) {
            const treeEntityId = hub.id as string
            const hubName = hub.name as unknown as import('@universo-react/types').VersionedLocalizedContent<string>
            const hubDescription = hub.description as unknown as import('@universo-react/types').VersionedLocalizedContent<string>
            const hubKind = typeof hub.kind === 'string' && hub.kind.trim().length > 0 ? hub.kind : MetaEntityKind.HUB
            const hubDefinition = typeByKind.get(hubKind)
            entities[treeEntityId] = {
                id: treeEntityId,
                kind: hubKind,
                codename: SnapshotSerializer.toSnapshotCodenameValue(hub.codename),
                presentation: {
                    name: hubName,
                    description: hubDescription
                },
                config: mergeEntitySnapshotConfig(
                    hubDefinition?.config,
                    {
                        sortOrder: (hub.sort_order as number) ?? 0,
                        parentTreeEntityId: typeof hub.parent_hub_id === 'string' ? hub.parent_hub_id : null
                    },
                    hubDefinition?.capabilities
                ),
                fields: [],
                hubs: []
            }
        }

        for (const { kind: kindFromQuery, object } of serializedObjects) {
            const kind = typeof object.kind === 'string' ? object.kind : kindFromQuery
            const definition = typeByKind.get(kind)
            if (!definition) {
                continue
            }

            const objectPresentation = ensureRecord(object.presentation)
            const physicalTableConfig = isEnabledCapabilityConfig(definition.capabilities.physicalTable)
                ? definition.capabilities.physicalTable
                : null
            const entityMetadataKind = resolveEntityMetadataKind(kind, definition.config)

            const treeEntityIds = Array.isArray(object.config?.hubs)
                ? object.config.hubs.filter((treeEntityId: unknown): treeEntityId is string => typeof treeEntityId === 'string')
                : []

            const entitySnapshot: MetaEntitySnapshot = {
                id: object.id,
                kind: kind as MetaEntitySnapshot['kind'],
                codename: SnapshotSerializer.toSnapshotCodenameValue(object.codename),
                tableName:
                    typeof object.table_name === 'string' && object.table_name.trim().length > 0
                        ? object.table_name
                        : physicalTableConfig
                        ? generateTableName(object.id, kind, physicalTableConfig.prefix)
                        : entityMetadataKind === MetaEntityKind.SET || entityMetadataKind === MetaEntityKind.ENUMERATION
                        ? generateTableName(object.id, entityMetadataKind)
                        : undefined,
                presentation: {
                    name: (objectPresentation.name ?? {}) as MetaEntitySnapshot['presentation']['name'],
                    description: (objectPresentation.description ?? {}) as MetaEntitySnapshot['presentation']['description']
                },
                config: mergeEntitySnapshotConfig(definition.config, object.config, definition.capabilities),
                fields: [],
                hubs: treeEntityIds
            }

            if (isEnabledCapabilityConfig(definition.capabilities.dataSchema)) {
                const allComponents = (await this.componentsService.findAllFlatForSnapshot(
                    metahubId,
                    object.id,
                    undefined,
                    'all'
                )) as SnapshotComponentRecord[]
                const businessComponents = allComponents.filter((component) => component.system?.isSystem !== true)
                entitySnapshot.fields = SnapshotSerializer.buildFieldSnapshots(businessComponents)

                const systemFields = await this.loadSystemFieldsSnapshotForObject(metahubId, object.id, kind, definition.config)
                if (systemFields) {
                    systemFieldsByObject[object.id] = systemFields
                }
            }

            const objectElements = elementsMap.get(object.id) ?? []
            if (objectElements.length > 0) {
                elementsByObject[object.id] = objectElements
            }

            if (this.fixedValuesService && isEnabledCapabilityConfig(definition.capabilities.fixedValues)) {
                const fixedValues = (await this.fixedValuesService.findAll(metahubId, object.id)) as SnapshotFixedValueRecord[]
                if (fixedValues.length > 0) {
                    fixedValuesByObject[object.id] = SnapshotSerializer.mapFixedValueSnapshots(fixedValues, object.id)
                }
            }

            if (this.optionValuesService && isEnabledCapabilityConfig(definition.capabilities.optionValues)) {
                const values = (await this.optionValuesService.findAll(metahubId, object.id)) as SnapshotEnumerationValueRecord[]
                if (values.length > 0) {
                    optionValuesByObject[object.id] = SnapshotSerializer.mapEnumerationValueSnapshots(values, object.id)
                }
            }

            if (this.actionService && isEnabledCapabilityConfig(definition.capabilities.actions)) {
                const actions = await this.actionService.listByObjectId(metahubId, object.id)
                if (actions.length > 0) {
                    entitySnapshot.actions = SnapshotSerializer.mapEntityActionSnapshots(actions)
                }
            }

            if (this.eventBindingService && isEnabledCapabilityConfig(definition.capabilities.events)) {
                const eventBindings = await this.eventBindingService.listByObjectId(metahubId, object.id)
                if (eventBindings.length > 0) {
                    entitySnapshot.eventBindings = SnapshotSerializer.mapEventBindingSnapshots(eventBindings)
                }
            }

            SnapshotSerializer.validateLedgerSnapshotConfig(entitySnapshot, definition)
            entities[object.id] = entitySnapshot
        }

        return {
            metahubId,
            generatedAt: new Date().toISOString(),
            version: 1,
            versionEnvelope: {
                structureVersion,
                templateVersion: versionEnvelope?.templateVersion ?? null,
                snapshotFormatVersion: CURRENT_METAHUB_SNAPSHOT_FORMAT_VERSION
            },
            entities,
            entityTypeDefinitions,
            elements: Object.keys(elementsByObject).length > 0 ? elementsByObject : undefined,
            optionValues: Object.keys(optionValuesByObject).length > 0 ? optionValuesByObject : undefined,
            fixedValues: Object.keys(fixedValuesByObject).length > 0 ? fixedValuesByObject : undefined,
            sharedComponents: sharedComponents.length > 0 ? sharedComponents : undefined,
            sharedFixedValues: sharedFixedValues.length > 0 ? sharedFixedValues : undefined,
            sharedOptionValues: sharedOptionValues.length > 0 ? sharedOptionValues : undefined,
            sharedEntityOverrides: sharedEntityOverrides.length > 0 ? sharedEntityOverrides : undefined,
            systemFields: Object.keys(systemFieldsByObject).length > 0 ? systemFieldsByObject : undefined,
            modules: publishedModules.length > 0 ? publishedModules : undefined,
            packages: publishedPackages.length > 0 ? publishedPackages : undefined,
            playcanvasProjects: includePlayCanvasSnapshot ? playcanvasProjects : undefined,
            playcanvasRuntimeManifests,
            settings: settings.length > 0 ? settings : undefined,
            runtimePolicy
        }
    }

    async refreshPlayCanvasRuntimeManifests(
        metahubId: string,
        snapshot: MetahubSnapshot,
        projectIds: string[],
        target: 'runtime' | 'snapshot-runtime'
    ): Promise<void> {
        if (!this.playCanvasProjectSnapshotService) return

        const scopedProjectIds = [...new Set(projectIds.map((id) => id.trim()).filter(Boolean))]
        if (scopedProjectIds.length === 0) return

        const playcanvasProjects = await this.playCanvasProjectSnapshotService.exportSnapshot(metahubId, {
            includeRuntimeManifests: true,
            projectIds: scopedProjectIds
        })
        const runtimeManifests = playcanvasProjects?.runtimeManifests ?? []

        if (target === 'runtime') {
            snapshot.playcanvasRuntimeManifests = runtimeManifests.length > 0 ? runtimeManifests : undefined
            return
        }

        if (snapshot.playcanvasProjects) {
            snapshot.playcanvasProjects = {
                ...snapshot.playcanvasProjects,
                runtimeManifests: runtimeManifests.length > 0 ? runtimeManifests : undefined
            }
        } else if (playcanvasProjects) {
            snapshot.playcanvasProjects = playcanvasProjects
        }
    }

    private async fetchAllHubs(metahubId: string): Promise<Record<string, unknown>[]> {
        if (!this.treeEntitiesService) return []

        const limit = 1000
        const maxIterations = 100 // Safety limit: max 100k items
        let offset = 0
        let iteration = 0
        const all: Record<string, unknown>[] = []
        const seenIds = new Set<string>()

        while (iteration < maxIterations) {
            const { items, total } = await this.treeEntitiesService.findAll(metahubId, { limit, offset })

            // Detect duplicate items (service bug protection)
            const newItems = items.filter((item) => {
                const id = item.id as string
                if (seenIds.has(id)) return false
                seenIds.add(id)
                return true
            })

            if (newItems.length === 0) break // No new items, stop
            all.push(...newItems)

            if (items.length < limit) break
            if (typeof total === 'number' && all.length >= total) break

            offset += items.length
            iteration++
        }

        if (iteration >= maxIterations) {
            log.warn(`Hit max iterations (${maxIterations}) fetching hubs for metahub ${metahubId}`)
        }

        return all
    }

    /**
     * Calculates SHA-256 hash of the snapshot for deduplication
     */
    calculateHash(snapshot: MetahubSnapshot): string {
        const normalized = SnapshotSerializer.normalizeSnapshotForHash(snapshot)
        const payload = stableStringify(normalized)
        if (payload === undefined) {
            throw new Error('Failed to stringify snapshot for hash calculation')
        }
        return createHash('sha256').update(payload).digest('hex')
    }

    /**
     * Deserializes a snapshot into EntityDefinition array for DDL generator.
     *
     * Child fields of TABLE components are represented in two ways:
     * 1. Nested inside the parent field's `childFields` (used by seedPredefinedElements).
     * 2. As separate entries in `entity.fields` with `parentComponentId` set
     *    (required by SchemaGenerator, SchemaMigrator and diff engine).
     */
    deserializeSnapshot(snapshot: MetahubSnapshot): EntityDefinition[] {
        const toExecutableField = (field: MetaFieldSnapshot, parentComponentId = field.parentComponentId ?? null): Component => ({
            ...field,
            codename: getCodenameText(field.codename),
            targetEntityId: field.targetEntityId,
            targetEntityKind: field.targetEntityKind,
            targetConstantId: field.targetConstantId,
            childFields: field.childFields?.map((child) => toExecutableField(child, child.parentComponentId ?? field.id)),
            parentComponentId
        })

        return Object.values(snapshot.entities).map((entity) => {
            const definition = snapshot.entityTypeDefinitions?.[entity.kind]
            const physicalTableConfig =
                definition && isEnabledCapabilityConfig(definition.capabilities.physicalTable)
                    ? definition.capabilities.physicalTable
                    : null
            const explicitPhysicalTableName = entity.tableName ?? entity.physicalTableName
            const physicalTableEnabled = Boolean(physicalTableConfig || explicitPhysicalTableName)
            const definitionConfig = ensureRecord(definition?.config)
            const entityConfig = ensureRecord(entity.config)
            const definitionCapabilities = ensureRecord(definition?.capabilities)

            return {
                ...entity,
                id: entity.id,
                physicalTableEnabled,
                physicalTablePrefix: physicalTableConfig?.prefix,
                physicalTableName:
                    explicitPhysicalTableName ??
                    (physicalTableConfig ? generateTableName(entity.id, entity.kind, physicalTableConfig.prefix) : undefined),
                codename: getCodenameText(entity.codename),
                config: {
                    ...definitionConfig,
                    ...entityConfig,
                    ...(Object.keys(definitionCapabilities).length > 0 ? { capabilities: definitionCapabilities } : {}),
                    systemFields: snapshot.systemFields?.[entity.id] ?? null
                },
                fields: entity.fields.flatMap((field) => {
                    const mapped = toExecutableField(field)

                    // Flatten TABLE child fields into the entity.fields array
                    const children = (field.childFields ?? []).map((child) => toExecutableField(child, child.parentComponentId ?? field.id))

                    return [mapped, ...children]
                })
            }
        })
    }

    private static normalizeSnapshotForHash(snapshot: MetahubSnapshot): Record<string, unknown> {
        return serialization.normalizePublicationSnapshotForHash(snapshot, {
            defaultVersionEnvelope: {
                structureVersion: structureVersionToSemver(CURRENT_STRUCTURE_VERSION),
                templateVersion: null,
                snapshotFormatVersion: CURRENT_METAHUB_SNAPSHOT_FORMAT_VERSION
            }
        })
    }
}

const ensureRecord = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {}
    }

    return value as Record<string, unknown>
}
