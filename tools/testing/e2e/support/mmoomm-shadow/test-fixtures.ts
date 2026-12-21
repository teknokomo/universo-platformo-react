import { createHash } from 'node:crypto'
import { MMOOMM_SHADOW_PLAN_STEP_TYPES, type LocalizedText, type MmoommShadowPlan, type MmoommShadowPlanStep } from './types'
import { sha256ShadowJson } from './plan-validation'

const hashText = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')
const localized = (en: string, ru: string): LocalizedText => ({ en, ru })

export const createValidShadowPlanFixture = (): MmoommShadowPlan => {
    const authoringScenePayload = {
        settings: {},
        entities: [{ id: 'ship', name: 'Ship', components: {} }]
    }
    const labScenePayload = {
        settings: {},
        entities: [{ id: 'rock', name: 'Rock', components: {} }]
    }
    const authoringSceneText = `${JSON.stringify(authoringScenePayload, null, 2)}\n`
    const labSceneText = `${JSON.stringify(labScenePayload, null, 2)}\n`
    const scriptText = 'export class FlightControl {}\n'
    const runtimeText = 'export class FlightRuntime {}\n'
    const postingText = 'export class PostingModule {}\n'
    const compatibility = {
        platformRevision: 'a'.repeat(40),
        editor: 'v2.30.4',
        editorBuildLockHash: `sha256:${'b'.repeat(64)}`,
        runtimeEngine: '2.21.4',
        colyseusProtocol: 2
    }
    const params: Record<MmoommShadowPlanStep['type'], Record<string, unknown>> = {
        deleteCanonicalMmoommMetahubs: {
            codenames: ['UniversoMmoomm'],
            names: [localized('Universo MMOOMM', 'Universo MMOOMM')]
        },
        createMetahub: {
            name: localized('Universo MMOOMM', 'Universo MMOOMM'),
            description: localized('Browser-authored MMOOMM metahub', 'Созданный через браузер метахаб MMOOMM'),
            codename: 'UniversoMmoomm',
            template: 'playcanvas'
        },
        connectPackages: {
            packages: [
                {
                    label: 'PlayCanvas Editor',
                    packageName: '@universo-react/playcanvas-editor-frontend',
                    version: '0.1.0',
                    target: null,
                    upstreamVersion: '2.30.4'
                },
                {
                    label: 'PlayCanvas Engine',
                    packageName: '@universo-react/playcanvas-engine',
                    version: '0.1.0',
                    target: 'client',
                    upstreamVersion: '2.21.4'
                },
                {
                    label: 'Colyseus Client',
                    packageName: '@universo-react/colyseus-client',
                    version: '0.1.0',
                    target: 'client',
                    upstreamVersion: '0.17.43'
                },
                {
                    label: 'Colyseus Server',
                    packageName: '@universo-react/colyseus-server',
                    version: '0.1.0',
                    target: 'server',
                    upstreamVersion: '0.17.50'
                }
            ]
        },
        createProject: {
            projects: [
                {
                    codename: 'mmoomm_authoring',
                    name: localized('MMOOMM Authoring', 'MMOOMM Authoring'),
                    manifest: { file: 'projects/authoring.json', sha256: 'a'.repeat(64) }
                },
                {
                    codename: 'mmoomm_visual_linkup_lab',
                    name: localized('MMOOMM Visual Linkup Lab', 'MMOOMM Visual Linkup Lab'),
                    manifest: { file: 'projects/lab.json', sha256: 'b'.repeat(64) }
                }
            ]
        },
        setDefaultProject: { projectCodename: 'mmoomm_authoring' },
        authorScene: {
            scenes: [
                {
                    projectCodename: 'mmoomm_authoring',
                    codename: 'main-scene',
                    name: localized('Main Scene', 'Главная сцена'),
                    payloadSchemaVersion: '1',
                    source: { file: 'scenes/space.json', sha256: hashText(authoringSceneText) },
                    payloadSha256: sha256ShadowJson(authoringScenePayload),
                    payload: authoringScenePayload
                },
                {
                    projectCodename: 'mmoomm_visual_linkup_lab',
                    codename: 'main-scene',
                    name: localized('Main Scene', 'Главная сцена'),
                    payloadSchemaVersion: '1',
                    source: { file: 'scenes/lab.json', sha256: hashText(labSceneText) },
                    payloadSha256: sha256ShadowJson(labScenePayload),
                    payload: labScenePayload
                }
            ]
        },
        createObjectCollections: {
            objects: [
                { codename: 'FlightWorld', name: localized('Space', 'Космос'), showInMenu: true, menuIcon: 'apps' },
                {
                    codename: 'VisualLinkupLab',
                    name: localized('Visual Linkup Lab', 'Визуальная лаборатория'),
                    showInMenu: true,
                    menuIcon: 'analytics'
                },
                { codename: 'FlightShip', name: localized('Flight Ship', 'Корабль') },
                { codename: 'FlightStation', name: localized('Flight Station', 'Станция') }
            ]
        },
        createMovementCommands: {
            name: localized('Movement Commands', 'Команды движения'),
            codename: 'MovementCommands',
            values: [
                { codename: 'MoveToPoint', name: localized('Move to point', 'Перейти в точку'), isDefault: true },
                { codename: 'MoveToObject', name: localized('Move to object', 'Перейти к объекту'), isDefault: false },
                { codename: 'Stop', name: localized('Stop', 'Остановиться'), isDefault: false }
            ]
        },
        createSimulationConstants: {
            name: localized('Flight Simulation Constants', 'Константы симуляции полёта'),
            codename: 'FlightSimulationConstants',
            values: [
                { codename: 'CruiseSpeedMetersPerSecond', name: localized('Cruise speed, m/s', 'Скорость, м/с'), value: 36 },
                { codename: 'AccelerationMetersPerSecond2', name: localized('Acceleration, m/s2', 'Ускорение, м/с2'), value: 48 },
                { codename: 'DecelerationMetersPerSecond2', name: localized('Deceleration, m/s2', 'Замедление, м/с2'), value: 48 },
                { codename: 'ArrivalRadiusMeters', name: localized('Arrival radius, m', 'Радиус прибытия, м'), value: 0.5 }
            ]
        },
        authorWelcomePage: {
            codename: 'WelcomePage',
            name: localized('Welcome', 'Добро пожаловать'),
            text: 'Welcome to Universo MMOOMM'
        },
        createEconomyEnumerations: {
            enumerations: [
                {
                    name: localized('Operation Type', 'Тип операции'),
                    codename: 'OperationType',
                    values: [
                        { codename: 'StarterGrant', name: localized('Starter grant', 'Стартовый грант'), isDefault: true },
                        { codename: 'Sell', name: localized('Sell', 'Продажа'), isDefault: false },
                        { codename: 'Buy', name: localized('Buy', 'Покупка'), isDefault: false },
                        { codename: 'Mine', name: localized('Mine', 'Добыча'), isDefault: false },
                        { codename: 'Fee', name: localized('Fee', 'Комиссия'), isDefault: false }
                    ]
                },
                {
                    name: localized('Unit', 'Единица измерения'),
                    codename: 'Unit',
                    values: [
                        { codename: 'Kg', name: localized('Kilogram', 'Килограмм'), isDefault: true },
                        { codename: 'Liter', name: localized('Liter', 'Литр'), isDefault: false },
                        { codename: 'Unit', name: localized('Unit', 'Штука'), isDefault: false },
                        { codename: 'M3', name: localized('Cubic meter', 'Кубический метр'), isDefault: false }
                    ]
                }
            ]
        },
        createEconomyConstants: {
            constants: {
                name: localized('Economy Constants', 'Константы экономики'),
                codename: 'EconomyConstants',
                values: [
                    { codename: 'CurrencyCode', name: localized('Currency code', 'Код валюты'), value: 'CR', dataType: 'String' },
                    { codename: 'StartingBalance', name: localized('Starting balance', 'Стартовый баланс'), value: 1000 },
                    { codename: 'StartingOreKg', name: localized('Starting ore, kg', 'Стартовая руда, кг'), value: 10 },
                    { codename: 'OrePricePerKg', name: localized('Ore price per kg', 'Цена руды за кг'), value: 10 },
                    { codename: 'FuelPricePerLiter', name: localized('Fuel price per liter', 'Цена топлива за литр'), value: 5 },
                    { codename: 'MaxCargoMassKg', name: localized('Max cargo mass, kg', 'Макс. масса груза, кг'), value: 100 },
                    { codename: 'MarketRadiusMeters', name: localized('Market radius, m', 'Радиус рынка, м'), value: 80 }
                ]
            }
        },
        createEconomyObjects: {
            objects: [
                {
                    codename: 'Nomenclature',
                    name: localized('Nomenclature', 'Номенклатура'),
                    components: [
                        { codename: 'Code', dataType: 'STRING', required: true },
                        { codename: 'Name', dataType: 'STRING' },
                        { codename: 'Unit', dataType: 'REF', ref: { kind: 'enumeration', codename: 'Unit' } },
                        { codename: 'MassPerUnit', dataType: 'NUMBER', required: true, scale: 3 },
                        { codename: 'VolumePerUnit', dataType: 'NUMBER', scale: 3 },
                        { codename: 'BasePrice', dataType: 'NUMBER', required: true },
                        { codename: 'Status', dataType: 'STRING' }
                    ]
                },
                {
                    codename: 'Wallet',
                    name: localized('Wallet', 'Кошелёк'),
                    recordAccess: { mode: 'ownerOnly', ownerColumnName: '_upl_created_by' },
                    components: [
                        { codename: 'OwnerKey', dataType: 'STRING', required: true },
                        { codename: 'Currency', dataType: 'STRING', required: true },
                        { codename: 'Status', dataType: 'STRING' }
                    ]
                },
                {
                    codename: 'Operation',
                    name: localized('Operation', 'Операция'),
                    recordAccess: { mode: 'ownerOnly', ownerColumnName: '_upl_created_by' },
                    components: [
                        {
                            codename: 'OperationType',
                            dataType: 'REF',
                            required: true,
                            ref: { kind: 'enumeration', codename: 'OperationType' }
                        },
                        { codename: 'Wallet', dataType: 'REF', required: true, ref: { kind: 'object', codename: 'Wallet' } },
                        { codename: 'Station', dataType: 'REF', ref: { kind: 'object', codename: 'FlightStation' } },
                        { codename: 'Nomenclature', dataType: 'REF', ref: { kind: 'object', codename: 'Nomenclature' } },
                        { codename: 'Quantity', dataType: 'NUMBER', required: true, scale: 3, serverOwned: true },
                        { codename: 'UnitPrice', dataType: 'NUMBER', required: true, serverOwned: true },
                        { codename: 'TotalPrice', dataType: 'NUMBER', required: true, scale: 3, serverOwned: true },
                        { codename: 'OccurredAt', dataType: 'DATE', required: true },
                        { codename: 'Status', dataType: 'STRING' },
                        { codename: 'OperationKind', dataType: 'STRING', serverOwned: true },
                        { codename: 'AsteroidCode', dataType: 'STRING', serverOwned: true }
                    ]
                }
            ]
        },
        configureEconomyRegisters: {
            registers: [
                {
                    codename: 'WalletLedger',
                    name: localized('WalletLedger', 'WalletLedger'),
                    components: [
                        { codename: 'WalletKey', dataType: 'STRING', required: true },
                        { codename: 'Currency', dataType: 'STRING', required: true },
                        { codename: 'OperationType', dataType: 'REF', ref: { kind: 'enumeration', codename: 'OperationType' } },
                        { codename: 'Amount', dataType: 'NUMBER', required: true, scale: 3 },
                        { codename: 'OccurredAt', dataType: 'DATE', required: true },
                        { codename: 'SourceObjectId', dataType: 'STRING', required: true },
                        { codename: 'SourceRowId', dataType: 'STRING', required: true },
                        { codename: 'SourceLineId', dataType: 'STRING' }
                    ],
                    fieldRoles: [
                        { fieldCodename: 'WalletKey', role: 'dimension' },
                        { fieldCodename: 'Currency', role: 'dimension' },
                        { fieldCodename: 'OperationType', role: 'dimension' },
                        { fieldCodename: 'Amount', role: 'resource', aggregate: 'sum' },
                        { fieldCodename: 'OccurredAt', role: 'component' },
                        { fieldCodename: 'SourceObjectId', role: 'component' },
                        { fieldCodename: 'SourceRowId', role: 'component' },
                        { fieldCodename: 'SourceLineId', role: 'component' }
                    ],
                    projections: [
                        { codename: 'walletBalance', kind: 'balance', dimensions: ['WalletKey', 'Currency'], resources: ['Amount'] },
                        { codename: 'walletTurnover', kind: 'turnover', dimensions: ['WalletKey', 'Currency'], resources: ['Amount'] }
                    ]
                },
                {
                    codename: 'InventoryLedger',
                    name: localized('InventoryLedger', 'InventoryLedger'),
                    components: [
                        { codename: 'OwnerKey', dataType: 'STRING', required: true },
                        { codename: 'StationCode', dataType: 'STRING', required: true },
                        { codename: 'NomenclatureCode', dataType: 'STRING', required: true },
                        { codename: 'Quantity', dataType: 'NUMBER', required: true, scale: 3 },
                        { codename: 'Cost', dataType: 'NUMBER', required: true, scale: 3 },
                        { codename: 'OccurredAt', dataType: 'DATE', required: true },
                        { codename: 'SourceObjectId', dataType: 'STRING', required: true },
                        { codename: 'SourceRowId', dataType: 'STRING', required: true },
                        { codename: 'SourceLineId', dataType: 'STRING' }
                    ],
                    fieldRoles: [
                        { fieldCodename: 'OwnerKey', role: 'dimension' },
                        { fieldCodename: 'StationCode', role: 'dimension' },
                        { fieldCodename: 'NomenclatureCode', role: 'dimension' },
                        { fieldCodename: 'Quantity', role: 'resource', aggregate: 'sum' },
                        { fieldCodename: 'Cost', role: 'resource', aggregate: 'sum' },
                        { fieldCodename: 'OccurredAt', role: 'component' },
                        { fieldCodename: 'SourceObjectId', role: 'component' },
                        { fieldCodename: 'SourceRowId', role: 'component' },
                        { fieldCodename: 'SourceLineId', role: 'component' }
                    ],
                    projections: [
                        {
                            codename: 'stockBalance',
                            kind: 'balance',
                            dimensions: ['OwnerKey', 'NomenclatureCode'],
                            resources: ['Quantity', 'Cost']
                        },
                        {
                            codename: 'stockTurnover',
                            kind: 'turnover',
                            dimensions: ['OwnerKey', 'NomenclatureCode'],
                            resources: ['Quantity', 'Cost']
                        },
                        {
                            codename: 'stockByStation',
                            kind: 'balance',
                            dimensions: ['OwnerKey', 'StationCode', 'NomenclatureCode'],
                            resources: ['Quantity', 'Cost']
                        }
                    ]
                }
            ]
        },
        createEconomyPostingModule: {
            codename: 'mmoomm-economy-posting-module',
            name: localized('Mmoomm Economy Posting Module', 'Модуль проведения операций экономики MMOOMM'),
            role: 'module',
            scope: 'metahub',
            capabilities: ['lifecycle', 'metadata.read', 'records.read'],
            attachedToObjectCodename: 'Operation',
            source: { file: 'modules/posting.ts', sha256: hashText(postingText), text: postingText }
        },
        configureOperationPosting: {
            behavior: {
                objectCodename: 'Operation',
                mode: 'transactional',
                postingMode: 'manual',
                moduleCodename: 'mmoomm-economy-posting-module',
                targetLedgers: ['WalletLedger', 'InventoryLedger'],
                lifecycleStates: [
                    { codename: 'Draft', isInitial: true },
                    { codename: 'Posted', isInitial: false },
                    { codename: 'Voided', isInitial: false }
                ],
                recordNumberPrefix: 'OP-',
                effectiveDateFieldCodename: 'OccurredAt',
                immutability: 'posted'
            }
        },
        addFlightStationMarketComponents: {
            objectCodename: 'FlightStation',
            components: [
                { codename: 'MarketEnabled', dataType: 'BOOLEAN', required: true },
                { codename: 'MarketFeePercent', dataType: 'NUMBER', required: true }
            ]
        },
        seedEconomyRows: {
            rows: [
                { objectCodename: 'FlightStation', key: 'flight-station', data: { MarketEnabled: true, MarketFeePercent: 0 } },
                {
                    objectCodename: 'Nomenclature',
                    key: 'ore',
                    data: {
                        Code: 'ORE',
                        Name: 'Ore',
                        Unit: { enumerationCodename: 'Unit', valueCodename: 'Kg' },
                        MassPerUnit: 1,
                        VolumePerUnit: 0.001,
                        BasePrice: 10,
                        Status: 'Active'
                    }
                },
                {
                    objectCodename: 'Nomenclature',
                    key: 'fuel',
                    data: {
                        Code: 'FUEL',
                        Name: 'Fuel',
                        Unit: { enumerationCodename: 'Unit', valueCodename: 'Liter' },
                        MassPerUnit: 0.8,
                        VolumePerUnit: 0.001,
                        BasePrice: 5,
                        Status: 'Active'
                    }
                }
            ]
        },
        createMiningEnumerationAndConstants: {
            enumeration: {
                name: localized('Asteroid Status', 'Статус астероида'),
                codename: 'AsteroidStatus',
                values: [
                    { codename: 'Active', name: localized('Active', 'Активен'), isDefault: true },
                    { codename: 'Depleted', name: localized('Depleted', 'Исчерпан'), isDefault: false }
                ]
            },
            constants: {
                name: localized('Mining Constants', 'Константы добычи'),
                codename: 'MiningConstants',
                values: [
                    { codename: 'MiningRadiusMeters', name: localized('Mining radius, m', 'Радиус добычи, м'), value: 80 },
                    { codename: 'MiningCooldownMs', name: localized('Mining cooldown, ms', 'Перезарядка добычи, мс'), value: 350 },
                    { codename: 'ChunksPerHitMin', name: localized('Chunks per hit, min', 'Фрагментов за удар, мин'), value: 1 },
                    { codename: 'ChunksPerHitMax', name: localized('Chunks per hit, max', 'Фрагментов за удар, макс'), value: 3 },
                    {
                        codename: 'ChunkMassMinKg',
                        name: localized('Chunk mass min, kg', 'Мин. масса фрагмента, кг'),
                        value: 0.8,
                        scale: 3,
                        sortOrder: 5
                    },
                    {
                        codename: 'ChunkMassMaxKg',
                        name: localized('Chunk mass max, kg', 'Макс. масса фрагмента, кг'),
                        value: 3.2,
                        scale: 3,
                        sortOrder: 6
                    },
                    {
                        codename: 'ChunkMassSkew',
                        name: localized('Chunk mass skew', 'Коэффициент массы фрагмента'),
                        value: 1.6,
                        scale: 3,
                        sortOrder: 7
                    },
                    {
                        codename: 'ChunkVisualLifetimeMs',
                        name: localized('Chunk visual lifetime, ms', 'Время жизни фрагмента, мс'),
                        value: 900
                    },
                    { codename: 'MiningStatePollMs', name: localized('Mining state poll, ms', 'Опрос состояния добычи, мс'), value: 2000 }
                ]
            }
        },
        createMiningObjects: {
            object: {
                codename: 'Asteroid',
                name: localized('Asteroid', 'Астероид'),
                components: [
                    { codename: 'Code', dataType: 'STRING', required: true },
                    { codename: 'Name', dataType: 'STRING' },
                    { codename: 'ResourceCode', dataType: 'STRING', required: true },
                    { codename: 'PositionX', dataType: 'NUMBER', required: true },
                    { codename: 'PositionY', dataType: 'NUMBER', required: true },
                    { codename: 'PositionZ', dataType: 'NUMBER', required: true },
                    { codename: 'Scale', dataType: 'NUMBER', required: true },
                    { codename: 'TotalQuantityKg', dataType: 'NUMBER', required: true, scale: 3 },
                    { codename: 'RemainingQuantityKg', dataType: 'NUMBER', required: true, scale: 3, serverOwned: true },
                    { codename: 'Status', dataType: 'REF', ref: { kind: 'enumeration', codename: 'AsteroidStatus' }, serverOwned: true },
                    { codename: 'VisualVariant', dataType: 'NUMBER' },
                    { codename: 'ChunkMinKg', dataType: 'NUMBER', scale: 3 },
                    { codename: 'ChunkMaxKg', dataType: 'NUMBER', scale: 3 },
                    { codename: 'LastMinedAt', dataType: 'DATE', serverOwned: true }
                ]
            }
        },
        createDomainObjects: {
            objects: [
                {
                    codename: 'FlightRoute',
                    name: localized('Flight Route', 'Маршрут полёта'),
                    components: [
                        { codename: 'Code', dataType: 'STRING', required: true },
                        { codename: 'Destination', dataType: 'REF', ref: { kind: 'object', codename: 'FlightRoute' } },
                        { codename: 'Movement', dataType: 'REF', ref: { kind: 'enumeration', codename: 'MovementCommands' } },
                        { codename: 'Speed', dataType: 'NUMBER', scale: 2 },
                        { codename: 'Active', dataType: 'BOOLEAN' },
                        { codename: 'StartedAt', dataType: 'DATE' }
                    ]
                },
                {
                    codename: 'FlightWaypoint',
                    name: localized('Flight Waypoint', 'Путевая точка'),
                    components: [
                        { codename: 'Code', dataType: 'STRING', required: true },
                        { codename: 'Route', dataType: 'REF', required: true, ref: { kind: 'object', codename: 'FlightRoute' } }
                    ]
                }
            ]
        },
        seedAsteroidRows: {
            objectCodename: 'Asteroid',
            rows: [1, 2, 3, 4, 5].map((index) => ({
                Code: `AST-0${index}`,
                Name: `Asteroid A-0${index}`,
                ResourceCode: 'ORE',
                PositionX: -249 + index,
                PositionY: index,
                PositionZ: 274 + index,
                Scale: 7 + index,
                TotalQuantityKg: 100 + index,
                RemainingQuantityKg: 100 + index,
                Status: { enumerationCodename: 'AsteroidStatus', valueCodename: 'Active' },
                VisualVariant: index,
                ChunkMinKg: 0.8,
                ChunkMaxKg: 3.2
            }))
        },
        seedDomainRows: {
            rows: [
                {
                    objectCodename: 'FlightRoute',
                    key: 'home',
                    data: {
                        Code: 'home',
                        Movement: { enumerationCodename: 'MovementCommands', valueCodename: 'Stop' },
                        Speed: 0,
                        Active: true,
                        StartedAt: '2026-12-05'
                    }
                },
                {
                    objectCodename: 'FlightRoute',
                    key: 'relay',
                    data: {
                        Code: 'relay',
                        Destination: { $objectRef: { objectCodename: 'FlightRoute', key: 'home' } },
                        Movement: { enumerationCodename: 'MovementCommands', valueCodename: 'MoveToPoint' },
                        Speed: 120.5,
                        Active: true,
                        StartedAt: '2026-12-05'
                    }
                },
                {
                    objectCodename: 'FlightWaypoint',
                    key: 'home',
                    data: {
                        Code: 'home',
                        Route: { $objectRef: { objectCodename: 'FlightRoute', key: 'relay' } }
                    }
                }
            ]
        },
        authorScripts: {
            projectCodename: 'mmoomm_authoring',
            scripts: [
                {
                    assetId: 'flight-control',
                    scriptName: 'flightControl',
                    source: { file: 'scripts/flight-control.mjs', sha256: hashText(scriptText), text: scriptText }
                }
            ]
        },
        bindSceneScripts: {
            projectCodename: 'mmoomm_authoring',
            sceneCodename: 'main-scene',
            bindings: [{ sceneEntityStableId: 'ship', scriptName: 'flightControl', attributeValues: {}, sortOrder: 0, enabled: true }]
        },
        createRuntimeModules: {
            modules: [
                {
                    codename: 'fixed-tick-flight-runtime',
                    name: localized('Fixed Tick Flight Runtime', 'Runtime полёта с фиксированным шагом'),
                    role: 'module',
                    scope: 'metahub',
                    capabilities: ['metadata.read', 'records.read'],
                    source: { file: 'modules/runtime.ts', sha256: hashText(runtimeText), text: runtimeText }
                }
            ]
        },
        publishProjects: { projectCodenames: ['mmoomm_authoring', 'mmoomm_visual_linkup_lab'] },
        createLayouts: {
            baseLayout: { key: 'default', name: localized('Universo MMOOMM', 'Universo MMOOMM'), isDefault: true },
            scopedLayouts: [
                {
                    key: 'space-runtime',
                    name: localized('Space runtime', 'Runtime Космоса'),
                    scopeObjectCodename: 'FlightWorld',
                    behaviorConfig: { objectBehavior: { showCreateButton: false } }
                },
                {
                    key: 'visual-linkup-lab-runtime',
                    name: localized('Visual Linkup Lab runtime', 'Runtime визуальной лаборатории'),
                    scopeObjectCodename: 'VisualLinkupLab',
                    behaviorConfig: { objectBehavior: { showCreateButton: false } }
                }
            ]
        },
        configureRuntimeLayout: {
            baseLayoutKey: 'default',
            welcome: {
                layoutKey: 'default',
                title: localized('Universo MMOOMM', 'Universo MMOOMM'),
                text: 'Welcome to Universo MMOOMM',
                behaviorConfig: { objectBehavior: { showCreateButton: false } }
            },
            widgets: [
                {
                    layoutKey: 'space-runtime',
                    widgetKey: 'playcanvas-canvas',
                    title: localized('Universo MMOOMM', 'Universo MMOOMM'),
                    projectCodename: 'mmoomm_authoring',
                    sceneCodename: 'main-scene',
                    realtimeServerModuleCodename: 'fixed-tick-flight-runtime'
                },
                {
                    layoutKey: 'visual-linkup-lab-runtime',
                    widgetKey: 'playcanvas-canvas',
                    title: localized('Visual Linkup Lab', 'Визуальная лаборатория'),
                    projectCodename: 'mmoomm_visual_linkup_lab',
                    sceneCodename: 'main-scene'
                }
            ]
        },
        publishAndCreateApplication: {
            publication: {
                key: 'mmoomm-runtime',
                name: localized('Universo MMOOMM Runtime', 'Runtime Universo MMOOMM')
            },
            application: {
                key: 'mmoomm-app',
                name: localized('Universo MMOOMM App', 'Приложение Universo MMOOMM')
            },
            createConnectorSchema: true
        },
        verifyRuntime: {
            projects: [
                { projectCodename: 'mmoomm_authoring', expectedScriptNames: ['flightControl'], expectNoScripts: false },
                { projectCodename: 'mmoomm_visual_linkup_lab', expectedScriptNames: [], expectNoScripts: true }
            ],
            scopedLayoutCount: 2,
            viewports: [
                { name: 'mobile', width: 390, height: 844 },
                { name: 'tablet', width: 768, height: 1024 },
                { name: 'desktop', width: 1920, height: 1080 }
            ]
        },
        exportSnapshot: {
            format: 'platformo-shadow-export-v1',
            include: ['metahub', 'snapshot'],
            snapshotOwner: 'platformo'
        }
    }
    return {
        schemaVersion: 1,
        product: 'universo-mmoomm',
        productVersion: '0.1.0',
        platformCompatibility: compatibility,
        sourceBundle: {
            schemaVersion: 1,
            product: 'universo-mmoomm',
            productVersion: '0.1.0',
            platformCompatibility: { ...compatibility },
            projects: [
                { codename: 'mmoomm_authoring', manifestFile: 'projects/authoring.json' },
                { codename: 'mmoomm_visual_linkup_lab', manifestFile: 'projects/lab.json' }
            ],
            files: [
                { file: 'projects/authoring.json', sha256: 'a'.repeat(64) },
                { file: 'projects/lab.json', sha256: 'b'.repeat(64) },
                { file: 'scenes/space.json', sha256: hashText(authoringSceneText) },
                { file: 'scenes/lab.json', sha256: hashText(labSceneText) },
                { file: 'scripts/flight-control.mjs', sha256: hashText(scriptText) },
                { file: 'modules/posting.ts', sha256: hashText(postingText) },
                { file: 'modules/runtime.ts', sha256: hashText(runtimeText) }
            ]
        },
        steps: MMOOMM_SHADOW_PLAN_STEP_TYPES.map((type, index) => ({
            id: type,
            type,
            ...(index > 0 ? { dependsOn: [MMOOMM_SHADOW_PLAN_STEP_TYPES[index - 1]] } : {}),
            params: params[type]
        }))
    }
}
