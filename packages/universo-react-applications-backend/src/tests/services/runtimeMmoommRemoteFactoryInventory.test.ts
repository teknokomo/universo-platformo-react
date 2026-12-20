import type { DbExecutor } from '@universo-react/utils'
import { applyRemoteFactoryInventoryCommand } from '../../services/runtimeMmoommRemoteFactoryInventory'
import { createRuntimeMmoommShipOperationsStore } from '../../persistence/runtimeMmoommShipOperationsStore'
import { appendRuntimeMmoommWarehouseMovement } from '../../services/runtimeMmoommInventoryLedger'
import type { MmoommRuntimeCommandContext } from '../../services/runtimeMmoommCommandTypes'

jest.mock('../../persistence/runtimeMmoommShipOperationsStore', () => ({
    createRuntimeMmoommShipOperationsStore: jest.fn(() => ({ listItems: jest.fn().mockResolvedValue([]) })),
    MMOOMM_SHIP_OPERATIONS_OBJECTS: { journal: 'MmoommShipOperationJournal' }
}))

jest.mock('../../services/runtimeMmoommShipOperationsData', () => ({
    parseShipOperationsItems: jest.fn(() => [
        { itemCode: 'ALLOY', isStackable: true },
        { itemCode: 'ENGINE', isStackable: false }
    ]),
    parseShipOperationsModels: jest.fn(),
    parseShipOperationsState: jest.fn(),
    normalizeShipOperationsCargoQuantity: jest.fn(),
    readShipOperationsBoolean: jest.fn(),
    readShipOperationsString: jest.fn()
}))

jest.mock('../../services/runtimeMmoommInventoryLedger', () => ({
    appendRuntimeMmoommInventoryMovement: jest.fn(),
    appendRuntimeMmoommWarehouseMovement: jest.fn().mockResolvedValue({ factId: 'ledger-fact', idempotent: false }),
    readRuntimeMmoommInventory: jest.fn()
}))

const ids = {
    actor: '019b0000-0000-7000-8000-000000000101',
    application: '019b0000-0000-7000-8000-000000000102',
    factory: '019b0000-0000-7000-8000-000000000103',
    operation: '019b0000-0000-7000-8000-000000000104',
    stateObject: '019b0000-0000-7000-8000-000000000105',
    workspace: '019b0000-0000-7000-8000-000000000106',
    world: '019b0000-0000-7000-8000-000000000107'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_mmoomm_test',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: 'mmoomm:member:workspace'
}

describe('MMOOMM remote-factory warehouse output', () => {
    beforeEach(() => jest.clearAllMocks())

    it('posts collected output to the server-resolved world warehouse without changing ship cargo', async () => {
        const domain = {
            resolveObject: jest.fn().mockResolvedValue({ id: ids.stateObject })
        } as unknown as Parameters<typeof applyRemoteFactoryInventoryCommand>[0]['domain']
        const command = {
            type: 'credit_owner_factory_output',
            operationId: ids.operation,
            factoryId: ids.factory,
            ownerUserId: ids.actor,
            resourceId: 'ALLOY',
            units: 3
        }

        await expect(
            applyRemoteFactoryInventoryCommand({
                domain,
                executor: {} as DbExecutor,
                context,
                policy: {} as Parameters<typeof applyRemoteFactoryInventoryCommand>[0]['policy'],
                command,
                operationId: ids.operation,
                factoryId: ids.factory,
                siteWorldId: ids.world,
                siteCode: 'MARS_ORBIT',
                warehouseLocationCode: 'SOL',
                nowMs: 1_800_000_000_000
            })
        ).resolves.toBeUndefined()

        expect(createRuntimeMmoommShipOperationsStore).toHaveBeenCalledWith(domain)
        expect(appendRuntimeMmoommWarehouseMovement).toHaveBeenCalledWith(
            expect.objectContaining({ executor: expect.any(Object), actorId: ids.actor }),
            {
                itemCode: 'ALLOY',
                quantityDelta: 3,
                locationCode: 'SOL',
                sourceObjectId: ids.stateObject,
                sourceRowId: ids.operation,
                sourceLineId: `remote-factory:${ids.factory}:ALLOY`,
                occurredAtMs: 1_800_000_000_000
            }
        )
    })

    it('rejects non-stackable factory output before adding warehouse stock', async () => {
        const domain = {
            resolveObject: jest.fn().mockResolvedValue({ id: ids.stateObject })
        } as unknown as Parameters<typeof applyRemoteFactoryInventoryCommand>[0]['domain']

        await expect(
            applyRemoteFactoryInventoryCommand({
                domain,
                executor: {} as DbExecutor,
                context,
                policy: {} as Parameters<typeof applyRemoteFactoryInventoryCommand>[0]['policy'],
                command: {
                    type: 'credit_owner_factory_output',
                    operationId: ids.operation,
                    factoryId: ids.factory,
                    ownerUserId: ids.actor,
                    resourceId: 'ENGINE',
                    units: 1
                },
                operationId: ids.operation,
                factoryId: ids.factory,
                siteWorldId: ids.world,
                siteCode: 'MARS_ORBIT',
                warehouseLocationCode: 'SOL',
                nowMs: 1_800_000_000_000
            })
        ).rejects.toMatchObject({ body: { code: 'RUNTIME_REMOTE_FACTORY_INVENTORY_UNAVAILABLE' } })

        expect(appendRuntimeMmoommWarehouseMovement).not.toHaveBeenCalled()
    })
})
