import type { Request, Response } from 'express'
import { createRuntimeMmoommCommandController, parseMmoommRuntimeCommandRequest } from '../../controllers/runtimeMmoommCommandController'
import { authorizeAndBuildRoomOptions } from '../../realtime/realtimeRoomOptions'
import { resolveRuntimeSchema } from '../../shared/runtimeHelpers'
import { executeRuntimeCommandForRequest, RuntimeCommandTransactionError } from '../../services/runtimeCommandTransaction'
import { RuntimeCommandOutboxStoreError } from '../../realtime/runtimeCommandOutboxStore'
import { executeMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandService'
import { resolveRuntimeMmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'

jest.mock('../../shared/runtimeHelpers', () => {
    const actual = jest.requireActual('../../shared/runtimeHelpers') as Record<string, unknown>
    return { ...actual, createQueryHelper: jest.fn(() => jest.fn()), resolveRuntimeSchema: jest.fn() }
})

jest.mock('../../realtime/realtimeRoomOptions', () => ({
    ...jest.requireActual('../../realtime/realtimeRoomOptions'),
    authorizeAndBuildRoomOptions: jest.fn()
}))

jest.mock('../../services/runtimeCommandTransaction', () => ({
    ...jest.requireActual('../../services/runtimeCommandTransaction'),
    executeRuntimeCommandForRequest: jest.fn()
}))

jest.mock('../../services/runtimeMmoommCommandService', () => ({
    ...jest.requireActual('../../services/runtimeMmoommCommandService'),
    executeMmoommRuntimeCommand: jest.fn()
}))

jest.mock('../../services/runtimeMmoommCommandPolicySelection', () => ({
    ...jest.requireActual('../../services/runtimeMmoommCommandPolicySelection'),
    resolveRuntimeMmoommCommandPolicy: jest.fn()
}))

const APPLICATION_ID = '019b0000-0000-7000-8000-000000000001'
const ACTOR_ID = '019b0000-0000-7000-8000-000000000002'
const WIDGET_ID = '019b0000-0000-7000-8000-000000000003'
const OPERATION_ID = '019b0000-0000-7000-8000-000000000004'
const RUNTIME_SCOPE_ID = `${APPLICATION_ID}:member:global:${'a'.repeat(32)}:product:${'b'.repeat(16)}`

const envelope = {
    contractVersion: 1,
    operationId: OPERATION_ID,
    scope: 'runtime',
    commandName: 'mmoomm.control.acquire',
    payload: { controllerId: 'browser-1' }
}

const mockResolveRuntimeSchema = resolveRuntimeSchema as jest.Mock
const mockAuthorizeAndBuildRoomOptions = authorizeAndBuildRoomOptions as jest.Mock
const mockExecuteRuntimeCommandForRequest = executeRuntimeCommandForRequest as jest.Mock
const mockExecuteMmoommRuntimeCommand = executeMmoommRuntimeCommand as jest.Mock
const mockResolvePolicy = resolveRuntimeMmoommCommandPolicy as jest.Mock

const createResponse = (): Response & { status: jest.Mock; json: jest.Mock } => {
    const response = { status: jest.fn(), json: jest.fn() } as unknown as Response & { status: jest.Mock; json: jest.Mock }
    response.status.mockReturnValue(response)
    return response
}

const createRequest = (overrides: Partial<Request> = {}): Request => {
    const headers: Record<string, string> = { 'Idempotency-Key': OPERATION_ID }
    return {
        params: { applicationId: APPLICATION_ID },
        query: { widgetId: WIDGET_ID },
        body: envelope,
        header: jest.fn((name: string) => headers[name] ?? headers[name.toLowerCase()]),
        app: { locals: { productRuntimeAdapterRegistry: { resolveVersion: jest.fn() } } },
        ...overrides
    } as unknown as Request
}

describe('runtime MMOOMM command controller', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockResolveRuntimeSchema.mockResolvedValue({
            manager: { query: jest.fn(), isReleased: () => false },
            schemaName: 'app_019b0000000070008000000000000001',
            userId: ACTOR_ID,
            currentWorkspaceId: null,
            workspacesEnabled: false
        })
        mockResolvePolicy.mockResolvedValue({ policy: { transitionMmoommControllerLease: jest.fn() } })
        mockAuthorizeAndBuildRoomOptions.mockResolvedValue({
            accessMode: 'member',
            applicationId: APPLICATION_ID,
            workspaceId: null,
            scopeId: RUNTIME_SCOPE_ID
        })
        mockExecuteMmoommRuntimeCommand.mockResolvedValue({ response: { operationId: OPERATION_ID, status: 'completed' } })
        mockExecuteRuntimeCommandForRequest.mockImplementation(async (_req, _scope, execute) => ({
            kind: 'completed',
            response: (await execute({ query: jest.fn() })).response
        }))
    })

    it('parses a strict UUIDv7 runtime envelope and requires matching request idempotency', () => {
        expect(parseMmoommRuntimeCommandRequest(envelope, WIDGET_ID, OPERATION_ID)).toMatchObject({
            command: { operationId: OPERATION_ID, scope: 'runtime', commandName: 'mmoomm.control.acquire' },
            payload: { controllerId: 'browser-1' },
            widgetId: WIDGET_ID
        })
        expect(() => parseMmoommRuntimeCommandRequest({ ...envelope, extra: true }, WIDGET_ID, OPERATION_ID)).toThrow()
        expect(() => parseMmoommRuntimeCommandRequest(envelope, WIDGET_ID, '019b0000-0000-7000-8000-000000000005')).toThrow()
        expect(() => parseMmoommRuntimeCommandRequest(envelope, 'not-a-uuid', OPERATION_ID)).toThrow()
        expect(() =>
            parseMmoommRuntimeCommandRequest(
                { ...envelope, payload: { controllerId: 'browser-1', userId: ACTOR_ID } },
                WIDGET_ID,
                OPERATION_ID
            )
        ).toThrow()
    })

    it('re-resolves the trusted room scope and commits the command through the request transaction', async () => {
        const req = createRequest()
        const res = createResponse()
        const response = { contractVersion: 1, operationId: OPERATION_ID, status: 'completed', result: { fencingToken: 1 } }
        mockExecuteMmoommRuntimeCommand.mockResolvedValue({ response })

        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(req, res)

        expect(mockAuthorizeAndBuildRoomOptions).toHaveBeenCalledWith(
            null,
            { applicationId: APPLICATION_ID, accessMode: 'member', widgetId: WIDGET_ID, workspaceId: undefined },
            req,
            req.app.locals.productRuntimeAdapterRegistry
        )
        expect(mockExecuteRuntimeCommandForRequest).toHaveBeenCalledWith(
            req,
            expect.objectContaining({
                applicationId: APPLICATION_ID,
                actorId: ACTOR_ID,
                workspaceId: null,
                commandName: 'mmoomm.control.acquire',
                requestFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u)
            }),
            expect.any(Function)
        )
        expect(mockExecuteMmoommRuntimeCommand).toHaveBeenCalledWith(
            expect.objectContaining({
                context: expect.objectContaining({
                    applicationId: APPLICATION_ID,
                    actorId: ACTOR_ID,
                    runtimeScopeId: RUNTIME_SCOPE_ID
                }),
                policy: expect.any(Object),
                payload: { controllerId: 'browser-1' }
            })
        )
        expect(res.status).toHaveBeenCalledWith(200)
        expect(res.json).toHaveBeenCalledWith(response)
    })

    it('routes first-flight ship assignment to the post-selection room and keeps retries idempotent across worlds', async () => {
        const nextRuntimeScopeId = `${APPLICATION_ID}:member:global:${'c'.repeat(32)}:product:${'b'.repeat(16)}`
        const req = createRequest({
            body: {
                ...envelope,
                commandName: 'mmoomm.onboarding.update',
                payload: {
                    expectedRevision: 0,
                    change: {
                        type: 'select-start',
                        avatarCode: 'ROBOT_PILOT',
                        shipModelCode: 'STARTER_SCOUT',
                        worldCode: 'FRONTIER'
                    }
                }
            }
        })
        const response = { contractVersion: 1, operationId: OPERATION_ID, status: 'completed' }
        const outboxEvent = {
            operationId: OPERATION_ID,
            applicationId: APPLICATION_ID,
            workspaceId: null,
            aggregateType: 'flight_ship',
            aggregateId: '019b0000-0000-7000-8000-000000000005',
            eventType: 'mmoomm.ship-integrity.updated',
            payload: { runtimeScopeId: RUNTIME_SCOPE_ID, shipId: '019b0000-0000-7000-8000-000000000005' }
        }
        const transaction = { query: jest.fn() }
        const fingerprints: string[] = []
        let assignedScopeId: unknown

        mockAuthorizeAndBuildRoomOptions
            .mockResolvedValueOnce({ accessMode: 'member', applicationId: APPLICATION_ID, workspaceId: null, scopeId: RUNTIME_SCOPE_ID })
            .mockResolvedValueOnce({ accessMode: 'member', applicationId: APPLICATION_ID, workspaceId: null, scopeId: nextRuntimeScopeId })
            .mockResolvedValueOnce({ accessMode: 'member', applicationId: APPLICATION_ID, workspaceId: null, scopeId: nextRuntimeScopeId })
        mockExecuteMmoommRuntimeCommand.mockResolvedValue({ response, outboxEvent })
        mockExecuteRuntimeCommandForRequest.mockImplementation(async (_request, scope, execute) => {
            fingerprints.push(scope.requestFingerprint)
            if (fingerprints.length > 1) return { kind: 'replayed', response }
            const outcome = await execute(transaction as never)
            assignedScopeId = outcome.outboxEvent?.payload.runtimeScopeId
            return { kind: 'completed', response: outcome.response }
        })

        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(req, createResponse())
        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(req, createResponse())

        expect(assignedScopeId).toBe(nextRuntimeScopeId)
        expect(mockAuthorizeAndBuildRoomOptions).toHaveBeenNthCalledWith(
            2,
            null,
            { applicationId: APPLICATION_ID, accessMode: 'member', widgetId: WIDGET_ID, workspaceId: undefined },
            req,
            req.app.locals.productRuntimeAdapterRegistry,
            transaction
        )
        expect(fingerprints).toHaveLength(2)
        expect(fingerprints[1]).toBe(fingerprints[0])
        expect(mockExecuteMmoommRuntimeCommand).toHaveBeenCalledTimes(1)
    })

    it('routes a gate-arrival snapshot to a host-resolved destination scope in the same transaction', async () => {
        const destinationScopeId = `${APPLICATION_ID}:member:global:${'c'.repeat(32)}:product:${'b'.repeat(16)}`
        const shipId = '019b0000-0000-7000-8000-000000000005'
        const req = createRequest({
            body: { ...envelope, commandName: 'mmoomm.gate.arrive', payload: { transferId: '019b0000-0000-7000-8000-000000000006' } }
        })
        const outboxEvent = {
            operationId: OPERATION_ID,
            applicationId: APPLICATION_ID,
            workspaceId: null,
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.gate-transfer.arrived',
            payload: { runtimeScopeId: RUNTIME_SCOPE_ID, shipId, status: 'arrived' }
        }
        const destinationRoomEvent = {
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.ship-integrity.updated',
            payload: {
                shipId,
                revision: 2,
                integrity: 75_000,
                maxIntegrity: 100_000,
                disabled: false,
                shipStateVersion: 4,
                controllerId: null,
                fencingToken: 2,
                expiresAtMs: null,
                position: { x: 4, y: 5, z: 6 }
            }
        }
        const transaction = { query: jest.fn() }
        let committedOutboxEvent: typeof outboxEvent | undefined
        mockAuthorizeAndBuildRoomOptions
            .mockResolvedValueOnce({ accessMode: 'member', applicationId: APPLICATION_ID, workspaceId: null, scopeId: RUNTIME_SCOPE_ID })
            .mockResolvedValueOnce({ accessMode: 'member', applicationId: APPLICATION_ID, workspaceId: null, scopeId: destinationScopeId })
        mockExecuteMmoommRuntimeCommand.mockResolvedValue({
            response: { operationId: OPERATION_ID, status: 'completed' },
            outboxEvent,
            destinationRoomEvent
        })
        mockExecuteRuntimeCommandForRequest.mockImplementation(async (_request, _scope, execute) => {
            const outcome = await execute(transaction as never)
            committedOutboxEvent = outcome.outboxEvent as typeof outboxEvent | undefined
            return { kind: 'completed', response: outcome.response }
        })

        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(req, createResponse())

        expect(mockAuthorizeAndBuildRoomOptions).toHaveBeenNthCalledWith(
            2,
            null,
            { applicationId: APPLICATION_ID, accessMode: 'member', widgetId: WIDGET_ID, workspaceId: undefined },
            req,
            req.app.locals.productRuntimeAdapterRegistry,
            transaction
        )
        expect(committedOutboxEvent?.payload).toMatchObject({
            runtimeScopeId: RUNTIME_SCOPE_ID,
            runtimeDestination: {
                scopeId: destinationScopeId,
                aggregateType: 'flight_ship',
                aggregateId: shipId,
                eventType: 'mmoomm.ship-integrity.updated',
                payload: destinationRoomEvent.payload
            }
        })
    })

    it('rejects a gate-arrival route when the post-transaction scope is not distinct', async () => {
        const shipId = '019b0000-0000-7000-8000-000000000005'
        const req = createRequest({
            body: { ...envelope, commandName: 'mmoomm.gate.arrive', payload: { transferId: '019b0000-0000-7000-8000-000000000006' } }
        })
        mockAuthorizeAndBuildRoomOptions.mockResolvedValueOnce({
            accessMode: 'member',
            applicationId: APPLICATION_ID,
            workspaceId: null,
            scopeId: RUNTIME_SCOPE_ID
        })
        mockAuthorizeAndBuildRoomOptions.mockResolvedValueOnce({
            accessMode: 'member',
            applicationId: APPLICATION_ID,
            workspaceId: null,
            scopeId: RUNTIME_SCOPE_ID
        })
        mockExecuteMmoommRuntimeCommand.mockResolvedValue({
            response: { operationId: OPERATION_ID, status: 'completed' },
            outboxEvent: {
                operationId: OPERATION_ID,
                applicationId: APPLICATION_ID,
                workspaceId: null,
                aggregateType: 'flight_ship',
                aggregateId: shipId,
                eventType: 'mmoomm.gate-transfer.arrived',
                payload: { runtimeScopeId: RUNTIME_SCOPE_ID, shipId }
            },
            destinationRoomEvent: {
                aggregateType: 'flight_ship',
                aggregateId: shipId,
                eventType: 'mmoomm.ship-integrity.updated',
                payload: {
                    shipId,
                    revision: 2,
                    integrity: 75_000,
                    maxIntegrity: 100_000,
                    disabled: false,
                    shipStateVersion: 4,
                    controllerId: null,
                    fencingToken: 2,
                    expiresAtMs: null,
                    position: { x: 4, y: 5, z: 6 }
                }
            }
        })

        const res = createResponse()
        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(req, res)

        expect(res.status).toHaveBeenCalledWith(403)
        expect(res.json).toHaveBeenCalledWith({ error: 'Runtime command scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
    })

    it('canonicalizes uppercase application UUIDs before deriving the exact room scope', async () => {
        const req = createRequest({ params: { applicationId: APPLICATION_ID.toUpperCase() } })
        const res = createResponse()

        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(req, res)

        expect(mockResolveRuntimeSchema).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), req, res, APPLICATION_ID)
        expect(mockAuthorizeAndBuildRoomOptions).toHaveBeenCalledWith(
            null,
            { applicationId: APPLICATION_ID, accessMode: 'member', widgetId: WIDGET_ID, workspaceId: undefined },
            req,
            req.app.locals.productRuntimeAdapterRegistry
        )
        expect(mockExecuteRuntimeCommandForRequest).toHaveBeenCalledWith(
            req,
            expect.objectContaining({ applicationId: APPLICATION_ID }),
            expect.any(Function)
        )
        expect(res.status).toHaveBeenCalledWith(200)
    })

    it('rejects a room scope that crosses app or workspace before command execution', async () => {
        mockAuthorizeAndBuildRoomOptions.mockResolvedValue({
            accessMode: 'member',
            applicationId: APPLICATION_ID,
            workspaceId: '019b0000-0000-7000-8000-000000000099',
            scopeId: RUNTIME_SCOPE_ID
        })
        const res = createResponse()

        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(createRequest(), res)

        expect(mockExecuteRuntimeCommandForRequest).not.toHaveBeenCalled()
        expect(res.status).toHaveBeenCalledWith(403)
        expect(res.json).toHaveBeenCalledWith({
            error: 'Runtime command scope is unavailable',
            code: 'RUNTIME_COMMAND_SCOPE_DENIED'
        })
    })

    it('maps missing request transaction scope to a safe service-unavailable response', async () => {
        mockExecuteRuntimeCommandForRequest.mockRejectedValueOnce(new RuntimeCommandTransactionError('REQUEST_SCOPE_REQUIRED'))
        const res = createResponse()

        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(createRequest(), res)

        expect(res.status).toHaveBeenCalledWith(503)
        expect(res.json).toHaveBeenCalledWith({ error: 'Runtime command service is unavailable', code: 'REQUEST_SCOPE_REQUIRED' })
    })

    it('logs only the error class and a validated SQLSTATE for unexpected database failures', async () => {
        const failure = Object.assign(new Error('sensitive database detail'), { code: '23502' })
        const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
        mockExecuteRuntimeCommandForRequest.mockRejectedValueOnce(failure)
        const res = createResponse()

        try {
            await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(createRequest(), res)
            expect(log).toHaveBeenCalledWith('[runtimeMmoommCommand] unexpected failure', { name: 'Error', sqlState: '23502' })
            expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive database detail')
        } finally {
            log.mockRestore()
        }

        expect(res.status).toHaveBeenCalledWith(500)
        expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error', code: 'RUNTIME_COMMAND_FAILED' })
    })

    it('logs only the allowlisted outbox error code for outbox validation failures', async () => {
        const failure = new RuntimeCommandOutboxStoreError('INVALID_INPUT')
        const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
        mockExecuteRuntimeCommandForRequest.mockRejectedValueOnce(failure)
        const res = createResponse()

        try {
            await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(createRequest(), res)
            expect(log).toHaveBeenCalledWith('[runtimeMmoommCommand] unexpected failure', {
                name: 'RuntimeCommandOutboxStoreError',
                outboxCode: 'INVALID_INPUT'
            })
            expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive')
        } finally {
            log.mockRestore()
        }

        expect(res.status).toHaveBeenCalledWith(500)
        expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error', code: 'RUNTIME_COMMAND_FAILED' })
    })

    it('rejects malformed input before policy lookup or transaction work', async () => {
        const req = createRequest({ body: { ...envelope, scope: 'session' } })
        const res = createResponse()

        await createRuntimeMmoommCommandController(() => ({ query: jest.fn() } as never)).execute(req, res)

        expect(mockResolvePolicy).not.toHaveBeenCalled()
        expect(mockExecuteRuntimeCommandForRequest).not.toHaveBeenCalled()
        expect(res.status).toHaveBeenCalledWith(400)
        expect(res.json).toHaveBeenCalledWith({ error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    })
})
