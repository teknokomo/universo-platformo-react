import type { Request, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'
import { createRuntimeMmoommActivityController } from '../../controllers/runtimeMmoommActivityController'
import { authorizeAndBuildRoomOptions } from '../../realtime/realtimeRoomOptions'
import { createRuntimeMmoommActivityStore } from '../../persistence/runtimeMmoommActivityStore'
import { resolveRuntimeMmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import { resolveRuntimeSchema } from '../../shared/runtimeHelpers'

jest.mock('../../shared/runtimeHelpers', () => ({
    createQueryHelper: jest.fn(() => jest.fn()),
    resolveRuntimeSchema: jest.fn()
}))

jest.mock('../../realtime/realtimeRoomOptions', () => ({
    authorizeAndBuildRoomOptions: jest.fn()
}))

jest.mock('../../services/runtimeMmoommCommandPolicySelection', () => ({
    resolveRuntimeMmoommCommandPolicy: jest.fn()
}))

jest.mock('../../persistence/runtimeMmoommActivityStore', () => ({
    ...jest.requireActual('../../persistence/runtimeMmoommActivityStore'),
    createRuntimeMmoommActivityStore: jest.fn()
}))

const APPLICATION_ID = '019b0000-0000-7000-8000-000000000001'
const ACTOR_ID = '019b0000-0000-7000-8000-000000000002'
const WORKSPACE_ID = '019b0000-0000-7000-8000-000000000003'
const WIDGET_ID = '019b0000-0000-7000-8000-000000000004'
const OPERATION_ID = '019b0000-0000-7000-8000-000000000005'

const mockResolveRuntimeSchema = resolveRuntimeSchema as jest.Mock
const mockAuthorizeAndBuildRoomOptions = authorizeAndBuildRoomOptions as jest.Mock
const mockResolvePolicy = resolveRuntimeMmoommCommandPolicy as jest.Mock
const mockCreateStore = createRuntimeMmoommActivityStore as jest.Mock

const createResponse = (): Response & { status: jest.Mock; json: jest.Mock } => {
    const response = { status: jest.fn(), json: jest.fn() } as unknown as Response & { status: jest.Mock; json: jest.Mock }
    response.status.mockReturnValue(response)
    return response
}

const createRequest = (query: Record<string, unknown> = { widgetId: WIDGET_ID, filter: 'missions' }): Request =>
    ({
        params: { applicationId: APPLICATION_ID },
        query,
        app: { locals: { productRuntimeAdapterRegistry: { resolveVersion: jest.fn() } } }
    } as unknown as Request)

describe('runtime MMOOMM activity controller', () => {
    const executor = { query: jest.fn() } as unknown as DbExecutor
    const scopeId = `${APPLICATION_ID}:member:global:${'a'.repeat(32)}:product:${'b'.repeat(16)}`

    beforeEach(() => {
        jest.clearAllMocks()
        mockResolveRuntimeSchema.mockResolvedValue({
            manager: { query: jest.fn(), isReleased: () => false },
            schemaName: 'app_019b0000000070008000000000000001',
            userId: ACTOR_ID,
            currentWorkspaceId: WORKSPACE_ID,
            workspacesEnabled: true
        })
        mockResolvePolicy.mockResolvedValue({ policy: {} })
        mockAuthorizeAndBuildRoomOptions.mockResolvedValue({
            accessMode: 'member',
            applicationId: APPLICATION_ID,
            workspaceId: WORKSPACE_ID,
            scopeId
        })
        mockCreateStore.mockReturnValue({
            listPage: jest.fn().mockResolvedValue({
                items: [
                    {
                        commandName: 'mmoomm.mission.accept',
                        completedAt: '2026-12-05T14:00:00.123456Z',
                        operationId: OPERATION_ID,
                        occurredAtMs: 1_796_487_600_123
                    }
                ],
                nextCursor: null
            })
        })
    })

    it('derives actor from authenticated host context, accepts the selected workspace and returns only safe localized event data', async () => {
        const request = createRequest({ widgetId: WIDGET_ID, workspaceId: WORKSPACE_ID, filter: 'missions' })
        const response = createResponse()
        const requestExecutorFactory = jest.fn(() => executor)

        await createRuntimeMmoommActivityController(() => executor, requestExecutorFactory).list(request, response)

        expect(mockResolveRuntimeSchema).toHaveBeenCalledWith(
            expect.any(Function),
            expect.any(Function),
            request,
            response,
            APPLICATION_ID,
            WORKSPACE_ID
        )
        expect(requestExecutorFactory).toHaveBeenCalledWith(request)
        expect(mockCreateStore.mock.results[0]?.value.listPage).toHaveBeenCalledWith({
            scope: { applicationId: APPLICATION_ID, actorId: ACTOR_ID, workspaceId: WORKSPACE_ID },
            filter: 'missions',
            cursor: null
        })
        expect(response.status).toHaveBeenCalledWith(200)
        const payload = response.json.mock.calls[0]?.[0]
        expect(payload).toEqual({
            items: [{ type: 'missionAccepted', occurredAtMs: 1_796_487_600_123, navigationHint: 'missions' }],
            nextCursor: null
        })
        expect(JSON.stringify(payload)).not.toContain(ACTOR_ID)
        expect(JSON.stringify(payload)).not.toContain(WORKSPACE_ID)
        expect(JSON.stringify(payload)).not.toContain(OPERATION_ID)
    })

    it('rejects client-supplied actor scope before querying the store', async () => {
        const response = createResponse()
        await createRuntimeMmoommActivityController(
            () => executor,
            () => executor
        ).list(createRequest({ widgetId: WIDGET_ID, filter: 'missions', actorId: ACTOR_ID }), response)

        expect(response.status).toHaveBeenCalledWith(400)
        expect(mockCreateStore).not.toHaveBeenCalled()
    })

    it('denies app/workspace scope mismatches and fails closed when a request-scoped executor is missing', async () => {
        const mismatchResponse = createResponse()
        mockAuthorizeAndBuildRoomOptions.mockResolvedValueOnce({
            accessMode: 'member',
            applicationId: APPLICATION_ID,
            workspaceId: null,
            scopeId
        })
        await createRuntimeMmoommActivityController(
            () => executor,
            () => executor
        ).list(createRequest(), mismatchResponse)
        expect(mismatchResponse.status).toHaveBeenCalledWith(403)
        expect(mockCreateStore).not.toHaveBeenCalled()

        const unavailableResponse = createResponse()
        await createRuntimeMmoommActivityController(() => executor).list(createRequest(), unavailableResponse)
        expect(unavailableResponse.status).toHaveBeenCalledWith(503)
        expect(mockCreateStore).not.toHaveBeenCalled()
    })
})
