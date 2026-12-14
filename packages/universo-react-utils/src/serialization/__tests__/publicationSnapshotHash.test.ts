import { describe, expect, it } from 'vitest'
import { normalizePublicationSnapshotForHash } from '../publicationSnapshotHash'

const createCodenameVlc = (primary: string, secondary?: string) => ({
    _schema: '1',
    _primary: 'en',
    locales: {
        en: { content: primary, version: 1, isActive: true },
        ...(secondary ? { ru: { content: secondary, version: 1, isActive: true } } : {})
    }
})

describe('normalizePublicationSnapshotForHash', () => {
    it('includes exact source dependency edges in the canonical publication snapshot', () => {
        const dependency = {
            sourceId: '019b0000-0000-7000-8000-000000000003',
            namespace: 'metahub.shared',
            sourceMetahubId: '019b0000-0000-7000-8000-000000000003',
            publicationId: '019b0000-0000-7000-8000-000000000004',
            publicationVersionId: '019b0000-0000-7000-8000-000000000005',
            snapshotHash: 'a'.repeat(64),
            required: true
        }
        const sourceGraph = {
            schemaVersion: 1,
            sourceId: '019b0000-0000-7000-8000-000000000001',
            namespace: 'metahub.catalog',
            owner: { kind: 'user', id: '019b0000-0000-7000-8000-000000000002' },
            dependencies: [dependency]
        }
        const normalized = normalizePublicationSnapshotForHash({ entities: {}, sourceGraph })
        const changedDependency = normalizePublicationSnapshotForHash({
            entities: {},
            sourceGraph: {
                ...sourceGraph,
                dependencies: [{ ...dependency, snapshotHash: 'b'.repeat(64) }]
            }
        })

        expect(normalized.sourceGraph).toEqual(sourceGraph)
        expect(changedDependency).not.toEqual(normalized)
    })

    it('normalizes application and metahub snapshot variants into a stable structure', () => {
        const normalized = normalizePublicationSnapshotForHash({
            version: 1,
            metahubId: 'metahub-1',
            entities: {
                objectB: {
                    id: 'object-b',
                    kind: 'object',
                    codename: createCodenameVlc('products', 'товары'),
                    physicalTableName: 'obj_products',
                    presentation: { name: { en: 'Products' } },
                    config: { featured: true },
                    hubs: ['hub-2', 'hub-1'],
                    fields: [
                        {
                            id: 'field-2',
                            codename: createCodenameVlc('details', 'детали'),
                            dataType: 'TABLE',
                            isRequired: false,
                            sortOrder: 2,
                            childFields: [
                                {
                                    id: 'child-2',
                                    codename: createCodenameVlc('second', 'второй'),
                                    dataType: 'STRING',
                                    isRequired: false,
                                    sortOrder: 2
                                },
                                {
                                    id: 'child-1',
                                    codename: createCodenameVlc('first', 'первый'),
                                    dataType: 'STRING',
                                    isRequired: true,
                                    sortOrder: 1
                                }
                            ]
                        },
                        {
                            id: 'field-1',
                            codename: createCodenameVlc('title', 'название'),
                            dataType: 'STRING',
                            isRequired: true,
                            sortOrder: 1
                        }
                    ]
                },
                objectA: {
                    id: 'object-a',
                    kind: 'object',
                    codename: createCodenameVlc('articles', 'статьи'),
                    tableName: 'obj_articles',
                    fields: []
                }
            },
            elements: {
                'object-b': [
                    { id: 'element-2', data: { title: 'B' }, sortOrder: 2 },
                    { id: 'element-1', data: { title: 'A' }, sortOrder: 1 }
                ]
            },
            optionValues: {
                'enum-1': [
                    { id: 'value-2', codename: createCodenameVlc('beta', 'бета'), sortOrder: 2, isDefault: false },
                    { id: 'value-1', codename: createCodenameVlc('alpha', 'альфа'), sortOrder: 1, isDefault: true }
                ]
            },
            constants: {
                'set-1': [
                    { id: 'constant-2', codename: createCodenameVlc('two', 'два'), dataType: 'STRING', sortOrder: 2, value: '2' },
                    { id: 'constant-1', codename: createCodenameVlc('one', 'один'), dataType: 'STRING', sortOrder: 1, value: '1' }
                ]
            },
            systemFields: {
                'object-b': {
                    fields: [
                        { key: 'app.deleted_by', enabled: true },
                        { key: 'app.deleted', enabled: true }
                    ],
                    lifecycleContract: {
                        publish: { enabled: true, trackAt: true, trackBy: true },
                        archive: { enabled: true, trackAt: true, trackBy: true },
                        delete: { mode: 'soft', trackAt: true, trackBy: true }
                    }
                }
            },
            modules: [
                {
                    id: 'module-2',
                    codename: createCodenameVlc('zeta', 'зета'),
                    presentation: { name: { en: 'Zeta' } },
                    attachedToKind: 'metahub',
                    attachedToId: null,
                    moduleRole: 'widget',
                    sourceKind: 'embedded',
                    sdkApiVersion: '0.1.0',
                    sourceCode: 'export const z = 2',
                    manifest: {
                        className: 'ZetaModule',
                        sdkApiVersion: '0.1.0',
                        moduleRole: 'widget',
                        sourceKind: 'embedded',
                        capabilities: ['metadata.read', 'rpc.client'],
                        methods: [
                            { name: 'zMethod', target: 'server' },
                            { name: 'aMethod', target: 'client' }
                        ],
                        checksum: 'manifest-z'
                    },
                    serverBundle: 'server-z',
                    clientBundle: 'client-z',
                    checksum: 'checksum-z',
                    isActive: true,
                    config: { scope: 'global' }
                },
                {
                    id: 'module-1',
                    codename: createCodenameVlc('alpha', 'альфа'),
                    presentation: { name: { en: 'Alpha' } },
                    attachedToKind: 'metahub',
                    attachedToId: null,
                    moduleRole: 'widget',
                    sourceKind: 'embedded',
                    sdkApiVersion: '0.1.0',
                    sourceCode: 'export const a = 1',
                    manifest: {
                        className: 'AlphaModule',
                        sdkApiVersion: '0.1.0',
                        moduleRole: 'widget',
                        sourceKind: 'embedded',
                        capabilities: ['metadata.read', 'rpc.client'],
                        methods: [
                            { name: 'onArchive', target: 'server', eventName: 'archive' },
                            { name: 'publish', target: 'server' }
                        ],
                        checksum: 'manifest-a'
                    },
                    serverBundle: 'server-a',
                    clientBundle: null,
                    checksum: 'checksum-a',
                    isActive: false,
                    config: { scope: 'object' }
                }
            ],
            layouts: [
                {
                    id: 'layout-2',
                    templateKey: 'dashboard',
                    config: { sections: ['details'] },
                    isDefault: false,
                    isActive: true,
                    sortOrder: 2
                },
                { id: 'layout-1', templateKey: 'dashboard', config: { sections: ['hero'] }, isDefault: true, isActive: true, sortOrder: 1 }
            ],
            scopedLayouts: [
                {
                    id: 'entity-layout-2',
                    scopeEntityId: 'object-b',
                    baseLayoutId: 'layout-2',
                    templateKey: 'dashboard',
                    name: { en: 'Products Layout' },
                    config: { searchMode: 'simple' },
                    isDefault: false,
                    isActive: true,
                    sortOrder: 2
                },
                {
                    id: 'entity-layout-1',
                    scopeEntityId: 'object-a',
                    baseLayoutId: 'layout-1',
                    templateKey: 'dashboard',
                    name: { en: 'Articles Layout' },
                    config: { searchMode: 'advanced' },
                    isDefault: true,
                    isActive: true,
                    sortOrder: 1
                }
            ],
            layoutZoneWidgets: [
                { id: 'widget-2', layoutId: 'layout-1', zone: 'main', widgetKey: 'table', sortOrder: 2, isActive: true },
                { id: 'widget-1', layoutId: 'layout-1', zone: 'main', widgetKey: 'hero', sortOrder: 1, isActive: true }
            ],
            layoutWidgetOverrides: [
                {
                    id: 'override-2',
                    layoutId: 'entity-layout-1',
                    baseWidgetId: 'widget-2',
                    zone: 'aside',
                    sortOrder: 2,
                    config: { hidden: true },
                    isActive: true,
                    isDeletedOverride: false
                },
                {
                    id: 'override-1',
                    layoutId: 'entity-layout-1',
                    baseWidgetId: 'widget-1',
                    zone: 'main',
                    sortOrder: 1,
                    config: null,
                    isActive: false,
                    isDeletedOverride: true
                }
            ],
            defaultLayoutId: 'layout-1'
        })

        expect(normalized).toMatchObject({
            version: 1,
            metahubId: 'metahub-1',
            defaultLayoutId: 'layout-1'
        })

        expect(normalized.entities).toEqual([
            expect.objectContaining({
                id: 'object-a',
                codename: createCodenameVlc('articles', 'статьи'),
                tableName: 'obj_articles',
                hubs: []
            }),
            expect.objectContaining({
                id: 'object-b',
                codename: createCodenameVlc('products', 'товары'),
                tableName: 'obj_products',
                hubs: ['hub-1', 'hub-2']
            })
        ])
        expect(normalized.layouts).toEqual(
            expect.arrayContaining([expect.objectContaining({ id: 'layout-1', config: { sections: ['hero'] } })])
        )
        const normalizedEntityFields = (
            normalized.entities as Array<{
                fields: Array<{
                    codename: unknown
                    childFields?: Array<{ codename: unknown }>
                }>
            }>
        )[1].fields

        expect(normalizedEntityFields).toEqual([
            expect.objectContaining({ codename: createCodenameVlc('title', 'название') }),
            expect.objectContaining({
                codename: createCodenameVlc('details', 'детали'),
                childFields: [
                    expect.objectContaining({ codename: createCodenameVlc('first', 'первый') }),
                    expect.objectContaining({ codename: createCodenameVlc('second', 'второй') })
                ]
            })
        ])
        expect(normalized.elements).toEqual([
            {
                objectId: 'object-b',
                elements: [
                    { id: 'element-1', data: { title: 'A' }, sortOrder: 1 },
                    { id: 'element-2', data: { title: 'B' }, sortOrder: 2 }
                ]
            }
        ])
        expect(normalized.optionValues).toEqual([
            {
                objectId: 'enum-1',
                values: [
                    { id: 'value-1', codename: createCodenameVlc('alpha', 'альфа'), presentation: {}, sortOrder: 1, isDefault: true },
                    { id: 'value-2', codename: createCodenameVlc('beta', 'бета'), presentation: {}, sortOrder: 2, isDefault: false }
                ]
            }
        ])
        expect(normalized.fixedValues).toEqual([
            {
                objectId: 'set-1',
                constants: [
                    {
                        id: 'constant-1',
                        codename: createCodenameVlc('one', 'один'),
                        dataType: 'STRING',
                        presentation: {},
                        validationRules: {},
                        uiConfig: {},
                        value: '1',
                        sortOrder: 1
                    },
                    {
                        id: 'constant-2',
                        codename: createCodenameVlc('two', 'два'),
                        dataType: 'STRING',
                        presentation: {},
                        validationRules: {},
                        uiConfig: {},
                        value: '2',
                        sortOrder: 2
                    }
                ]
            }
        ])
        expect(normalized.systemFields).toEqual([
            expect.objectContaining({
                entityId: 'object-b',
                fields: [
                    { key: 'app.deleted', enabled: true },
                    { key: 'app.deleted_by', enabled: true }
                ]
            })
        ])
        expect(normalized.modules).toEqual([
            expect.objectContaining({
                id: 'module-1',
                codename: createCodenameVlc('alpha', 'альфа'),
                isActive: false,
                manifest: {
                    className: 'AlphaModule',
                    sdkApiVersion: '0.1.0',
                    moduleRole: 'widget',
                    sourceKind: 'embedded',
                    capabilities: ['metadata.read', 'rpc.client'],
                    methods: [
                        { name: 'publish', target: 'server', eventName: null },
                        { name: 'onArchive', target: 'server', eventName: 'archive' }
                    ],
                    checksum: 'manifest-a'
                }
            }),
            expect.objectContaining({
                id: 'module-2',
                codename: createCodenameVlc('zeta', 'зета'),
                isActive: true,
                manifest: {
                    className: 'ZetaModule',
                    sdkApiVersion: '0.1.0',
                    moduleRole: 'widget',
                    sourceKind: 'embedded',
                    capabilities: ['metadata.read', 'rpc.client'],
                    methods: [
                        { name: 'aMethod', target: 'client', eventName: null },
                        { name: 'zMethod', target: 'server', eventName: null }
                    ],
                    checksum: 'manifest-z'
                }
            })
        ])
        expect(normalized.layouts).toEqual([
            expect.objectContaining({ id: 'layout-1', isDefault: true, sortOrder: 1 }),
            expect.objectContaining({ id: 'layout-2', isDefault: false, sortOrder: 2 })
        ])
        expect(normalized.scopedLayouts).toEqual([
            expect.objectContaining({ id: 'entity-layout-1', scopeEntityId: 'object-a', baseLayoutId: 'layout-1', sortOrder: 1 }),
            expect.objectContaining({ id: 'entity-layout-2', scopeEntityId: 'object-b', baseLayoutId: 'layout-2', sortOrder: 2 })
        ])
        expect(normalized.layoutZoneWidgets).toEqual([
            expect.objectContaining({ id: 'widget-1', layoutId: 'layout-1', zone: 'main', sortOrder: 1 }),
            expect.objectContaining({ id: 'widget-2', layoutId: 'layout-1', zone: 'main', sortOrder: 2 })
        ])
        expect(normalized.layoutWidgetOverrides).toEqual([
            {
                id: 'override-1',
                layoutId: 'entity-layout-1',
                baseWidgetId: 'widget-1',
                zone: 'main',
                sortOrder: 1,
                config: null,
                isActive: false,
                isDeletedOverride: true
            },
            {
                id: 'override-2',
                layoutId: 'entity-layout-1',
                baseWidgetId: 'widget-2',
                zone: 'aside',
                sortOrder: 2,
                config: { hidden: true },
                isActive: true,
                isDeletedOverride: false
            }
        ])
    })

    it('applies a fallback version envelope when the snapshot omits it', () => {
        const normalized = normalizePublicationSnapshotForHash(
            {
                entities: {},
                layouts: []
            },
            {
                defaultVersionEnvelope: {
                    structureVersion: '0.1.0',
                    templateVersion: null,
                    snapshotFormatVersion: 1
                }
            }
        )

        expect(normalized.versionEnvelope).toEqual({
            structureVersion: '0.1.0',
            templateVersion: null,
            snapshotFormatVersion: 1
        })
        expect(normalized.layouts).toEqual([])
        expect(normalized.entities).toEqual([])
    })

    it('includes package attachment config in canonical hash normalization when present', () => {
        const editorPackageName = `@universo-react/${'playcanvas-editor-frontend'}`
        const basePackage = {
            packageName: editorPackageName,
            version: '0.1.0',
            source: {
                kind: 'workspace',
                packageName: editorPackageName,
                importName: editorPackageName,
                upstreamPackageName: 'playcanvas-editor',
                upstreamVersion: '2026.05.30',
                runtimeTargets: []
            }
        }

        const embedded = normalizePublicationSnapshotForHash({
            packages: [
                {
                    ...basePackage,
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
            ]
        })
        const openSeparately = normalizePublicationSnapshotForHash({
            packages: [
                {
                    ...basePackage,
                    config: {
                        schemaVersion: '1',
                        kind: 'display',
                        display: {
                            mode: 'openSeparately',
                            developmentUrl: null,
                            showArtifactOnlyNotice: true
                        }
                    }
                }
            ]
        })

        expect(embedded.packages).toEqual([
            expect.objectContaining({
                packageName: editorPackageName,
                config: expect.objectContaining({
                    kind: 'display',
                    display: expect.objectContaining({ mode: 'embeddedIframe' })
                })
            })
        ])
        expect(JSON.stringify(embedded.packages)).not.toEqual(JSON.stringify(openSeparately.packages))
    })

    it('includes file-backed module source path metadata in canonical hash normalization', () => {
        const baseModule = {
            id: 'module-file-backed',
            codename: 'shared_library',
            presentation: { name: { en: 'Shared library' } },
            attachedToKind: 'general',
            attachedToId: null,
            moduleRole: 'library',
            sourceKind: 'embedded',
            sdkApiVersion: '0.1.0',
            sourceCode: null,
            sourceStorage: {
                mode: 'file',
                path: 'modules/general/shared-library.ts',
                checksum: 'source-checksum',
                content: 'export const shared = true'
            },
            manifest: {
                className: 'SharedLibrary',
                sdkApiVersion: '0.1.0',
                moduleRole: 'library',
                sourceKind: 'embedded',
                capabilities: [],
                methods: [],
                checksum: 'manifest-checksum'
            },
            serverBundle: 'server bundle',
            clientBundle: 'client bundle',
            checksum: 'compiled-checksum',
            isActive: true,
            config: {}
        }

        const first = normalizePublicationSnapshotForHash({
            modules: [
                {
                    ...baseModule,
                    sourceStorage: {
                        ...baseModule.sourceStorage,
                        path: 'modules/general/shared-library.ts'
                    }
                }
            ]
        })
        const renamed = normalizePublicationSnapshotForHash({
            modules: [
                {
                    ...baseModule,
                    sourceStorage: {
                        ...baseModule.sourceStorage,
                        path: 'modules/general/renamed-shared-library.ts'
                    }
                }
            ]
        })

        expect(first.modules).not.toEqual(renamed.modules)
        expect(JSON.stringify(first.modules)).toContain('modules/general/shared-library.ts')
        expect(JSON.stringify(renamed.modules)).toContain('modules/general/renamed-shared-library.ts')
    })

    it('includes PlayCanvas runtime manifest changes in canonical hash normalization', () => {
        const baseManifest = {
            schemaVersion: '1',
            projectId: '018f3f98-7a63-7b4a-9a5a-20c9a5b2d104',
            sceneId: '018f3f98-7a63-7b4a-9a5a-20c9a5b2d105',
            checksum: 'runtime-checksum',
            assets: [
                {
                    id: 'asset-scene',
                    type: 'scene',
                    name: 'Main scene',
                    url: '/assets/main.json',
                    hash: 'scene-checksum'
                }
            ],
            scripts: [
                {
                    id: 'script-flight',
                    scriptName: 'FlightController',
                    scriptKind: 'esm',
                    artifactHash: 'artifact-checksum',
                    moduleCodename: 'flight_controller',
                    attributes: { speed: { type: 'number' } },
                    attributeValues: { speed: 10 },
                    sceneEntityStableId: 'ship-player'
                }
            ]
        }

        const first = normalizePublicationSnapshotForHash({
            playcanvasRuntimeManifests: [baseManifest]
        })
        const changed = normalizePublicationSnapshotForHash({
            playcanvasRuntimeManifests: [
                {
                    ...baseManifest,
                    scripts: [{ ...baseManifest.scripts[0], artifactHash: 'new-artifact-checksum' }]
                }
            ]
        })

        expect(first.playcanvasRuntimeManifests).not.toEqual(changed.playcanvasRuntimeManifests)
        expect(JSON.stringify(first.playcanvasRuntimeManifests)).toContain('artifact-checksum')
        expect(JSON.stringify(changed.playcanvasRuntimeManifests)).toContain('new-artifact-checksum')
    })

    it('keeps absent PlayCanvas runtime manifests absent for legacy snapshot hash compatibility', () => {
        const normalized = normalizePublicationSnapshotForHash({
            version: 1,
            metahubId: 'metahub-1',
            modules: []
        })

        expect(normalized).not.toHaveProperty('playcanvasRuntimeManifests')
    })

    it('includes PlayCanvas project file payloads in canonical hash normalization', () => {
        const baseSection = {
            schemaVersion: 1,
            projects: [
                {
                    id: 'project-1',
                    schemaVersion: '1',
                    codename: createCodenameVlc('flight_project'),
                    displayName: createCodenameVlc('Flight Project'),
                    packageRef: { packageName: '@universo-react/playcanvas-editor-frontend', compatibilityStatus: 'compatible' },
                    settings: {},
                    defaultSceneId: 'scene-1',
                    publicationConfig: {}
                }
            ],
            scenes: [
                {
                    id: 'scene-1',
                    projectId: 'project-1',
                    codename: createCodenameVlc('main_scene'),
                    displayName: createCodenameVlc('Main Scene'),
                    payloadSchemaVersion: '1',
                    payload: {},
                    payloadFile: {
                        provider: 'local',
                        root: 'playcanvas-projects',
                        path: 'playcanvas-projects/project-1/scenes/scene-1.json',
                        hash: 'scene-hash',
                        mime: 'application/json',
                        snapshotContentBase64: Buffer.from('{"entities":[]}').toString('base64')
                    },
                    checksum: 'scene-hash',
                    sortOrder: 0,
                    publish: true
                }
            ],
            assets: [],
            scriptAssets: [],
            sceneScriptBindings: [],
            generatedArtifacts: [],
            runtimeManifests: []
        }

        const first = normalizePublicationSnapshotForHash({ playcanvasProjects: baseSection })
        const changed = normalizePublicationSnapshotForHash({
            playcanvasProjects: {
                ...baseSection,
                scenes: [
                    {
                        ...baseSection.scenes[0],
                        payloadFile: {
                            ...baseSection.scenes[0].payloadFile,
                            snapshotContentBase64: Buffer.from('{"entities":[{"name":"Ship"}]}').toString('base64')
                        }
                    }
                ]
            }
        })

        expect(first.playcanvasProjects).not.toEqual(changed.playcanvasProjects)
        expect(JSON.stringify(first.playcanvasProjects)).toContain(Buffer.from('{"entities":[]}').toString('base64'))
        expect(JSON.stringify(changed.playcanvasProjects)).toContain(Buffer.from('{"entities":[{"name":"Ship"}]}').toString('base64'))
    })

    it('keeps absent PlayCanvas projects absent for legacy snapshot hash compatibility', () => {
        const normalized = normalizePublicationSnapshotForHash({
            version: 1,
            metahubId: 'metahub-1',
            modules: []
        })

        expect(normalized).not.toHaveProperty('playcanvasProjects')
    })

    it('includes PlayCanvas script binding changes in canonical hash normalization', () => {
        const baseManifest = {
            schemaVersion: '1',
            projectId: '018f3f98-7a63-7b4a-9a5a-20c9a5b2d104',
            sceneId: '018f3f98-7a63-7b4a-9a5a-20c9a5b2d105',
            checksum: 'runtime-checksum',
            assets: [],
            scripts: [
                {
                    id: 'script-flight',
                    scriptName: 'FlightController',
                    scriptKind: 'esm',
                    artifactHash: 'artifact-checksum',
                    moduleCodename: 'flight_controller',
                    attributes: { speed: { type: 'number' } },
                    attributeValues: { speed: 10 },
                    sceneEntityStableId: 'ship-player'
                }
            ]
        }

        const first = normalizePublicationSnapshotForHash({
            playcanvasRuntimeManifests: [baseManifest]
        })
        const changedValues = normalizePublicationSnapshotForHash({
            playcanvasRuntimeManifests: [
                {
                    ...baseManifest,
                    scripts: [{ ...baseManifest.scripts[0], attributeValues: { speed: 20 } }]
                }
            ]
        })
        const changedEntity = normalizePublicationSnapshotForHash({
            playcanvasRuntimeManifests: [
                {
                    ...baseManifest,
                    scripts: [{ ...baseManifest.scripts[0], sceneEntityStableId: 'ship-wingman' }]
                }
            ]
        })

        expect(first.playcanvasRuntimeManifests).not.toEqual(changedValues.playcanvasRuntimeManifests)
        expect(first.playcanvasRuntimeManifests).not.toEqual(changedEntity.playcanvasRuntimeManifests)
        expect(JSON.stringify(first.playcanvasRuntimeManifests)).toContain('"speed":10')
        expect(JSON.stringify(changedEntity.playcanvasRuntimeManifests)).toContain('ship-wingman')
    })

    it('omits server-owned appearance.resolved from layout and scopedLayout hash normalization (QA-H2)', () => {
        const layoutConfig = {
            appearance: {
                mode: 'dark',
                preset: { source: 'file', id: 'universo-default', version: 1 },
                overrides: { modes: { light: { divider: '#101010' } } },
                resolved: { hash: `sha256:${'a'.repeat(64)}`, tokens: { marker: 'server-owned-materialization' } }
            }
        }

        const normalized = normalizePublicationSnapshotForHash({
            layouts: [
                { id: 'layout-appearance-1', templateKey: 'dashboard', config: layoutConfig, isDefault: true, isActive: true, sortOrder: 1 }
            ],
            scopedLayouts: [
                {
                    id: 'scoped-appearance-1',
                    scopeEntityId: 'object-a',
                    baseLayoutId: 'layout-appearance-1',
                    templateKey: 'dashboard',
                    config: layoutConfig,
                    isDefault: false,
                    isActive: true,
                    sortOrder: 1
                }
            ]
        })

        for (const section of ['layouts', 'scopedLayouts'] as const) {
            const entries = normalized[section] as Array<{ config: { appearance?: Record<string, unknown> } }>
            expect(entries).toHaveLength(1)
            const appearance = entries[0].config.appearance
            expect(appearance).toBeDefined()
            expect(appearance).not.toHaveProperty('resolved')
            expect(JSON.stringify(entries[0].config)).not.toContain('server-owned-materialization')
            expect(appearance).toMatchObject({
                mode: 'dark',
                preset: { source: 'file', id: 'universo-default', version: 1 },
                overrides: { modes: { light: { divider: '#101010' } } }
            })
        }
    })

    it('keeps re-resolution of the same appearance out of the hash payload while an overrides edit flips it (QA-H2)', () => {
        const makeConfig = (resolvedHash: string, divider: string) => ({
            appearance: {
                mode: 'dark',
                preset: { source: 'file', id: 'universo-default', version: 1 },
                overrides: { modes: { light: { divider } } },
                resolved: { hash: resolvedHash, tokens: { marker: 'server-owned-materialization' } }
            }
        })
        const makeSnapshotLayout = (config: Record<string, unknown>) => ({
            layouts: [{ id: 'layout-appearance-1', templateKey: 'dashboard', config, isDefault: true, isActive: true, sortOrder: 1 }]
        })

        const base = normalizePublicationSnapshotForHash(makeSnapshotLayout(makeConfig(`sha256:${'a'.repeat(64)}`, '#101010')))
        // Same mode/preset/overrides but a different server-side resolution (preset tokens changed upstream).
        const reResolved = normalizePublicationSnapshotForHash(makeSnapshotLayout(makeConfig(`sha256:${'b'.repeat(64)}`, '#101010')))
        // An explicit overrides edit by the user.
        const overridesEdited = normalizePublicationSnapshotForHash(makeSnapshotLayout(makeConfig(`sha256:${'a'.repeat(64)}`, '#202020')))

        const serializedBase = JSON.stringify(base.layouts)
        // Preset re-resolution must not flip the snapshot hash...
        expect(JSON.stringify(reResolved.layouts)).toBe(serializedBase)
        // ...while a local overrides edit must.
        expect(JSON.stringify(overridesEdited.layouts)).not.toBe(serializedBase)
    })
})
