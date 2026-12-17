import type { DbExecutor } from '@universo-react/utils'
import { RuntimeLedgerService, type RuntimeLedgerMetadata, type RuntimeLedgerProjectionResult } from '../../services/runtimeLedgersService'
import {
    appendRuntimeMmoommInventoryMovement,
    readRuntimeMmoommInventory,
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
        projections: [{ codename: 'stockBalance', dimensions: ['OwnerKey', 'NomenclatureCode'], resources: ['Quantity'] }]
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

    it('reads exact thousandth balances with owner scope even when the database float has a tail', async () => {
        queryProjection.mockResolvedValue({
            projection: { codename: 'stockBalance', dimensions: ['OwnerKey', 'NomenclatureCode'], resources: ['Quantity'] },
            rows: [
                { NomenclatureCode: 'ORE', Quantity: 1.001 },
                { NomenclatureCode: 'ALLOY', Quantity: 0.30000000000000004 },
                { NomenclatureCode: 'FUEL', Quantity: '0' }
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
                filters: {}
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
})
