import { SnapshotSerializer, type MetahubSnapshot } from '../../domains/publications/services/SnapshotSerializer'

const createEntityTypeComponents = () => ({
    dataSchema: { enabled: true },
    records: { enabled: true },
    treeAssignment: false,
    optionValues: false,
    fixedValues: false,
    hierarchy: false,
    nestedCollections: false,
    relations: false,
    actions: { enabled: true },
    events: { enabled: true },
    modules: false,
    layoutConfig: false,
    runtimeBehavior: false,
    physicalTable: { enabled: true, prefix: 'cust' }
})

const createCodenameVlc = (primary: string, secondary?: string) => ({
    _schema: '1',
    _primary: 'en',
    locales: {
        en: { content: primary, version: 1, isActive: true },
        ...(secondary ? { ru: { content: secondary, version: 1, isActive: true } } : {})
    }
})

const editorPackageName = `@universo-react/${'playcanvas-editor-frontend'}`

describe('SnapshotSerializer system field propagation', () => {
    it('rejects unsupported structure versions before loading snapshot data', async () => {
        const objectsService = { findAllByKind: jest.fn() }
        const serializer = new SnapshotSerializer(objectsService as never, {} as never)

        await expect(serializer.serializeMetahub('metahub-1', { structureVersion: '0.2.0' } as never)).rejects.toMatchObject({
            statusCode: 400,
            code: 'VALIDATION_ERROR'
        })
        expect(objectsService.findAllByKind).not.toHaveBeenCalled()
    })

    it('rejects ledger snapshot publication when config references non-existing fields', async () => {
        const objectsService = {
            findAllByKind: jest.fn(async (_metahubId: string, kind: string) => {
                if (kind === 'ledger') {
                    return [
                        {
                            id: 'ledger-1',
                            kind: 'ledger',
                            codename: createCodenameVlc('ProgressLedger'),
                            table_name: 'led_progress',
                            presentation: { name: { en: 'Progress Ledger' }, description: {} },
                            config: {
                                ledger: {
                                    fieldRoles: [{ fieldCodename: 'MissingField', role: 'dimension' }],
                                    projections: [],
                                    idempotency: { keyFields: [] }
                                }
                            }
                        }
                    ]
                }
                return []
            })
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async () => []),
            getObjectSystemFieldsSnapshot: jest.fn(async () => null),
            listObjectSystemComponents: jest.fn(async () => [])
        }
        const entityTypeService = {
            listTypes: jest.fn(async () => [
                {
                    id: 'type-ledger',
                    kindKey: 'ledger',
                    codename: createCodenameVlc('ledger'),
                    presentation: { name: { en: 'Ledgers' }, description: {} },
                    capabilities: {
                        dataSchema: { enabled: true },
                        physicalTable: { enabled: true, prefix: 'led' },
                        ledgerSchema: { enabled: true }
                    },
                    ui: {
                        iconName: 'IconDatabase',
                        tabs: ['general', 'ledgerSchema'],
                        sidebarSection: 'objects',
                        nameKey: 'metahubs:ledgers.title'
                    },
                    config: {},
                    published: true
                }
            ])
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            entityTypeService as never
        )

        await expect(serializer.serializeMetahub('metahub-1')).rejects.toMatchObject({
            message: 'Ledger schema config contains invalid field references',
            details: {
                field: 'config.ledger',
                errors: [expect.objectContaining({ code: 'FIELD_NOT_FOUND' })]
            }
        })
    })

    it('serializes dedicated systemFields and keeps runtime business fields separate', async () => {
        const objectsService = {
            findAllByKind: jest.fn(async (_metahubId: string, kind: string) => {
                if (kind === 'object') {
                    return [
                        {
                            id: 'object-1',
                            codename: createCodenameVlc('products', 'товары'),
                            table_name: 'obj_products',
                            presentation: { name: { en: 'Products' }, description: {} },
                            config: { hubs: [] }
                        }
                    ]
                }
                return []
            })
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async () => [
                {
                    id: 'field-1',
                    codename: createCodenameVlc('title', 'название'),
                    dataType: 'STRING',
                    isRequired: false,
                    isDisplayComponent: true,
                    targetEntityId: null,
                    targetEntityKind: null,
                    targetConstantId: null,
                    name: { en: 'Title' },
                    description: {},
                    validationRules: {},
                    uiConfig: {},
                    sortOrder: 1,
                    parentComponentId: null,
                    system: { isSystem: false, systemKey: null, isManaged: false, isEnabled: true }
                },
                {
                    id: 'field-system',
                    codename: '_app_deleted',
                    dataType: 'BOOLEAN',
                    isRequired: false,
                    isDisplayComponent: false,
                    targetEntityId: null,
                    targetEntityKind: null,
                    targetConstantId: null,
                    name: { en: 'Deleted flag' },
                    description: {},
                    validationRules: {},
                    uiConfig: {},
                    sortOrder: 2,
                    parentComponentId: null,
                    system: { isSystem: true, systemKey: 'app.deleted', isManaged: true, isEnabled: false }
                }
            ]),
            getObjectSystemFieldsSnapshot: jest.fn(async () => ({
                fields: [{ key: 'app.deleted', enabled: false }],
                lifecycleContract: {
                    publish: { enabled: true, trackAt: true, trackBy: true },
                    archive: { enabled: true, trackAt: true, trackBy: true },
                    delete: { mode: 'hard', trackAt: false, trackBy: false }
                }
            }))
        }

        const entityTypeService = {
            listTypes: jest.fn(async () => [
                {
                    id: 'type-object',
                    kindKey: 'object',
                    codename: createCodenameVlc('object'),
                    presentation: { name: { en: 'Objects' }, description: {} },
                    capabilities: createEntityTypeComponents(),
                    ui: {
                        iconName: 'IconDatabase',
                        tabs: ['general'],
                        sidebarSection: 'objects',
                        nameKey: 'metahubs:objects.title'
                    },
                    config: {},
                    published: true
                }
            ])
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            entityTypeService as never
        )
        const snapshot = await serializer.serializeMetahub('metahub-1')
        const runtimeEntities = serializer.deserializeSnapshot(snapshot)

        expect(snapshot.systemFields?.['object-1']).toEqual({
            fields: [{ key: 'app.deleted', enabled: false }],
            lifecycleContract: {
                publish: { enabled: true, trackAt: true, trackBy: true },
                archive: { enabled: true, trackAt: true, trackBy: true },
                delete: { mode: 'hard', trackAt: false, trackBy: false }
            }
        })
        expect(snapshot.entities['object-1'].fields).toHaveLength(1)
        expect(snapshot.entities['object-1'].codename).toEqual(createCodenameVlc('products', 'товары'))
        expect(snapshot.entities['object-1'].fields[0].codename).toEqual(createCodenameVlc('title', 'название'))
        expect(runtimeEntities[0].codename).toBe('products')
        expect(runtimeEntities[0].fields[0].codename).toBe('title')
        expect(runtimeEntities[0].config?.systemFields).toEqual(snapshot.systemFields?.['object-1'])
    })

    it('restores type-level capabilities when deserializing an entity payload', () => {
        const serializer = new SnapshotSerializer({} as never, {} as never)
        const runtimeEntities = serializer.deserializeSnapshot({
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: null,
                snapshotFormatVersion: 1
            },
            entities: {
                'object-site-settings': {
                    id: 'object-site-settings',
                    kind: 'object',
                    codename: createCodenameVlc('siteSettings'),
                    config: {
                        recordBehavior: 'reference'
                    },
                    fields: []
                }
            },
            entityTypeDefinitions: {
                object: {
                    id: 'type-object',
                    kindKey: 'object',
                    codename: createCodenameVlc('object'),
                    presentation: {},
                    capabilities: {
                        layoutConfig: { enabled: true }
                    },
                    ui: {},
                    config: {
                        typeManaged: true
                    },
                    published: true
                }
            }
        } as unknown as MetahubSnapshot)

        expect(runtimeEntities[0]?.config).toEqual({
            typeManaged: true,
            recordBehavior: 'reference',
            capabilities: {
                layoutConfig: { enabled: true }
            },
            systemFields: null
        })
    })

    it('serializes shared sections and materializes them into runtime entities', async () => {
        const objectsService = {
            findAllByKind: jest.fn(async () => [])
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async (_metahubId: string, objectId: string) => {
                if (objectId === 'shared-object-pool-id') {
                    return [
                        {
                            id: 'shared-field-1',
                            codename: createCodenameVlc('shared_title', 'общее_название'),
                            dataType: 'STRING',
                            isRequired: false,
                            isDisplayComponent: false,
                            targetEntityId: null,
                            targetEntityKind: null,
                            targetConstantId: null,
                            name: { en: 'Shared Title' },
                            description: {},
                            validationRules: {},
                            uiConfig: {},
                            sortOrder: 0,
                            parentComponentId: null,
                            system: { isSystem: false }
                        }
                    ]
                }

                return []
            }),
            getObjectSystemFieldsSnapshot: jest.fn(async () => ({ fields: [], lifecycleContract: null }))
        }
        const fixedValuesService = {
            findAll: jest.fn(async (_metahubId: string, objectId: string) => {
                if (objectId === 'shared-set-pool-id') {
                    return [
                        {
                            id: 'shared-constant-1',
                            codename: createCodenameVlc('shared_size'),
                            dataType: 'STRING',
                            name: { en: 'Shared Size' },
                            validationRules: {},
                            uiConfig: {},
                            value: 'shared',
                            sortOrder: 0
                        }
                    ]
                }

                return []
            })
        }
        const optionValuesService = {
            findAll: jest.fn(async (_metahubId: string, objectId: string) => {
                if (objectId === 'shared-enum-pool-id') {
                    return [
                        {
                            id: 'shared-value-1',
                            codename: createCodenameVlc('shared_default'),
                            presentation: { name: { en: 'Shared Default' }, description: {} },
                            sortOrder: 0,
                            isDefault: false
                        }
                    ]
                }

                return []
            })
        }
        const sharedContainerService = {
            findContainerObjectId: jest.fn(async (_metahubId: string, kind: string) => {
                if (kind === 'shared-object-pool') return 'shared-object-pool-id'
                if (kind === 'shared-set-pool') return 'shared-set-pool-id'
                if (kind === 'shared-enumeration-pool') return 'shared-enum-pool-id'
                return null
            })
        }
        const sharedEntityOverridesService = {
            findAll: jest.fn(async () => [
                {
                    id: 'override-component-1',
                    entityKind: 'component',
                    sharedEntityId: 'shared-field-1',
                    targetObjectId: 'object-1',
                    isExcluded: false,
                    isActive: true,
                    sortOrder: 0,
                    version: 1
                },
                {
                    id: 'override-constant-1',
                    entityKind: 'constant',
                    sharedEntityId: 'shared-constant-1',
                    targetObjectId: 'set-1',
                    isExcluded: false,
                    isActive: true,
                    sortOrder: 0,
                    version: 1
                },
                {
                    id: 'override-value-1',
                    entityKind: 'value',
                    sharedEntityId: 'shared-value-1',
                    targetObjectId: 'enum-1',
                    isExcluded: true,
                    isActive: true,
                    sortOrder: 0,
                    version: 1
                }
            ])
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            undefined,
            undefined,
            optionValuesService as never,
            fixedValuesService as never,
            undefined,
            sharedContainerService as never,
            sharedEntityOverridesService as never
        )

        const exportedSnapshot = await serializer.serializeMetahub('metahub-1')

        expect(exportedSnapshot.versionEnvelope.snapshotFormatVersion).toBe(1)
        expect(exportedSnapshot.sharedComponents).toHaveLength(1)
        expect(exportedSnapshot.sharedFixedValues).toHaveLength(1)
        expect(exportedSnapshot.sharedOptionValues).toHaveLength(1)
        expect(exportedSnapshot.sharedEntityOverrides).toHaveLength(3)

        const runtimeSnapshot = SnapshotSerializer.materializeSharedEntitiesForRuntime({
            ...exportedSnapshot,
            entities: {
                'object-1': {
                    id: 'object-1',
                    kind: 'object',
                    codename: createCodenameVlc('products'),
                    presentation: { name: { en: 'Products' }, description: {} },
                    config: {},
                    fields: [
                        {
                            id: 'local-field-1',
                            codename: createCodenameVlc('local_title'),
                            dataType: 'STRING',
                            isRequired: false,
                            isDisplayComponent: false,
                            presentation: { name: { en: 'Local Title' }, description: {} },
                            validationRules: {},
                            uiConfig: {},
                            sortOrder: 1
                        }
                    ],
                    hubs: []
                },
                'set-1': {
                    id: 'set-1',
                    kind: 'set',
                    codename: createCodenameVlc('sizes'),
                    presentation: { name: { en: 'Sizes' }, description: {} },
                    config: {},
                    fields: [],
                    hubs: []
                },
                'enum-1': {
                    id: 'enum-1',
                    kind: 'enumeration',
                    codename: createCodenameVlc('statuses'),
                    presentation: { name: { en: 'Statuses' }, description: {} },
                    config: {},
                    fields: [],
                    hubs: []
                }
            },
            fixedValues: {
                'set-1': [
                    {
                        id: 'local-constant-1',
                        objectId: 'set-1',
                        codename: createCodenameVlc('local_size'),
                        dataType: 'STRING',
                        presentation: { name: { en: 'Local Size' } },
                        validationRules: {},
                        uiConfig: {},
                        value: 'local',
                        sortOrder: 1
                    }
                ]
            },
            optionValues: {
                'enum-1': [
                    {
                        id: 'local-value-1',
                        objectId: 'enum-1',
                        codename: createCodenameVlc('local_default'),
                        presentation: { name: { en: 'Local Default' }, description: {} },
                        sortOrder: 1,
                        isDefault: false
                    }
                ]
            }
        })

        expect(runtimeSnapshot.entities['object-1'].fields.map((field) => field.id)).toEqual(['shared-field-1', 'local-field-1'])
        expect(runtimeSnapshot.fixedValues?.['set-1']?.map((fixedValue) => fixedValue.id)).toEqual([
            'shared-constant-1',
            'local-constant-1'
        ])
        expect(runtimeSnapshot.optionValues?.['enum-1']?.map((value) => value.id)).toEqual(['local-value-1'])
    })

    it('serializes the direct standard hub through the hub stream without generic object fallback', async () => {
        const objectsService = {
            findAllByKind: jest.fn(async () => [])
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async () => []),
            getObjectSystemFieldsSnapshot: jest.fn(async () => null)
        }
        const treeEntitiesService = {
            findAll: jest.fn(async () => ({
                items: [
                    {
                        id: 'hub-1',
                        kind: 'hub',
                        codename: createCodenameVlc('workspace_hub'),
                        name: { en: 'Workspace Hub' },
                        description: {},
                        sort_order: 0,
                        parent_hub_id: null
                    }
                ],
                total: 1
            }))
        }
        const entityTypeService = {
            listTypes: jest.fn(async () => [
                {
                    id: 'type-hub',
                    kindKey: 'hub',
                    codename: createCodenameVlc('hub'),
                    presentation: { name: { en: 'Hub' }, description: {} },
                    capabilities: createEntityTypeComponents(),
                    ui: {},
                    config: { hierarchyMode: 'tree' },
                    published: true
                }
            ])
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            undefined,
            treeEntitiesService as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            entityTypeService as never
        )

        const snapshot = await serializer.serializeMetahub('metahub-1')

        expect(objectsService.findAllByKind).not.toHaveBeenCalledWith('metahub-1', 'hub')
        expect(snapshot.entities['hub-1']).toEqual(
            expect.objectContaining({
                id: 'hub-1',
                kind: 'hub',
                codename: createCodenameVlc('workspace_hub'),
                config: expect.objectContaining({
                    sortOrder: 0,
                    parentTreeEntityId: null,
                    hierarchyMode: 'tree'
                })
            })
        )
    })

    it('preserves definition-level compatibility metadata for legacy-compatible custom objects in the generic entity stream', async () => {
        const objectsService = {
            findAllByKind: jest.fn(async (_metahubId: string, kind: string) => {
                if (kind === 'custom.value-group') {
                    return [
                        {
                            id: 'set-1',
                            kind: 'custom.value-group',
                            codename: createCodenameVlc('sizes'),
                            table_name: 'set_sizes',
                            presentation: { name: { en: 'Sizes' }, description: {} },
                            config: {
                                compatibility: { scope: 'workspace' },
                                displayMode: 'chips'
                            }
                        }
                    ]
                }

                return []
            })
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async () => []),
            getObjectSystemFieldsSnapshot: jest.fn(async () => null)
        }
        const entityTypeService = {
            listTypes: jest.fn(async () => [
                {
                    id: 'type-value-group',
                    kindKey: 'custom.value-group',
                    codename: createCodenameVlc('value_group'),
                    presentation: { name: { en: 'Set' }, description: {} },
                    capabilities: {
                        dataSchema: false,
                        records: false,
                        treeAssignment: false,
                        optionValues: false,
                        fixedValues: { enabled: true },
                        hierarchy: false,
                        nestedCollections: false,
                        relations: false,
                        actions: false,
                        events: false,
                        modules: false,
                        layoutConfig: false,
                        runtimeBehavior: false,
                        physicalTable: false
                    },
                    ui: {
                        iconName: 'IconFileText',
                        tabs: ['general'],
                        sidebarSection: 'objects',
                        nameKey: 'Sets'
                    },
                    config: {
                        compatibility: { legacyObjectKind: 'set', lifecycleMode: 'legacy' },
                        classification: 'design-time'
                    },
                    published: true
                }
            ])
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            entityTypeService as never
        )

        const snapshot = await serializer.serializeMetahub('metahub-1')

        expect(snapshot.entities['set-1']).toMatchObject({
            id: 'set-1',
            kind: 'custom.value-group',
            config: {
                classification: 'design-time',
                displayMode: 'chips',
                compatibility: {
                    legacyObjectKind: 'set',
                    lifecycleMode: 'legacy',
                    scope: 'workspace'
                },
                capabilities: expect.objectContaining({
                    fixedValues: {
                        enabled: true
                    }
                })
            }
        })
    })

    it('serializes custom entity definitions and nested action/event metadata in snapshot v1', async () => {
        const objectsService = {
            findAllByKind: jest.fn(async (_metahubId: string, kind: string) => {
                if (kind === 'customer_registry') {
                    return [
                        {
                            id: 'custom-object-1',
                            kind: 'customer_registry',
                            codename: createCodenameVlc('customer_registry'),
                            table_name: 'cust_customer_registry',
                            presentation: { name: { en: 'Customer Registry' }, description: {} },
                            config: { hubs: [] }
                        }
                    ]
                }

                return []
            })
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async () => [
                {
                    id: 'custom-field-1',
                    codename: createCodenameVlc('display_name'),
                    dataType: 'STRING',
                    isRequired: true,
                    isDisplayComponent: true,
                    targetEntityId: null,
                    targetEntityKind: null,
                    targetConstantId: null,
                    name: { en: 'Display name' },
                    description: {},
                    validationRules: {},
                    uiConfig: {},
                    sortOrder: 1,
                    parentComponentId: null,
                    system: { isSystem: false }
                }
            ]),
            listObjectSystemComponents: jest.fn(async () => []),
            getObjectSystemFieldsSnapshot: jest.fn(async () => ({ fields: [], lifecycleContract: null }))
        }
        const recordsService = {
            findAllByObjectIds: jest.fn(async () => [
                {
                    id: 'element-1',
                    objectId: 'custom-object-1',
                    data: { code: 'A' },
                    sortOrder: 0
                }
            ])
        }
        const entityTypeService = {
            listTypes: jest.fn(async () => [
                {
                    id: 'type-1',
                    kindKey: 'customer_registry',
                    capabilities: createEntityTypeComponents(),
                    ui: {
                        iconName: 'IconUsers',
                        tabs: ['general'],
                        sidebarSection: 'objects',
                        nameKey: 'metahubs:entities.customerRegistry'
                    },
                    codename: createCodenameVlc('customer_registry'),
                    presentation: { name: { en: 'Customer Registry' }, description: {} },
                    config: { publishedSection: true },
                    published: true
                }
            ])
        }
        const actionService = {
            listByObjectId: jest.fn(async () => [
                {
                    id: 'action-1',
                    codename: createCodenameVlc('sync_customer'),
                    presentation: { name: { en: 'Sync customer' } },
                    actionType: 'module',
                    moduleId: 'module-1',
                    config: { mode: 'sync' },
                    sortOrder: 2
                }
            ])
        }
        const eventBindingService = {
            listByObjectId: jest.fn(async () => [
                {
                    id: 'binding-1',
                    eventName: 'afterCreate',
                    actionId: 'action-1',
                    priority: 5,
                    isActive: true,
                    config: { trigger: 'runtime' }
                }
            ])
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            recordsService as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            entityTypeService as never,
            actionService as never,
            eventBindingService as never
        )

        const snapshot = await serializer.serializeMetahub('metahub-1')
        const runtimeEntities = serializer.deserializeSnapshot(snapshot)

        expect(snapshot.versionEnvelope.snapshotFormatVersion).toBe(1)
        expect(snapshot.entityTypeDefinitions?.customer_registry).toMatchObject({
            id: 'type-1',
            kindKey: 'customer_registry',
            published: true,
            capabilities: expect.objectContaining({
                dataSchema: { enabled: true },
                actions: { enabled: true },
                events: { enabled: true }
            })
        })
        expect(snapshot.entities['custom-object-1']).toMatchObject({
            kind: 'customer_registry',
            tableName: 'cust_customer_registry',
            actions: [
                expect.objectContaining({
                    id: 'action-1',
                    actionType: 'module',
                    moduleId: 'module-1'
                })
            ],
            eventBindings: [
                expect.objectContaining({
                    id: 'binding-1',
                    eventName: 'afterCreate',
                    actionId: 'action-1'
                })
            ]
        })
        expect(runtimeEntities).toHaveLength(1)
        expect(runtimeEntities[0].kind).toBe('customer_registry')
        expect(runtimeEntities[0].physicalTableName).toBe('cust_customer_registry')
    })

    it('keeps authoring-only package configs in metahub snapshots but excludes them from runtime snapshots', async () => {
        const objectsService = {
            findAllByKind: jest.fn(async () => [])
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async () => []),
            getObjectSystemFieldsSnapshot: jest.fn(async () => null)
        }
        const entityTypeService = {
            listTypes: jest.fn(async () => [])
        }
        const packagesService = {
            listPublishedPackages: jest.fn(async () => []),
            listMetahubSnapshotPackages: jest.fn(async () => [
                {
                    packageName: editorPackageName,
                    version: '0.1.0',
                    source: {
                        kind: 'workspace',
                        packageName: editorPackageName,
                        importName: editorPackageName,
                        upstreamPackageName: 'playcanvas-editor',
                        upstreamVersion: '2026.05.30',
                        runtimeTargets: []
                    },
                    config: {
                        schemaVersion: '1',
                        kind: 'display',
                        display: {
                            mode: 'embeddedIframe',
                            developmentUrl: null,
                            showArtifactOnlyNotice: true
                        }
                    }
                }
            ])
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            entityTypeService as never,
            undefined,
            undefined,
            undefined,
            packagesService as never
        )

        await expect(serializer.serializeMetahub('metahub-1')).resolves.toMatchObject({
            packages: undefined
        })
        const metahubSnapshot = await serializer.serializeMetahub('metahub-1', { packageMode: 'metahub' })

        expect(packagesService.listPublishedPackages).toHaveBeenCalledTimes(1)
        expect(packagesService.listMetahubSnapshotPackages).toHaveBeenCalledTimes(1)
        expect(metahubSnapshot.packages).toEqual([
            expect.objectContaining({
                packageName: editorPackageName,
                config: expect.objectContaining({
                    kind: 'display'
                })
            })
        ])
    })

    it('keeps template preset toggles in metahub snapshots but excludes them from runtime snapshots', async () => {
        const objectsService = {
            findAllByKind: jest.fn(async () => [])
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async () => []),
            getObjectSystemFieldsSnapshot: jest.fn(async () => null)
        }
        const entityTypeService = {
            listTypes: jest.fn(async () => [])
        }
        const settingsService = {
            findAll: jest.fn(async () => [
                {
                    key: 'system.templatePresetToggles',
                    value: { project: true }
                },
                {
                    key: 'theme.appearance',
                    value: { mode: 'dark' }
                }
            ])
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            entityTypeService as never,
            undefined,
            undefined,
            settingsService as never
        )

        const runtimeSnapshot = await serializer.serializeMetahub('metahub-1')
        const metahubSnapshot = await serializer.serializeMetahub('metahub-1', { packageMode: 'metahub' })

        expect(runtimeSnapshot.settings).toEqual([{ key: 'theme.appearance', value: { mode: 'dark' } }])
        expect(metahubSnapshot.settings).toEqual([
            { key: 'system.templatePresetToggles', value: { project: true } },
            { key: 'theme.appearance', value: { mode: 'dark' } }
        ])
    })

    it('exports PlayCanvas runtime manifests for package defaults without design-time Project bindings', async () => {
        const projectId = '019e8afa-0000-7000-8000-000000000001'
        const boundProjectId = '019e8afa-0000-7000-8000-000000000099'
        const objectsService = {
            findAllByKind: jest.fn(async (_metahubId: string, kind: string) => {
                if (kind !== 'project') {
                    return []
                }
                return [
                    {
                        id: 'project-instance-1',
                        kind: 'project',
                        codename: createCodenameVlc('VisualLab'),
                        table_name: 'obj_visual_lab',
                        presentation: { name: { en: 'Visual Lab' }, description: {} },
                        config: {
                            projectBinding: {
                                provider: 'playcanvasEditor',
                                projectId: boundProjectId,
                                projectCodename: 'VisualLab'
                            }
                        }
                    }
                ]
            })
        }
        const componentsService = {
            findAllFlatForSnapshot: jest.fn(async () => []),
            getObjectSystemFieldsSnapshot: jest.fn(async () => null),
            listObjectSystemComponents: jest.fn(async () => [])
        }
        const entityTypeService = {
            listTypes: jest.fn(async () => [
                {
                    id: 'type-project',
                    kindKey: 'project',
                    codename: createCodenameVlc('project'),
                    presentation: { name: { en: 'Projects' }, description: {} },
                    capabilities: createEntityTypeComponents(),
                    ui: {
                        iconName: 'IconFolders',
                        tabs: ['general'],
                        sidebarSection: 'objects',
                        nameKey: 'metahubs:projects.title'
                    },
                    config: {},
                    published: true
                }
            ])
        }
        const packagesService = {
            listPublishedPackages: jest.fn(async () => [
                {
                    packageName: editorPackageName,
                    version: '0.1.0',
                    source: {
                        kind: 'workspace',
                        packageName: editorPackageName,
                        importName: 'PlayCanvasEditor',
                        upstreamPackageName: 'playcanvas-editor',
                        upstreamVersion: '0.1.0',
                        runtimeTargets: ['client']
                    }
                }
            ]),
            listMetahubSnapshotPackages: jest.fn(async () => [
                {
                    packageName: editorPackageName,
                    version: '0.1.0',
                    source: {
                        kind: 'workspace',
                        packageName: editorPackageName,
                        importName: 'PlayCanvasEditor',
                        upstreamPackageName: 'playcanvas-editor',
                        upstreamVersion: '0.1.0',
                        runtimeTargets: ['client']
                    },
                    config: {
                        schemaVersion: '1',
                        kind: 'display',
                        display: {
                            mode: 'embeddedIframe',
                            developmentUrl: null,
                            showArtifactOnlyNotice: true
                        },
                        playcanvasProject: {
                            defaultProjectId: projectId
                        }
                    }
                }
            ])
        }
        const playCanvasProjectSnapshotService = {
            exportSnapshot: jest.fn(async () => ({
                schemaVersion: 1,
                projects: [
                    {
                        schemaVersion: '1',
                        id: projectId,
                        codename: createCodenameVlc('playcanvas_project'),
                        displayName: createCodenameVlc('PlayCanvas Project'),
                        packageRef: {
                            packageName: editorPackageName,
                            version: '0.1.0',
                            compatibilityStatus: 'compatible'
                        },
                        settings: {},
                        publicationConfig: {}
                    }
                ],
                scenes: [],
                assets: [],
                scriptAssets: [],
                sceneScriptBindings: [],
                generatedArtifacts: [],
                runtimeManifests: [
                    {
                        schemaVersion: '1',
                        projectId,
                        sceneId: null,
                        checksum: 'runtime-checksum',
                        assets: [],
                        scripts: []
                    }
                ]
            }))
        }

        const serializer = new SnapshotSerializer(
            objectsService as never,
            componentsService as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            entityTypeService as never,
            undefined,
            undefined,
            undefined,
            packagesService as never,
            playCanvasProjectSnapshotService as never
        )

        const runtimeSnapshot = await serializer.serializeMetahub('metahub-1')
        const metahubSnapshot = await serializer.serializeMetahub('metahub-1', { playCanvasMode: 'snapshot' })
        const runnableMetahubSnapshot = await serializer.serializeMetahub('metahub-1', { playCanvasMode: 'snapshot-runtime' })

        expect(runtimeSnapshot.playcanvasProjects).toBeUndefined()
        expect(runtimeSnapshot.playcanvasRuntimeManifests).toHaveLength(1)
        expect(metahubSnapshot.playcanvasProjects?.projects).toHaveLength(1)
        expect(metahubSnapshot.playcanvasRuntimeManifests).toBeUndefined()
        expect(runnableMetahubSnapshot.playcanvasProjects?.projects).toHaveLength(1)
        expect(runnableMetahubSnapshot.playcanvasProjects?.runtimeManifests).toHaveLength(1)
        expect(runnableMetahubSnapshot.playcanvasRuntimeManifests).toBeUndefined()
        expect(playCanvasProjectSnapshotService.exportSnapshot).toHaveBeenNthCalledWith(1, 'metahub-1', {
            includeRuntimeManifests: true,
            projectIds: [projectId]
        })
        expect(playCanvasProjectSnapshotService.exportSnapshot).toHaveBeenNthCalledWith(2, 'metahub-1', {
            includeRuntimeManifests: false,
            projectIds: undefined
        })
        expect(playCanvasProjectSnapshotService.exportSnapshot).toHaveBeenNthCalledWith(3, 'metahub-1', {
            includeRuntimeManifests: false,
            projectIds: undefined
        })
        expect(playCanvasProjectSnapshotService.exportSnapshot).toHaveBeenNthCalledWith(4, 'metahub-1', {
            includeRuntimeManifests: true,
            projectIds: [projectId]
        })
        expect(packagesService.listPublishedPackages).toHaveBeenCalledTimes(3)
        expect(packagesService.listMetahubSnapshotPackages).toHaveBeenCalledTimes(2)
    })

    it('refreshes PlayCanvas runtime manifests for layout-bound non-default projects', async () => {
        const authoringProjectId = '019e8afa-0000-7000-8000-000000000001'
        const visualLabProjectId = '019e8afa-0000-7000-8000-000000000002'
        const draftProjectId = '019e8afa-0000-7000-8000-000000000003'
        const playCanvasProjectSnapshotService = {
            exportSnapshot: jest.fn(async () => ({
                schemaVersion: 1,
                projects: [
                    {
                        schemaVersion: '1',
                        id: authoringProjectId,
                        codename: createCodenameVlc('authoring_project'),
                        displayName: createCodenameVlc('Authoring Project'),
                        packageRef: {
                            packageName: editorPackageName,
                            version: '0.1.0',
                            compatibilityStatus: 'compatible'
                        },
                        settings: {},
                        publicationConfig: {}
                    },
                    {
                        schemaVersion: '1',
                        id: visualLabProjectId,
                        codename: createCodenameVlc('visual_lab_project'),
                        displayName: createCodenameVlc('Visual Lab Project'),
                        packageRef: {
                            packageName: editorPackageName,
                            version: '0.1.0',
                            compatibilityStatus: 'compatible'
                        },
                        settings: {},
                        publicationConfig: {}
                    }
                ],
                scenes: [],
                assets: [],
                scriptAssets: [],
                sceneScriptBindings: [],
                generatedArtifacts: [],
                runtimeManifests: [
                    {
                        schemaVersion: '1',
                        projectId: authoringProjectId,
                        sceneId: 'authoring-scene',
                        checksum: 'authoring-checksum',
                        assets: [],
                        scripts: []
                    },
                    {
                        schemaVersion: '1',
                        projectId: visualLabProjectId,
                        sceneId: 'visual-lab-scene',
                        checksum: 'visual-lab-checksum',
                        assets: [],
                        scripts: []
                    }
                ]
            }))
        }
        const serializer = new SnapshotSerializer(
            { findAllByKind: jest.fn(async () => []) } as never,
            {
                findAllFlatForSnapshot: jest.fn(async () => []),
                getObjectSystemFieldsSnapshot: jest.fn(async () => null),
                listObjectSystemComponents: jest.fn(async () => [])
            } as never,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { listTypes: jest.fn(async () => []) } as never,
            undefined,
            undefined,
            undefined,
            undefined,
            playCanvasProjectSnapshotService as never
        )

        const runtimeSnapshot = {
            version: 1,
            generatedAt: '2026-06-10T00:00:00.000Z',
            metahubId: 'metahub-1',
            entities: {}
        } as unknown as MetahubSnapshot
        const snapshotRuntimeSnapshot = {
            version: 1,
            generatedAt: '2026-06-10T00:00:00.000Z',
            metahubId: 'metahub-1',
            entities: {},
            playcanvasProjects: {
                schemaVersion: 1,
                projects: [
                    {
                        schemaVersion: '1',
                        id: draftProjectId,
                        codename: createCodenameVlc('draft_project'),
                        displayName: createCodenameVlc('Draft Project'),
                        packageRef: {
                            packageName: editorPackageName,
                            version: '0.1.0',
                            compatibilityStatus: 'compatible'
                        },
                        settings: {},
                        publicationConfig: {}
                    }
                ],
                scenes: [],
                assets: [],
                scriptAssets: [],
                sceneScriptBindings: [],
                generatedArtifacts: [],
                runtimeManifests: []
            }
        } as unknown as MetahubSnapshot

        await serializer.refreshPlayCanvasRuntimeManifests(
            'metahub-1',
            runtimeSnapshot,
            [authoringProjectId, visualLabProjectId],
            'runtime'
        )
        await serializer.refreshPlayCanvasRuntimeManifests(
            'metahub-1',
            snapshotRuntimeSnapshot,
            [authoringProjectId, visualLabProjectId],
            'snapshot-runtime'
        )

        expect(runtimeSnapshot.playcanvasRuntimeManifests?.map((manifest) => manifest.projectId)).toEqual([
            authoringProjectId,
            visualLabProjectId
        ])
        expect(snapshotRuntimeSnapshot.playcanvasProjects?.runtimeManifests?.map((manifest) => manifest.projectId)).toEqual([
            authoringProjectId,
            visualLabProjectId
        ])
        expect(snapshotRuntimeSnapshot.playcanvasProjects?.projects.map((project) => project.id)).toEqual([draftProjectId])
        expect(playCanvasProjectSnapshotService.exportSnapshot).toHaveBeenNthCalledWith(1, 'metahub-1', {
            includeRuntimeManifests: true,
            projectIds: [authoringProjectId, visualLabProjectId]
        })
        expect(playCanvasProjectSnapshotService.exportSnapshot).toHaveBeenNthCalledWith(2, 'metahub-1', {
            includeRuntimeManifests: true,
            projectIds: [authoringProjectId, visualLabProjectId]
        })
    })
})
