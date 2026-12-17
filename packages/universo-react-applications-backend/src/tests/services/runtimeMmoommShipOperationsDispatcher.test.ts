import type { DbExecutor } from '@universo-react/utils'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import {
    executeMmoommRuntimeCommand,
    type MmoommRuntimeCommandContext,
    type ParsedMmoommRuntimeCommand
} from '../../services/runtimeMmoommCommandService'
import { executeMmoommShipOperationsCommand } from '../../services/runtimeMmoommShipOperationsCommandService'

jest.mock('../../services/runtimeMmoommShipOperationsCommandService', () => ({
    executeMmoommShipOperationsCommand: jest.fn()
}))

const mockedExecuteShipOperations = executeMmoommShipOperationsCommand as jest.MockedFunction<typeof executeMmoommShipOperationsCommand>

const ids = {
    application: '019b0000-0000-7000-8000-000000000001',
    actor: '019b0000-0000-7000-8000-000000000002',
    workspace: '019b0000-0000-7000-8000-000000000003',
    runtimeScope: '019b0000-0000-7000-8000-000000000004',
    operation: '019b0000-0000-7000-8000-000000000005',
    station: '019b0000-0000-7000-8000-000000000006',
    preset: '019b0000-0000-7000-8000-000000000007'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_runtime',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: ids.runtimeScope
}

const executor = { query: jest.fn() } as unknown as DbExecutor
const policy = {
    createMmoommGateTransferState: jest.fn(),
    transitionMmoommGateTransfer: jest.fn(),
    createMmoommControllerLeaseState: jest.fn(),
    transitionMmoommControllerLease: jest.fn(),
    authorizeMmoommControllerWrite: jest.fn(),
    calculateMmoommShipOperationsCargo: jest.fn(),
    transferMmoommShipInventory: jest.fn(),
    validateMmoommShipFitting: jest.fn(),
    saveMmoommShipFittingPreset: jest.fn(),
    applyMmoommShipFittingPreset: jest.fn()
} as unknown as MmoommCommandPolicy

const commands = [
    ['mmoomm.ship.operations.snapshot', {}],
    ['mmoomm.ship.inventory.transfer', { stationId: ids.station, direction: 'to_ship', itemCode: 'ore', quantity: 1 }],
    ['mmoomm.ship.fitting.preview', { assignments: [{ slotCode: 'high-1', itemCode: null }] }],
    ['mmoomm.ship.fitting.apply', { assignments: [{ slotCode: 'high-1', itemCode: 'laser' }] }],
    ['mmoomm.ship.fitting.preset.save', { name: 'Scout fit', assignments: [{ slotCode: 'high-1', itemCode: 'laser' }] }],
    ['mmoomm.ship.fitting.preset.apply', { presetId: ids.preset }]
] as const

describe('MMOOMM ship operations runtime dispatch', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockedExecuteShipOperations.mockResolvedValue({ response: { status: 'completed' } })
    })

    it.each(commands)('dispatches %s with the request transaction and authenticated context', async (commandName, payload) => {
        const command: ParsedMmoommRuntimeCommand = {
            contractVersion: 1,
            operationId: ids.operation,
            scope: 'runtime',
            commandName,
            payload
        }

        const result = await executeMmoommRuntimeCommand({ executor, context, policy, command, payload, nowMs: 5000 })

        expect(result).toEqual({ response: { status: 'completed' } })
        expect(mockedExecuteShipOperations).toHaveBeenCalledWith({
            executor,
            context,
            policy: expect.any(Object),
            commandName,
            operationId: ids.operation,
            payload,
            nowMs: 5000
        })
        expect(mockedExecuteShipOperations.mock.calls[0]?.[0].policy).toBe(policy)
    })
})
