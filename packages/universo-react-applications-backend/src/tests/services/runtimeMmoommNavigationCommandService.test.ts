import type { DbExecutor } from '@universo-react/utils'
import {
    createMmoommDomainStore,
    type MmoommDomainField,
    type MmoommDomainObject,
    type MmoommDomainRow
} from '../../persistence/runtimeMmoommDomainStore'
import { describeFlightContextForRuntimeScope } from '../../services/runtimeFlightRoomBridge'
import { executeMmoommNavigationCommand } from '../../services/runtimeMmoommNavigationCommandService'
import type { MmoommRuntimeCommandContext } from '../../services/runtimeMmoommCommandTypes'

jest.mock('../../persistence/runtimeMmoommDomainStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeMmoommDomainStore')
    return { ...actual, createMmoommDomainStore: jest.fn() }
})
jest.mock('../../services/runtimeFlightRoomBridge', () => ({ describeFlightContextForRuntimeScope: jest.fn() }))

const ids = {
    application: '019b0000-0000-7000-8000-000000000301',
    actor: '019b0000-0000-7000-8000-000000000302',
    workspace: '019b0000-0000-7000-8000-000000000303',
    operation: '019b0000-0000-7000-8000-000000000304',
    ship: '019b0000-0000-7000-8000-000000000305',
    worldSol: '019b0000-0000-7000-8000-000000000306',
    worldFrontier: '019b0000-0000-7000-8000-000000000307',
    gateSol: '019b0000-0000-7000-8000-000000000308',
    gateFrontier: '019b0000-0000-7000-8000-000000000309',
    transfer: '019b0000-0000-7000-8000-000000000310'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_runtime',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: `${ids.application}:member:${ids.workspace}:main-widget`
}

const executor = { query: jest.fn() } as unknown as DbExecutor
const mockedCreateDomainStore = createMmoommDomainStore as jest.MockedFunction<typeof createMmoommDomainStore>
const mockedDescribeFlight = describeFlightContextForRuntimeScope as jest.MockedFunction<typeof describeFlightContextForRuntimeScope>

const object = (codename: string, fieldTypes: Record<string, string>): MmoommDomainObject => {
    const fields = new Map<string, MmoommDomainField>()
    for (const [field, dataType] of Object.entries(fieldTypes)) fields.set(field, { codename: field, columnName: field, dataType })
    return { id: ids.worldSol, codename, tableName: `obj_${codename.toLowerCase()}`, fields }
}

const makeRow = (id: string, fields: Record<string, unknown>): MmoommDomainRow => ({ id, version: 1, fields })

const fieldTypesByObject: Record<string, Record<string, string>> = {
    GameWorld: { Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING', IsDefault: 'BOOLEAN' },
    FlightGate: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        RouteCode: 'STRING',
        WorldId: 'REF',
        DestinationWorldId: 'REF',
        PositionX: 'NUMBER',
        PositionY: 'NUMBER',
        PositionZ: 'NUMBER',
        InteractionRange: 'NUMBER'
    },
    FlightShip: {
        OwnerUserId: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        WorldId: 'REF',
        ActiveTransferId: 'STRING',
        ControllerId: 'STRING',
        ControllerFencingToken: 'NUMBER',
        ControllerExpiresAtMs: 'NUMBER'
    },
    FlightGateTransfer: {
        ShipId: 'REF',
        OwnerUserId: 'STRING',
        SourceWorldId: 'REF',
        SourceGateId: 'REF',
        DestinationWorldId: 'REF',
        DestinationGateId: 'REF',
        Status: 'STRING'
    }
}

const worldRows = [
    makeRow(ids.worldSol, { Code: 'SOL', NameEn: 'Sol', NameRu: 'Солнце', IsDefault: true }),
    makeRow(ids.worldFrontier, { Code: 'FRONTIER', NameEn: 'Frontier', NameRu: 'Пограничье', IsDefault: false })
]
const gateRows = [
    makeRow(ids.gateSol, {
        Code: 'GATE-SOL-FRONTIER',
        NameEn: 'Frontier Gate',
        NameRu: 'Врата Пограничья',
        RouteCode: 'SOL-FRONTIER',
        WorldId: ids.worldSol,
        DestinationWorldId: ids.worldFrontier,
        PositionX: 25,
        PositionY: 0,
        PositionZ: 0,
        InteractionRange: 30
    }),
    makeRow(ids.gateFrontier, {
        Code: 'GATE-FRONTIER-SOL',
        NameEn: 'Sol Gate',
        NameRu: 'Врата к Солнцу',
        RouteCode: 'SOL-FRONTIER',
        WorldId: ids.worldFrontier,
        DestinationWorldId: ids.worldSol,
        PositionX: -25,
        PositionY: 0,
        PositionZ: 0,
        InteractionRange: 30
    })
]

const domainStore = {
    resolveObject: jest.fn(async (codename: string) => object(codename, fieldTypesByObject[codename] ?? {})),
    findByField: jest.fn(),
    findById: jest.fn(),
    list: jest.fn()
} as unknown as ReturnType<typeof createMmoommDomainStore>

describe('MMOOMM navigation snapshot runtime command', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockedCreateDomainStore.mockReturnValue(domainStore)
        mockedDescribeFlight.mockResolvedValue({ position: { x: 10, y: 0, z: 0 }, stations: [] })
        ;(domainStore.findByField as jest.Mock).mockResolvedValue(
            makeRow(ids.ship, {
                OwnerUserId: ids.actor,
                NameEn: 'Scout',
                NameRu: 'Разведчик',
                WorldId: ids.worldSol,
                ActiveTransferId: null,
                ControllerId: 'browser-controller',
                ControllerFencingToken: 3,
                ControllerExpiresAtMs: 10_000
            })
        )
        ;(domainStore.findById as jest.Mock).mockReset()
        ;(domainStore.list as jest.Mock).mockImplementation(async ({ codename }: { codename: string }) =>
            codename === 'GameWorld' ? worldRows : gateRows
        )
    })

    it('returns reciprocal localized destinations with a server-derived distance and lease state', async () => {
        const result = await executeMmoommNavigationCommand({ executor, context, operationId: ids.operation, nowMs: 5_000 })

        expect(result.response).toMatchObject({
            operationId: ids.operation,
            result: {
                status: 'ready',
                currentWorld: { code: 'SOL', isCurrent: true },
                hasPilotControl: true,
                gates: [
                    {
                        id: ids.gateSol,
                        destinationWorldName: { en: 'Frontier', ru: 'Пограничье' },
                        distance: 15,
                        interactionRange: 30,
                        inRange: true
                    }
                ]
            }
        })
        expect(domainStore.findByField).toHaveBeenCalledWith('FlightShip', 'OwnerUserId', ids.actor, false)
        expect(domainStore.list).toHaveBeenCalledWith({ codename: 'GameWorld', limit: 65, orderBy: 'Code' })
        expect(domainStore.list).toHaveBeenCalledWith({ codename: 'FlightGate', limit: 257, orderBy: 'Code' })
        expect(mockedDescribeFlight).toHaveBeenCalledWith(ids.application, ids.actor, ids.workspace, context.runtimeScopeId)
    })

    it('does not return another ship or gate list when the actor has no ship', async () => {
        ;(domainStore.findByField as jest.Mock).mockResolvedValue(null)

        const result = await executeMmoommNavigationCommand({ executor, context, operationId: ids.operation, nowMs: 5_000 })

        expect(result.response).toMatchObject({ result: { status: 'ship_required', gates: [] } })
        expect(mockedDescribeFlight).not.toHaveBeenCalled()
    })
})
