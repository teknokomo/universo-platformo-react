import type { DbExecutor } from '@universo-react/utils'
import * as runtimeDomainStore from '../../persistence/runtimeMmoommDomainStore'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'
import * as flightRoomBridge from '../../services/runtimeFlightRoomBridge'
import * as inventoryLedger from '../../services/runtimeMmoommInventoryLedger'
import * as starterShip from '../../services/runtimeMmoommStarterShip'
import { executeMmoommShipIntegrityCommand } from '../../services/runtimeMmoommShipIntegrityCommandService'

describe('MMOOMM ship integrity persistence bounds', () => {
    afterEach(() => {
        jest.restoreAllMocks()
    })

    it.each([
        { name: 'event history', revision: 128, nextEvents: 129, oversizedEvent: false },
        { name: 'serialized state', revision: 127, nextEvents: 128, oversizedEvent: true }
    ])('does not persist a transition beyond the $name bound', async ({ revision, nextEvents, oversizedEvent }) => {
        const actorId = '019b0000-0000-7000-8000-000000000101'
        const applicationId = '019b0000-0000-7000-8000-000000000102'
        const shipId = '019b0000-0000-7000-8000-000000000103'
        const stateId = '019b0000-0000-7000-8000-000000000104'
        const operationId = '019b0000-0000-7000-8000-000000000105'
        const worldId = '019b0000-0000-7000-8000-000000000106'
        const hazardId = '019b0000-0000-7000-8000-000000000107'
        const hazard = { hazardId, damagePerActivation: 1, cooldownMs: 1_000 }
        const repairPolicy = { resourceCostPerIntegrity: { ORE: 1 } }
        const makeState = (stateRevision: number, eventCount: number, includeLargeEvent = false) => ({
            schemaVersion: 1,
            shipId,
            ownerUserId: actorId,
            revision: stateRevision,
            integrity: 50,
            maxIntegrity: 100,
            defenseRating: 0,
            testHazard: hazard,
            repairPolicy,
            events: Array.from({ length: eventCount }, (_, index) =>
                includeLargeEvent && index === eventCount - 1 ? 'x'.repeat(66_000) : `event-${index}`
            ),
            operations: Array.from({ length: stateRevision }, (_, index) => ({ operationId: `operation-${index}` }))
        })
        const initialState = makeState(revision, revision)
        const transitionState = makeState(revision + 1, nextEvents, oversizedEvent)
        const shipRow = {
            id: shipId,
            version: 1,
            fields: {
                OwnerUserId: actorId,
                WorldId: worldId,
                NameEn: 'Scout',
                NameRu: 'Разведчик',
                ActiveTransferId: null,
                PositionX: 0,
                PositionY: 0,
                PositionZ: 0,
                ControllerId: null,
                ControllerExpiresAtMs: null,
                ControllerFencingToken: 0
            }
        }
        const policyRow = {
            id: '019b0000-0000-7000-8000-000000000108',
            version: 1,
            fields: {
                Code: 'standard',
                NameEn: 'Standard',
                NameRu: 'Стандартный',
                MaxIntegrity: 100,
                InitialIntegrity: 100,
                DefenseRating: 0,
                HazardNameEn: 'Test hazard',
                HazardNameRu: 'Тестовая опасность',
                HazardDescriptionEn: 'A bounded test hazard.',
                HazardDescriptionRu: 'Ограниченная тестовая опасность.',
                TestHazardJson: JSON.stringify(hazard),
                RepairNameEn: 'Repair',
                RepairNameRu: 'Ремонт',
                RepairDescriptionEn: 'Repair the ship.',
                RepairDescriptionRu: 'Отремонтируйте корабль.',
                RepairPolicyJson: JSON.stringify(repairPolicy)
            }
        }
        const stateRow = {
            id: stateId,
            version: 1,
            fields: { ShipId: shipId, OwnerUserId: actorId, Revision: revision, StateJson: JSON.stringify(initialState) }
        }
        const itemRow = {
            id: '019b0000-0000-7000-8000-000000000109',
            version: 1,
            fields: { Code: 'ORE', NameEn: 'Ore', NameRu: 'Руда' }
        }
        const fieldTypes = new Map<string, Map<string, { dataType: string }>>([
            [
                'FlightShip',
                new Map([
                    ['OwnerUserId', { dataType: 'STRING' }],
                    ['WorldId', { dataType: 'REF' }],
                    ['PositionX', { dataType: 'NUMBER' }],
                    ['PositionY', { dataType: 'NUMBER' }],
                    ['PositionZ', { dataType: 'NUMBER' }],
                    ['ActiveTransferId', { dataType: 'STRING' }],
                    ['NameEn', { dataType: 'STRING' }],
                    ['NameRu', { dataType: 'STRING' }]
                ])
            ],
            [
                'MmoommShipIntegrityPolicy',
                new Map([
                    ...[
                        'Code',
                        'NameEn',
                        'NameRu',
                        'HazardNameEn',
                        'HazardNameRu',
                        'HazardDescriptionEn',
                        'HazardDescriptionRu',
                        'TestHazardJson',
                        'RepairNameEn',
                        'RepairNameRu',
                        'RepairDescriptionEn',
                        'RepairDescriptionRu',
                        'RepairPolicyJson'
                    ].map((field) => [field, { dataType: 'STRING' }] as const),
                    ['MaxIntegrity', { dataType: 'NUMBER' }],
                    ['InitialIntegrity', { dataType: 'NUMBER' }],
                    ['DefenseRating', { dataType: 'NUMBER' }]
                ])
            ],
            [
                'MmoommShipIntegrityState',
                new Map([
                    ['ShipId', { dataType: 'REF' }],
                    ['OwnerUserId', { dataType: 'STRING' }],
                    ['Revision', { dataType: 'NUMBER' }],
                    ['StateJson', { dataType: 'STRING' }]
                ])
            ],
            [
                'MmoommShipRepairService',
                new Map([
                    ['Code', { dataType: 'STRING' }],
                    ['StationId', { dataType: 'REF' }],
                    ['NameEn', { dataType: 'STRING' }],
                    ['NameRu', { dataType: 'STRING' }],
                    ['IsEnabled', { dataType: 'BOOLEAN' }]
                ])
            ],
            [
                'MmoommOperationsStation',
                new Map([
                    ['NameEn', { dataType: 'STRING' }],
                    ['NameRu', { dataType: 'STRING' }],
                    ['WorldId', { dataType: 'REF' }],
                    ['PositionX', { dataType: 'NUMBER' }],
                    ['PositionY', { dataType: 'NUMBER' }],
                    ['PositionZ', { dataType: 'NUMBER' }],
                    ['DockingRangeMeters', { dataType: 'NUMBER' }],
                    ['IsPublic', { dataType: 'BOOLEAN' }]
                ])
            ],
            [
                'MmoommShipOperationsState',
                new Map([
                    ['ShipId', { dataType: 'REF' }],
                    ['OwnerUserId', { dataType: 'STRING' }],
                    ['CargoJson', { dataType: 'STRING' }],
                    ['UpdatedAtMs', { dataType: 'NUMBER' }]
                ])
            ],
            [
                'MmoommItemDefinition',
                new Map([
                    ['Code', { dataType: 'STRING' }],
                    ['NameEn', { dataType: 'STRING' }],
                    ['NameRu', { dataType: 'STRING' }]
                ])
            ]
        ])
        const domain = {
            resolveObject: async (codename: string) => ({
                id: '019b0000-0000-7000-8000-000000000110',
                codename,
                tableName: codename,
                fields: fieldTypes.get(codename) ?? new Map()
            }),
            findByField: async (codename: string) => {
                if (codename === 'MmoommShipIntegrityPolicy') return policyRow
                if (codename === 'MmoommShipIntegrityState') return stateRow
                if (codename === 'MmoommItemDefinition') return itemRow
                return null
            },
            lockAdvisory: jest.fn().mockResolvedValue(undefined),
            update: jest.fn().mockResolvedValue(undefined)
        }
        jest.spyOn(runtimeDomainStore, 'createMmoommDomainStore').mockReturnValue(domain as never)
        jest.spyOn(starterShip, 'ensureMmoommStarterShip').mockResolvedValue(shipRow as never)
        jest.spyOn(flightRoomBridge, 'describeFlightContextForRuntimeScope').mockResolvedValue(null)

        const policy = {
            createMmoommShipIntegrityState: jest.fn(),
            parseMmoommShipIntegrityState: jest.fn((value: unknown) => value),
            transitionMmoommShipIntegrity: jest.fn(() => ({
                ok: true,
                changed: true,
                replayed: false,
                state: transitionState,
                hostCommands: [
                    {
                        type: 'compare_and_set_ship_integrity',
                        expectedRevision: revision,
                        nextState: transitionState
                    }
                ]
            }))
        }
        const context: MmoommRuntimeCommandContext = {
            applicationId,
            schemaName: 'app_runtime',
            actorId,
            workspaceId: null,
            workspacesEnabled: false,
            runtimeScopeId: applicationId
        }
        const command: ParsedMmoommRuntimeCommand = { commandName: 'mmoomm.ship-integrity.trigger-hazard', operationId }

        await expect(
            executeMmoommShipIntegrityCommand({
                executor: {} as DbExecutor,
                context,
                policy: policy as never,
                command,
                payload: { expectedRevision: revision },
                nowMs: 1_800_000_000_000
            })
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE' } })
        expect(domain.update).not.toHaveBeenCalled()
    })

    it('accepts an exact repair-material exhaustion and persists the canonical inventory debit', async () => {
        const actorId = '019b0000-0000-7000-8000-000000000201'
        const applicationId = '019b0000-0000-7000-8000-000000000202'
        const shipId = '019b0000-0000-7000-8000-000000000203'
        const stateId = '019b0000-0000-7000-8000-000000000204'
        const operationId = '019b0000-0000-7000-8000-000000000205'
        const worldId = '019b0000-0000-7000-8000-000000000206'
        const hazardId = '019b0000-0000-7000-8000-000000000207'
        const stationId = '019b0000-0000-7000-8000-000000000208'
        const integrityJournalId = '019b0000-0000-7000-8000-000000000209'
        const hazard = { hazardId, damagePerActivation: 20, cooldownMs: 1_000 }
        const repairPolicy = { resourceCostPerIntegrity: { ALLOY: 1 } }
        const initialState = {
            schemaVersion: 1,
            shipId,
            ownerUserId: actorId,
            revision: 0,
            integrity: 99,
            maxIntegrity: 100,
            defenseRating: 8,
            testHazard: hazard,
            repairPolicy,
            events: [],
            operations: []
        }
        const nextState = {
            ...initialState,
            revision: 1,
            integrity: 100,
            events: [
                {
                    type: 'station_repair',
                    occurredAtMs: 1_800_000_000_000,
                    integrityBefore: 99,
                    integrityAfter: 100,
                    resourceCosts: { ALLOY: 1 }
                }
            ],
            operations: [{ operationId }]
        }
        const shipRow = {
            id: shipId,
            version: 1,
            fields: {
                OwnerUserId: actorId,
                WorldId: worldId,
                NameEn: 'Scout',
                NameRu: 'Разведчик',
                ActiveTransferId: null,
                PositionX: 0,
                PositionY: 0,
                PositionZ: 0,
                ControllerId: null,
                ControllerExpiresAtMs: null,
                ControllerFencingToken: 0
            }
        }
        const policyRow = {
            id: '019b0000-0000-7000-8000-000000000210',
            version: 1,
            fields: {
                Code: 'standard',
                NameEn: 'Standard',
                NameRu: 'Стандартный',
                MaxIntegrity: 100,
                InitialIntegrity: 100,
                DefenseRating: 8,
                HazardNameEn: 'Test hazard',
                HazardNameRu: 'Тестовая опасность',
                HazardDescriptionEn: 'A bounded test hazard.',
                HazardDescriptionRu: 'Ограниченная тестовая опасность.',
                TestHazardJson: JSON.stringify(hazard),
                RepairNameEn: 'Repair',
                RepairNameRu: 'Ремонт',
                RepairDescriptionEn: 'Repair the ship.',
                RepairDescriptionRu: 'Отремонтируйте корабль.',
                RepairPolicyJson: JSON.stringify(repairPolicy)
            }
        }
        const stateRow = {
            id: stateId,
            version: 1,
            fields: { ShipId: shipId, OwnerUserId: actorId, Revision: 0, StateJson: JSON.stringify(initialState) }
        }
        const stationRow = {
            id: stationId,
            version: 1,
            fields: {
                Code: 'SOL_OPERATIONS',
                NameEn: 'Sol Operations Station',
                NameRu: 'Операционная станция Солнца',
                WorldId: worldId,
                PositionX: 0,
                PositionY: 0,
                PositionZ: 0,
                DockingRangeMeters: 100,
                IsPublic: true
            }
        }
        const repairServiceRow = {
            id: '019b0000-0000-7000-8000-000000000211',
            version: 1,
            fields: {
                Code: 'SOL_REPAIR',
                StationId: stationId,
                NameEn: 'Sol repair service',
                NameRu: 'Ремонтная служба Солнца',
                IsEnabled: true
            }
        }
        const itemRow = {
            id: '019b0000-0000-7000-8000-000000000212',
            version: 1,
            fields: { Code: 'ALLOY', NameEn: 'Alloy', NameRu: 'Сплав' }
        }
        const fieldTypes = new Map<string, Map<string, { dataType: string }>>([
            [
                'FlightShip',
                new Map([
                    ['OwnerUserId', { dataType: 'STRING' }],
                    ['WorldId', { dataType: 'REF' }],
                    ['PositionX', { dataType: 'NUMBER' }],
                    ['PositionY', { dataType: 'NUMBER' }],
                    ['PositionZ', { dataType: 'NUMBER' }],
                    ['ActiveTransferId', { dataType: 'STRING' }],
                    ['NameEn', { dataType: 'STRING' }],
                    ['NameRu', { dataType: 'STRING' }]
                ])
            ],
            [
                'MmoommShipIntegrityPolicy',
                new Map([
                    ...[
                        'Code',
                        'NameEn',
                        'NameRu',
                        'HazardNameEn',
                        'HazardNameRu',
                        'HazardDescriptionEn',
                        'HazardDescriptionRu',
                        'TestHazardJson',
                        'RepairNameEn',
                        'RepairNameRu',
                        'RepairDescriptionEn',
                        'RepairDescriptionRu',
                        'RepairPolicyJson'
                    ].map((field) => [field, { dataType: 'STRING' }] as const),
                    ['MaxIntegrity', { dataType: 'NUMBER' }],
                    ['InitialIntegrity', { dataType: 'NUMBER' }],
                    ['DefenseRating', { dataType: 'NUMBER' }]
                ])
            ],
            [
                'MmoommShipIntegrityState',
                new Map([
                    ['ShipId', { dataType: 'REF' }],
                    ['OwnerUserId', { dataType: 'STRING' }],
                    ['Revision', { dataType: 'NUMBER' }],
                    ['StateJson', { dataType: 'STRING' }]
                ])
            ],
            [
                'MmoommShipRepairService',
                new Map([
                    ['Code', { dataType: 'STRING' }],
                    ['StationId', { dataType: 'REF' }],
                    ['NameEn', { dataType: 'STRING' }],
                    ['NameRu', { dataType: 'STRING' }],
                    ['IsEnabled', { dataType: 'BOOLEAN' }]
                ])
            ],
            [
                'MmoommOperationsStation',
                new Map([
                    ['Code', { dataType: 'STRING' }],
                    ['NameEn', { dataType: 'STRING' }],
                    ['NameRu', { dataType: 'STRING' }],
                    ['WorldId', { dataType: 'REF' }],
                    ['PositionX', { dataType: 'NUMBER' }],
                    ['PositionY', { dataType: 'NUMBER' }],
                    ['PositionZ', { dataType: 'NUMBER' }],
                    ['DockingRangeMeters', { dataType: 'NUMBER' }],
                    ['IsPublic', { dataType: 'BOOLEAN' }]
                ])
            ],
            [
                'MmoommItemDefinition',
                new Map([
                    ['Code', { dataType: 'STRING' }],
                    ['NameEn', { dataType: 'STRING' }],
                    ['NameRu', { dataType: 'STRING' }]
                ])
            ]
        ])
        const domain = {
            resolveObject: jest.fn(async (codename: string) => ({
                id: codename === 'MmoommShipIntegrityState' ? integrityJournalId : worldId,
                codename,
                tableName: codename,
                fields: fieldTypes.get(codename) ?? new Map()
            })),
            findByField: jest.fn(async (codename: string) => {
                if (codename === 'MmoommShipIntegrityPolicy') return policyRow
                if (codename === 'MmoommShipIntegrityState') return stateRow
                if (codename === 'MmoommItemDefinition') return itemRow
                return null
            }),
            findById: jest.fn(async (codename: string, rowId: string) =>
                codename === 'MmoommOperationsStation' && rowId === stationId ? stationRow : null
            ),
            list: jest.fn(async (input: { codename: string }) => (input.codename === 'MmoommShipRepairService' ? [repairServiceRow] : [])),
            lockAdvisory: jest.fn().mockResolvedValue(undefined),
            update: jest.fn().mockResolvedValue(undefined)
        }
        jest.spyOn(runtimeDomainStore, 'createMmoommDomainStore').mockReturnValue(domain as never)
        jest.spyOn(starterShip, 'ensureMmoommStarterShip').mockResolvedValue(shipRow as never)
        jest.spyOn(flightRoomBridge, 'describeFlightContextForRuntimeScope').mockResolvedValue({
            position: { x: 0, y: 0, z: 0 },
            stations: []
        } as never)
        jest.spyOn(inventoryLedger, 'lockRuntimeMmoommInventory').mockResolvedValue(undefined)
        jest.spyOn(inventoryLedger, 'readRuntimeMmoommInventory').mockResolvedValue({ ALLOY: 1 })
        const appendMovement = jest
            .spyOn(inventoryLedger, 'appendRuntimeMmoommInventoryMovement')
            .mockResolvedValue({ factId: '019b0000-0000-7000-8000-000000000213', idempotent: false })

        const policy = {
            createMmoommShipIntegrityState: jest.fn(),
            parseMmoommShipIntegrityState: jest.fn((value: unknown) => value),
            transitionMmoommShipIntegrity: jest.fn(() => ({
                ok: true,
                changed: true,
                replayed: false,
                state: nextState,
                hostCommands: [
                    {
                        type: 'compare_and_set_ship_integrity_and_repair_resources',
                        actorUserId: actorId,
                        stationId,
                        expectedRevision: 0,
                        expectedPayerBalances: { ALLOY: 1 },
                        nextPayerBalances: { ALLOY: 0 },
                        nextState
                    }
                ]
            }))
        }
        const context: MmoommRuntimeCommandContext = {
            applicationId,
            schemaName: 'app_runtime',
            actorId,
            workspaceId: null,
            workspacesEnabled: false,
            runtimeScopeId: applicationId
        }
        const command: ParsedMmoommRuntimeCommand = { commandName: 'mmoomm.ship-integrity.repair', operationId }

        const execution = await executeMmoommShipIntegrityCommand({
            executor: {} as DbExecutor,
            context,
            policy: policy as never,
            command,
            payload: { expectedRevision: 0, integrityPoints: 1 },
            nowMs: 1_800_000_000_000
        })

        expect(appendMovement).toHaveBeenCalledTimes(1)
        expect(appendMovement).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                itemCode: 'ALLOY',
                quantityDelta: -1,
                stationCode: 'SOL_OPERATIONS',
                sourceObjectId: integrityJournalId,
                sourceRowId: operationId,
                sourceLineId: `ship-integrity-repair:${operationId}:ALLOY`
            })
        )
        expect(domain.update).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'MmoommShipIntegrityState',
                rowId: stateId,
                expectedVersion: 1,
                values: expect.objectContaining({ Revision: 1 })
            })
        )
        expect(execution.response).toMatchObject({
            status: 'completed',
            result: {
                kind: 'repaired',
                snapshot: {
                    integrity: 100,
                    repair: {
                        available: false,
                        maximumRestorableIntegrity: 0,
                        materials: [expect.objectContaining({ availableQuantity: 0 })]
                    }
                }
            }
        })
    })
})
