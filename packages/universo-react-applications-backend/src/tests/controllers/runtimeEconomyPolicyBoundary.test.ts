import type { Request, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'

const mockEnsureRuntimePermission = jest.fn()
const mockResolveRuntimeSchema = jest.fn()
const mockResolveRuntimeEconomyPolicy = jest.fn()
const mockResolveRuntimeEconomyPolicySelection = jest.fn()
const mockCreateRuntimeEconomyService = jest.fn()
const mockPurgeEconomyIdempotencyFailSoft = jest.fn()
const mockDispatchRuntimeLifecycleAfterCommit = jest.fn()
const mockQuery = jest.fn()

jest.mock('../../shared/runtimeHelpers', () => ({
    __esModule: true,
    createQueryHelper: () => mockQuery,
    ensureRuntimePermission: (...args: unknown[]) => mockEnsureRuntimePermission(...args),
    resolveRuntimeSchema: (...args: unknown[]) => mockResolveRuntimeSchema(...args),
    UpdateFailure: class UpdateFailure extends Error {
        statusCode: number
        body: unknown

        constructor(statusCode: number, body: unknown) {
            super('UpdateFailure')
            this.statusCode = statusCode
            this.body = body
        }
    }
}))

jest.mock('../../services/runtimeEconomyPolicySelection', () => ({
    resolveRuntimeEconomyPolicy: (...args: unknown[]) => mockResolveRuntimeEconomyPolicy(...args),
    resolveRuntimeEconomyPolicySelection: (...args: unknown[]) => mockResolveRuntimeEconomyPolicySelection(...args)
}))

jest.mock('../../services/runtimeEconomyService', () => ({
    createRuntimeEconomyService: (...args: unknown[]) => mockCreateRuntimeEconomyService(...args),
    fingerprintEconomyTradeBody: jest.fn(() => 'fingerprint'),
    fingerprintLegacyEconomyTradeBody: jest.fn(() => 'legacy-fingerprint'),
    hashEconomyIdempotencyKey: jest.fn(() => 'key-hash'),
    hashLegacyEconomyIdempotencyKey: jest.fn(() => 'legacy-key-hash'),
    parseEconomyIdempotencyKey: jest.fn(() => ({ kind: 'absent' })),
    purgeEconomyIdempotencyFailSoft: (...args: unknown[]) => mockPurgeEconomyIdempotencyFailSoft(...args)
}))

jest.mock('../../services/runtimeLifecycleDispatch', () => ({
    dispatchRuntimeLifecycleAfterCommit: (...args: unknown[]) => mockDispatchRuntimeLifecycleAfterCommit(...args)
}))

import { createRuntimeEconomyController } from '../../controllers/runtimeEconomyController'
import type { ProductRuntimeAdapterRegistry } from '../../realtime/productRuntimeAdapterRegistry'

const applicationId = '0190a9b5-3cde-7abc-8def-0123456789a0'
const schemaName = 'app_0190a9b53cde7abc8def0123456789a0'
const registry = { resolveEconomyPolicyFromManifestMetadata: jest.fn() } as unknown as ProductRuntimeAdapterRegistry
const ctx = {
    schemaName,
    schemaIdent: `"${schemaName}"`,
    manager: { query: jest.fn() } as unknown as DbExecutor,
    userId: '0190a9b5-3cde-7abc-8def-0123456789a1',
    role: 'owner',
    permissions: { editContent: true },
    workflowCapabilities: {},
    currentWorkspaceId: null,
    workspacesEnabled: false,
    baseApplicationSettings: {},
    applicationSettings: {}
}

const createRequest = (body: unknown): Request =>
    ({
        params: { applicationId },
        body,
        query: { productId: 'caller-selected-product' },
        app: { locals: { productRuntimeAdapterRegistry: registry } },
        header: jest.fn(() => undefined)
    } as unknown as Request)

const createResponse = () => {
    const response = {
        status: jest.fn(),
        json: jest.fn()
    } as unknown as Response & { status: jest.Mock; json: jest.Mock }
    response.status.mockReturnValue(response)
    response.json.mockReturnValue(response)
    return response
}

describe('runtime economy product policy boundary', () => {
    beforeEach(() => {
        mockEnsureRuntimePermission.mockReset()
        mockResolveRuntimeSchema.mockReset().mockResolvedValue(ctx)
        mockResolveRuntimeEconomyPolicy.mockReset().mockResolvedValue({})
        mockResolveRuntimeEconomyPolicySelection.mockReset().mockResolvedValue({ economyPolicy: {} })
        mockCreateRuntimeEconomyService.mockReset().mockReturnValue({
            executeTrade: jest.fn().mockResolvedValue({
                kind: 'executed',
                status: 200,
                body: { operationId: '0190a9b5-3cde-7abc-8def-0123456789a2' },
                afterLifecycleRequests: []
            })
        })
        mockPurgeEconomyIdempotencyFailSoft.mockReset()
        mockDispatchRuntimeLifecycleAfterCommit.mockReset()
        mockQuery.mockReset()
    })

    it('does not resolve product policy before the authenticated user has edit permission', async () => {
        mockEnsureRuntimePermission.mockReturnValue(false)
        const response = createResponse()

        await createRuntimeEconomyController(() => ({ query: jest.fn() } as unknown as DbExecutor)).sellTrade(
            createRequest({ nomenclatureCode: 'ORE', quantity: 1 }),
            response
        )

        expect(response.status).not.toHaveBeenCalled()
        expect(mockResolveRuntimeEconomyPolicySelection).not.toHaveBeenCalled()
        expect(mockCreateRuntimeEconomyService).not.toHaveBeenCalled()
    })

    it('does not resolve product policy for an invalid trade body', async () => {
        mockEnsureRuntimePermission.mockReturnValue(true)
        const response = createResponse()

        await createRuntimeEconomyController(() => ({ query: jest.fn() } as unknown as DbExecutor)).sellTrade(
            createRequest({ nomenclatureCode: '', quantity: 0, productId: 'caller-selected-product' }),
            response
        )

        expect(response.status).toHaveBeenCalledWith(400)
        expect(mockResolveRuntimeEconomyPolicySelection).not.toHaveBeenCalled()
        expect(mockCreateRuntimeEconomyService).not.toHaveBeenCalled()
    })

    it('uses the authorized application schema and registry, never caller product metadata', async () => {
        mockEnsureRuntimePermission.mockReturnValue(true)
        const events: string[] = []
        mockEnsureRuntimePermission.mockImplementation(() => {
            events.push('permission')
            return true
        })
        mockResolveRuntimeEconomyPolicy.mockImplementation(async (...args: unknown[]) => {
            events.push('policy')
            expect(args).toEqual([ctx.manager, schemaName, registry])
            return { productId: 'trusted-policy' }
        })
        mockCreateRuntimeEconomyService.mockImplementation(({ economyPolicy }: { economyPolicy: unknown }) => {
            expect(economyPolicy).toEqual({ productId: 'trusted-policy' })
            return {
                executeTrade: jest.fn(async () => {
                    events.push('execute')
                    return {
                        kind: 'executed',
                        status: 200,
                        body: { operationId: '0190a9b5-3cde-7abc-8def-0123456789a2' },
                        afterLifecycleRequests: []
                    }
                })
            }
        })
        const response = createResponse()

        await createRuntimeEconomyController(() => ({ query: jest.fn() } as unknown as DbExecutor)).sellTrade(
            createRequest({ nomenclatureCode: 'ORE', quantity: 1 }),
            response
        )

        expect(events).toEqual(['permission', 'policy', 'execute'])
        expect(mockResolveRuntimeEconomyPolicy).toHaveBeenCalledTimes(1)
        expect(mockResolveRuntimeEconomyPolicySelection).not.toHaveBeenCalled()
        expect(mockCreateRuntimeEconomyService).toHaveBeenCalledWith(
            expect.objectContaining({
                getDbExecutor: expect.any(Function),
                query: expect.any(Function),
                economyPolicy: { productId: 'trusted-policy' }
            })
        )
        expect(mockCreateRuntimeEconomyService.mock.calls[0]?.[0]).not.toHaveProperty('pilotSkillEffectsPolicy')
        expect(response.status).toHaveBeenCalledWith(200)
    })

    it('passes only the selected MMOOMM pilot-skill policy to mining', async () => {
        mockEnsureRuntimePermission.mockReturnValue(true)
        const pilotSkillEffectsPolicy = { calculateMmoommPilotSkillEffects: jest.fn() }
        const executeMiningFire = jest.fn().mockResolvedValue({
            kind: 'executed',
            status: 200,
            body: { operationId: '0190a9b5-3cde-7abc-8def-0123456789a2' },
            afterLifecycleRequests: []
        })
        mockResolveRuntimeEconomyPolicySelection.mockResolvedValue({
            economyPolicy: { productId: 'universo-mmoomm' },
            pilotSkillEffectsPolicy
        })
        mockCreateRuntimeEconomyService.mockReturnValue({ executeMiningFire })

        const response = createResponse()
        await createRuntimeEconomyController(() => ({ query: jest.fn() } as unknown as DbExecutor)).fireMining(
            createRequest({ asteroidCode: 'A-1' }),
            response
        )

        expect(mockResolveRuntimeEconomyPolicySelection).toHaveBeenCalledWith(ctx.manager, schemaName, registry)
        expect(mockResolveRuntimeEconomyPolicy).not.toHaveBeenCalled()
        expect(mockCreateRuntimeEconomyService).toHaveBeenCalledWith(
            expect.objectContaining({ economyPolicy: { productId: 'universo-mmoomm' }, pilotSkillEffectsPolicy })
        )
        expect(executeMiningFire).toHaveBeenCalledTimes(1)
        expect(response.status).toHaveBeenCalledWith(200)
    })

    it('leaves pilot-skill effects disabled for non-MMOOMM mining policies', async () => {
        mockEnsureRuntimePermission.mockReturnValue(true)
        mockResolveRuntimeEconomyPolicySelection.mockResolvedValue({ economyPolicy: { productId: 'other-product' } })
        mockCreateRuntimeEconomyService.mockReturnValue({
            executeMiningFire: jest.fn().mockResolvedValue({
                kind: 'executed',
                status: 200,
                body: { operationId: '0190a9b5-3cde-7abc-8def-0123456789a2' },
                afterLifecycleRequests: []
            })
        })

        const response = createResponse()
        await createRuntimeEconomyController(() => ({ query: jest.fn() } as unknown as DbExecutor)).fireMining(
            createRequest({ asteroidCode: 'A-1' }),
            response
        )

        expect(mockCreateRuntimeEconomyService.mock.calls[0]?.[0]).not.toHaveProperty('pilotSkillEffectsPolicy')
        expect(response.status).toHaveBeenCalledWith(200)
    })
})
