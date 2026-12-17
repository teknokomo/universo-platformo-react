import type { DbExecutor } from '@universo-react/utils'
import { matchMaker } from '@universo-react/colyseus-server'
import { createMmoommDomainStore, type MmoommDomainField, type MmoommDomainObject } from '../../persistence/runtimeMmoommDomainStore'
import { createRuntimeMmoommExplorationStore } from '../../persistence/runtimeMmoommExplorationStore'
import { queryFixedTickRoomsForApplication } from '../../services/runtimeFlightRoomBridge'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import { MMOOMM_RUNTIME_COMMAND_NAMES, parseMmoommRuntimeCommandPayload } from '../../services/runtimeMmoommCommandService'
import { executeMmoommExplorationCommand, explorationPayloadSchemas } from '../../services/runtimeMmoommExplorationCommandService'
import type { MmoommRuntimeCommandContext } from '../../services/runtimeMmoommCommandTypes'

jest.mock('@universo-react/colyseus-server', () => {
    const actual = jest.requireActual('@universo-react/colyseus-server')
    return { ...actual, matchMaker: { ...actual.matchMaker, remoteRoomCall: jest.fn() } }
})
jest.mock('../../persistence/runtimeMmoommDomainStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeMmoommDomainStore')
    return { ...actual, createMmoommDomainStore: jest.fn() }
})
jest.mock('../../persistence/runtimeMmoommExplorationStore', () => ({ createRuntimeMmoommExplorationStore: jest.fn() }))
jest.mock('../../services/runtimeFlightRoomBridge', () => ({ queryFixedTickRoomsForApplication: jest.fn() }))

const ids = {
    application: '019b0000-0000-7000-8000-000000000001',
    actor: '019b0000-0000-7000-8000-000000000002',
    workspace: '019b0000-0000-7000-8000-000000000003',
    operation: '019b0000-0000-7000-8000-000000000004',
    world: '019b0000-0000-7000-8000-000000000005',
    ship: '019b0000-0000-7000-8000-000000000006'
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
const mockedCreateExplorationStore = createRuntimeMmoommExplorationStore as jest.MockedFunction<typeof createRuntimeMmoommExplorationStore>
const mockedQueryRooms = queryFixedTickRoomsForApplication as jest.MockedFunction<typeof queryFixedTickRoomsForApplication>
const mockedRemoteRoomCall = matchMaker.remoteRoomCall as unknown as jest.Mock

const object = (codename: string, fieldTypes: Record<string, string>): MmoommDomainObject => {
    const fields = new Map<string, MmoommDomainField>()
    for (const [field, dataType] of Object.entries(fieldTypes)) fields.set(field, { codename: field, columnName: field, dataType })
    return { id: ids.world, codename, tableName: `obj_${codename.toLowerCase()}`, fields }
}

const makeShip = (overrides: Record<string, unknown> = {}) => ({
    id: ids.ship,
    version: 1,
    fields: {
        OwnerUserId: ids.actor,
        WorldId: ids.world,
        ActiveTransferId: null,
        ControllerId: 'browser-controller',
        ControllerFencingToken: 3,
        ControllerExpiresAtMs: 10_000,
        ...overrides
    }
})

const domainStore = {
    resolveObject: jest.fn(async (codename: string) =>
        codename === 'FlightShip'
            ? object(codename, {
                  OwnerUserId: 'STRING',
                  WorldId: 'REF',
                  ActiveTransferId: 'STRING',
                  ControllerId: 'STRING',
                  ControllerFencingToken: 'NUMBER',
                  ControllerExpiresAtMs: 'NUMBER'
              })
            : object(codename, { Code: 'STRING' })
    ),
    findByField: jest.fn(),
    findById: jest.fn()
} as unknown as ReturnType<typeof createMmoommDomainStore>

const explorationStoreMocks = {
    consumeScanAttempt: jest.fn(),
    recordDiscovery: jest.fn(),
    listDiscoveries: jest.fn()
}
const explorationStore = explorationStoreMocks as unknown as ReturnType<typeof createRuntimeMmoommExplorationStore>

const policyScan = jest.fn()
const policy = { scanMmoommExploration: policyScan } as unknown as MmoommCommandPolicy

const runScan = (operationId = ids.operation, payload: Record<string, unknown> = {}) =>
    executeMmoommExplorationCommand({
        executor,
        context,
        policy,
        commandName: 'mmoomm.exploration.scan',
        operationId,
        payload,
        nowMs: 5_000
    })

describe('MMOOMM exploration runtime commands', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockedCreateDomainStore.mockReturnValue(domainStore)
        mockedCreateExplorationStore.mockReturnValue(explorationStore)
        mockedQueryRooms.mockResolvedValue([{ roomId: 'room-1', scopeId: context.runtimeScopeId }])
        mockedRemoteRoomCall.mockResolvedValue({ shipId: ids.ship, position: { x: -249, y: 7, z: 274 }, stations: [] })
        ;(domainStore.findByField as jest.Mock).mockResolvedValue(makeShip())
        ;(domainStore.findById as jest.Mock).mockResolvedValue({ id: ids.world, version: 1, fields: { Code: 'SOL' } })
        explorationStoreMocks.consumeScanAttempt.mockResolvedValue({ allowed: true })
        explorationStoreMocks.recordDiscovery.mockResolvedValue(true)
        explorationStoreMocks.listDiscoveries.mockResolvedValue([])
        policyScan.mockReturnValue({
            status: 'discovery',
            discovery: {
                code: 'sol-uncharted-relay',
                worldCode: 'SOL',
                name: { en: 'Uncharted relay', ru: 'Неизвестный ретранслятор' },
                rewardExperience: 100
            }
        })
    })

    it('registers strict client payloads with no site, ship, or position input', () => {
        expect(MMOOMM_RUNTIME_COMMAND_NAMES).toContain('mmoomm.exploration.scan')
        expect(MMOOMM_RUNTIME_COMMAND_NAMES).toContain('mmoomm.exploration.journal')
        expect(parseMmoommRuntimeCommandPayload('mmoomm.exploration.scan', {})).toEqual({})
        expect(parseMmoommRuntimeCommandPayload('mmoomm.exploration.journal', { limit: 25 })).toEqual({ limit: 25 })
        expect(() =>
            parseMmoommRuntimeCommandPayload('mmoomm.exploration.scan', {
                siteCode: 'sol-uncharted-relay',
                position: { x: -249, y: 7, z: 274 }
            })
        ).toThrow()
    })

    it('requires an owner with a live controller lease without revealing a site', async () => {
        ;(domainStore.findByField as jest.Mock).mockResolvedValue(makeShip({ ControllerExpiresAtMs: 4_999 }))

        const result = await runScan()

        expect(result.response).toMatchObject({ result: { status: 'control_required' } })
        expect(JSON.stringify(result.response)).not.toMatch(/siteCode|worldCode|position|rewardExperience/u)
        expect(mockedRemoteRoomCall).not.toHaveBeenCalled()
        expect(policyScan).not.toHaveBeenCalled()
        expect(explorationStoreMocks.consumeScanAttempt).not.toHaveBeenCalled()
    })

    it('uses only the exact live-room position and persists the first reward once', async () => {
        const result = await runScan()

        expect(mockedRemoteRoomCall).toHaveBeenCalledWith('room-1', 'resolveParticipantContext', [ids.actor], 2_000)
        expect(policyScan).toHaveBeenCalledWith({
            worldCode: 'SOL',
            position: { x: -249, y: 7, z: 274 },
            hasPilotAccess: true
        })
        expect(explorationStoreMocks.consumeScanAttempt).toHaveBeenCalledWith(
            { applicationId: ids.application, actorId: ids.actor, workspaceId: ids.workspace },
            5_000,
            3_000
        )
        expect(explorationStoreMocks.recordDiscovery).toHaveBeenCalledWith(
            expect.objectContaining({
                operationId: ids.operation,
                siteCode: 'sol-uncharted-relay',
                rewardExperience: 100,
                actorId: ids.actor,
                workspaceId: ids.workspace
            })
        )
        expect(result.response).toMatchObject({
            result: { status: 'discovered', name: { en: 'Uncharted relay' }, rewardExperience: 100 }
        })
        expect(JSON.stringify(result.response)).not.toMatch(/siteCode|worldCode|position/u)
    })

    it('returns an already-discovered status without awarding a second time', async () => {
        explorationStoreMocks.recordDiscovery.mockResolvedValue(false)

        const result = await runScan('019b0000-0000-7000-8000-000000000007')

        expect(result.response).toMatchObject({ result: { status: 'already_discovered' } })
        expect(JSON.stringify(result.response)).not.toMatch(/siteCode|worldCode|position|rewardExperience/u)
    })

    it('returns no signal without journaling hidden site data', async () => {
        policyScan.mockReturnValue({ status: 'no_signal' })

        const result = await runScan()

        expect(result.response).toMatchObject({ result: { status: 'no_signal' } })
        expect(explorationStoreMocks.recordDiscovery).not.toHaveBeenCalled()
        expect(JSON.stringify(result.response)).not.toMatch(/siteCode|worldCode|position|rewardExperience/u)
    })

    it('applies the persistent cooldown before invoking hidden-site policy', async () => {
        explorationStoreMocks.consumeScanAttempt.mockResolvedValue({ allowed: false, retryAfterMs: 1_200 })

        const result = await runScan()

        expect(result.response).toMatchObject({ result: { status: 'cooldown', retryAfterMs: 1_200 } })
        expect(policyScan).not.toHaveBeenCalled()
        expect(explorationStoreMocks.recordDiscovery).not.toHaveBeenCalled()
    })

    it('does not use a room from a different runtime scope', async () => {
        mockedQueryRooms.mockResolvedValue([{ roomId: 'wrong-room', scopeId: `${ids.application}:other-scope` }])

        const result = await runScan()

        expect(result.response).toMatchObject({ result: { status: 'control_required' } })
        expect(mockedRemoteRoomCall).not.toHaveBeenCalled()
        expect(policyScan).not.toHaveBeenCalled()
    })

    it('returns only the requesting actor scope from the journal and rejects client coordinates', async () => {
        const payload = { limit: 25 }
        const journal = [{ name: { en: 'Uncharted relay', ru: 'Неизвестный ретранслятор' }, rewardExperience: 100, occurredAtMs: 5_000 }]
        explorationStoreMocks.listDiscoveries.mockResolvedValue(journal)

        const result = await executeMmoommExplorationCommand({
            executor,
            context,
            policy,
            commandName: 'mmoomm.exploration.journal',
            operationId: ids.operation,
            payload,
            nowMs: 5_000
        })

        expect(explorationStoreMocks.listDiscoveries).toHaveBeenCalledWith(
            { applicationId: ids.application, actorId: ids.actor, workspaceId: ids.workspace },
            25
        )
        expect(result.response).toMatchObject({ result: { journal } })
        expect(explorationPayloadSchemas['mmoomm.exploration.scan'].safeParse({ position: { x: -249, y: 7, z: 274 } }).success).toBe(false)
    })
})
