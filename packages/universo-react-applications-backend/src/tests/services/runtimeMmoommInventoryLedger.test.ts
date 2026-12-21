import type { DbExecutor } from '@universo-react/utils'
import { RuntimeLedgerService, type RuntimeLedgerMetadata, type RuntimeLedgerProjectionResult } from '../../services/runtimeLedgersService'
import {
    appendRuntimeMmoommInventoryMovement,
    appendRuntimeMmoommWarehouseTransfer,
    readRuntimeMmoommInventory,
    readRuntimeMmoommWarehouseInventory,
    type RuntimeMmoommInventoryContext
} from '../../services/runtimeMmoommInventoryLedger'

const ids = {
    application: '019b0000-0000-7000-8000-000000000101',
    actor: '019b0000-0000-7000-8000-000000000102',
    workspace: '019b0000-0000-7000-8000-000000000103',
    ledger: '019b0000-0000-7000-8000-000000000104',
    fact: '019b0000-0000-7000-8000-000000000105',
    sourceObject: '019b0000-0000-7000-8000-000000000106',
    operation: '019b0000-0000-7000-8000-000000000107'
} as const

const context: RuntimeMmoommInventoryContext = {
    executor: {} as DbExecutor,
    applicationId: ids.application,
    schemaName: 'app_mmoomm_test',
    actorId: ids.actor,
    workspaceId: ids.workspace
}

const ledger = {
    id: ids.ledger,
    codename: 'InventoryLedger',
    config: {
        sourcePolicy: 'registrar',
        registrarKinds: ['object'],
        projections: [
            { codename: 'stockBalance', dimensions: ['OwnerKey', 'NomenclatureCode'], resources: ['Quantity'] },
            {
                codename: 'stockByStation',
                dimensions: ['OwnerKey', 'StationCode', 'NomenclatureCode'],
                resources: ['Quantity']
            }
        ]
    },
    fields: [
        'OwnerKey',
        'StationCode',
        'NomenclatureCode',
        'Quantity',
        'Cost',
        'OccurredAt',
        'SourceObjectId',
        'SourceRowId',
        'SourceLineId'
    ].map((codename) => ({ id: codename, codename, columnName: codename, dataType: 'STRING', role: null, aggregate: null, required: true }))
} as unknown as RuntimeLedgerMetadata
const ledgerWithoutStationProjection = {
    ...ledger,
    config: {
        ...ledger.config,
        projections: ledger.config.projections.filter((projection) => projection.codename !== 'stockByStation')
    }
} as RuntimeLedgerMetadata

describe('MMOOMM canonical InventoryLedger access', () => {
    const listLedgers = jest.spyOn(RuntimeLedgerService.prototype, 'listLedgers')
    const queryProjection = jest.spyOn(RuntimeLedgerService.prototype, 'queryProjection')
    const appendFacts = jest.spyOn(RuntimeLedgerService.prototype, 'appendFacts')

    beforeEach(() => {
        jest.clearAllMocks()
        listLedgers.mockResolvedValue([ledger])
    })

    afterAll(() => {
        jest.restoreAllMocks()
    })

    it("reads only the authenticated player's global inventory account", async () => {
        queryProjection.mockResolvedValue({
            projection: {
                codename: 'stockBalance',
                dimensions: ['OwnerKey', 'NomenclatureCode'],
                resources: ['Quantity']
            },
            rows: [
                { OwnerKey: ids.actor, NomenclatureCode: 'ORE', Quantity: 1.001 },
                { OwnerKey: ids.actor, NomenclatureCode: 'ALLOY', Quantity: 0.30000000000000004 },
                { OwnerKey: ids.actor, NomenclatureCode: 'FUEL', Quantity: '0' }
            ],
            limit: 1000,
            offset: 0
        } as RuntimeLedgerProjectionResult)

        await expect(readRuntimeMmoommInventory(context)).resolves.toEqual({ ORE: 1.001, ALLOY: 0.3 })
        expect(queryProjection).toHaveBeenCalledWith(
            expect.objectContaining({
                ledgerId: ids.ledger,
                projectionCodename: 'stockBalance',
                currentWorkspaceId: ids.workspace,
                readScope: { userId: ids.actor },
                filters: { OwnerKey: ids.actor }
            })
        )
    })

    it('keeps global inventory reads and writes available when the station projection is absent', async () => {
        listLedgers.mockResolvedValue([ledgerWithoutStationProjection])
        queryProjection.mockResolvedValue({
            projection: {
                codename: 'stockBalance',
                dimensions: ['OwnerKey', 'NomenclatureCode'],
                resources: ['Quantity']
            },
            rows: [{ OwnerKey: ids.actor, NomenclatureCode: 'ORE', Quantity: 2 }],
            limit: 1000,
            offset: 0
        } as RuntimeLedgerProjectionResult)
        appendFacts.mockResolvedValue([{ id: ids.fact, idempotent: false }])

        await expect(readRuntimeMmoommInventory(context)).resolves.toEqual({ ORE: 2 })
        await expect(
            appendRuntimeMmoommInventoryMovement(context, {
                itemCode: 'ORE',
                quantityDelta: -1,
                stationCode: 'SHIP-CARGO',
                sourceObjectId: ids.sourceObject,
                sourceRowId: ids.operation,
                sourceLineId: 'ship-cargo:remove:ORE',
                occurredAtMs: 1_800_000_000_050
            })
        ).resolves.toMatchObject({ factId: ids.fact, idempotent: false })
        await expect(readRuntimeMmoommWarehouseInventory(context, 'SOL')).rejects.toMatchObject({
            body: { code: 'MMOOMM_INVENTORY_UNAVAILABLE' }
        })
    })

    it('reads only the authenticated owner warehouse at a server-resolved location', async () => {
        queryProjection.mockResolvedValue({
            projection: {
                codename: 'stockByStation',
                dimensions: ['OwnerKey', 'StationCode', 'NomenclatureCode'],
                resources: ['Quantity']
            },
            rows: [{ OwnerKey: `warehouse:${ids.actor}`, StationCode: 'WH:SOL', NomenclatureCode: 'ALLOY', Quantity: '4.000' }],
            limit: 1000,
            offset: 0
        } as RuntimeLedgerProjectionResult)

        await expect(readRuntimeMmoommWarehouseInventory(context, 'SOL')).resolves.toEqual({ ALLOY: 4 })
        expect(queryProjection).toHaveBeenCalledWith(
            expect.objectContaining({
                projectionCodename: 'stockByStation',
                filters: { OwnerKey: `warehouse:${ids.actor}`, StationCode: 'WH:SOL' },
                readScope: { userId: ids.actor, allowCrossUserRead: true }
            })
        )
    })

    it('appends a server-authored owner movement with journal source and thousandth precision', async () => {
        appendFacts.mockResolvedValue([{ id: ids.fact, idempotent: false }])

        await expect(
            appendRuntimeMmoommInventoryMovement(context, {
                itemCode: 'ORE',
                quantityDelta: -0.001,
                stationCode: 'ORG:019b0000-0000-7000-8000-000000000108',
                sourceObjectId: ids.sourceObject,
                sourceRowId: ids.operation,
                sourceLineId: 'organization-storage:deposit:ORE',
                occurredAtMs: 1_800_000_000_000
            })
        ).resolves.toEqual({ factId: ids.fact, idempotent: false })

        expect(appendFacts).toHaveBeenCalledWith(
            expect.objectContaining({
                currentWorkspaceId: ids.workspace,
                currentUserId: ids.actor,
                writeOrigin: 'registrar',
                registrarKind: 'object',
                facts: [
                    {
                        data: expect.objectContaining({
                            OwnerKey: ids.actor,
                            NomenclatureCode: 'ORE',
                            Quantity: -0.001,
                            SourceObjectId: ids.sourceObject,
                            SourceRowId: ids.operation,
                            SourceLineId: 'organization-storage:deposit:ORE'
                        })
                    }
                ]
            })
        )
    })

    it('appends paired, idempotency-keyed warehouse debit and credit facts', async () => {
        appendFacts.mockResolvedValue([
            { id: ids.fact, idempotent: false },
            { id: '019b0000-0000-7000-8000-000000000109', idempotent: false }
        ])

        await expect(
            appendRuntimeMmoommWarehouseTransfer(context, {
                itemCode: 'ALLOY',
                quantity: 2,
                sourceLocationCode: 'SOL',
                destinationLocationCode: 'FRONTIER',
                sourceObjectId: ids.sourceObject,
                sourceRowId: ids.operation,
                occurredAtMs: 1_800_000_000_100
            })
        ).resolves.toEqual([
            { factId: ids.fact, idempotent: false },
            { factId: '019b0000-0000-7000-8000-000000000109', idempotent: false }
        ])

        expect(appendFacts).toHaveBeenCalledWith(
            expect.objectContaining({
                facts: [
                    {
                        data: expect.objectContaining({
                            OwnerKey: `warehouse:${ids.actor}`,
                            StationCode: 'WH:SOL',
                            NomenclatureCode: 'ALLOY',
                            Quantity: -2,
                            SourceRowId: ids.operation,
                            SourceLineId: 'warehouse-transfer:source:ALLOY'
                        })
                    },
                    {
                        data: expect.objectContaining({
                            OwnerKey: `warehouse:${ids.actor}`,
                            StationCode: 'WH:FRONTIER',
                            NomenclatureCode: 'ALLOY',
                            Quantity: 2,
                            SourceRowId: ids.operation,
                            SourceLineId: 'warehouse-transfer:destination:ALLOY'
                        })
                    }
                ]
            })
        )
    })
})
