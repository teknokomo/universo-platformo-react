import { createHash } from 'node:crypto'
import stableStringify from 'json-stable-stringify'
import type { Request, Response } from 'express'
import { uuidV7Schema } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import { z } from 'zod'
import { authorizeAndBuildRoomOptions } from '../realtime/realtimeRoomOptions'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { RuntimeCommandOutboxStoreError } from '../realtime/runtimeCommandOutboxStore'
import { createQueryHelper, resolveRuntimeSchema, UpdateFailure } from '../shared/runtimeHelpers'
import { dispatchRuntimeLifecycleAfterCommit, type RuntimeLifecycleDispatchRequest } from '../services/runtimeLifecycleDispatch'
import { createRuntimeEconomyService } from '../services/runtimeEconomyService'
import { resolveRuntimeEconomyPolicy } from '../services/runtimeEconomyPolicySelection'
import {
    executeMmoommRuntimeCommand,
    MMOOMM_RUNTIME_COMMAND_NAMES,
    parseMmoommRuntimeCommandPayload,
    type ParsedMmoommRuntimeCommand
} from '../services/runtimeMmoommCommandService'
import { resolveRuntimeMmoommCommandPolicy } from '../services/runtimeMmoommCommandPolicySelection'
import { RuntimeCommandTransactionError, executeRuntimeCommandForRequest } from '../services/runtimeCommandTransaction'

export const MAX_MMOOMM_RUNTIME_COMMAND_BODY_BYTES = 64 * 1024

const runtimeCommandEnvelopeSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        scope: z.literal('runtime'),
        commandName: z.enum(MMOOMM_RUNTIME_COMMAND_NAMES),
        payload: z.record(z.string(), z.unknown())
    })
    .strict()

const destinationShipIntegrityEventSchema = z
    .object({
        aggregateType: z.literal('flight_ship'),
        aggregateId: uuidV7Schema,
        eventType: z.literal('mmoomm.ship-integrity.updated'),
        payload: z
            .object({
                shipId: uuidV7Schema,
                revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
                integrity: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
                maxIntegrity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
                disabled: z.boolean(),
                shipStateVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
                controllerId: z.null(),
                fencingToken: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
                expiresAtMs: z.null(),
                position: z
                    .object({
                        x: z.number().finite(),
                        y: z.number().finite(),
                        z: z.number().finite()
                    })
                    .strict()
            })
            .strict()
    })
    .strict()
    .refine((event) => event.aggregateId === event.payload.shipId && event.payload.integrity <= event.payload.maxIntegrity)

export interface ParsedMmoommRuntimeCommandRequest {
    command: ParsedMmoommRuntimeCommand
    payload: Record<string, unknown>
    widgetId: string
}

export const parseMmoommRuntimeCommandRequest = (
    input: unknown,
    widgetIdInput: unknown,
    idempotencyKeyInput: unknown
): ParsedMmoommRuntimeCommandRequest => {
    let serialized: string
    try {
        serialized = JSON.stringify(input)
    } catch {
        throw new UpdateFailure(400, { error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    }
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_MMOOMM_RUNTIME_COMMAND_BODY_BYTES) {
        throw new UpdateFailure(413, { error: 'Runtime command is too large', code: 'RUNTIME_COMMAND_TOO_LARGE' })
    }

    const parsed = runtimeCommandEnvelopeSchema.safeParse(input)
    if (
        !parsed.success ||
        typeof widgetIdInput !== 'string' ||
        !uuidV7Schema.safeParse(widgetIdInput).success ||
        idempotencyKeyInput !== parsed.data.operationId
    ) {
        throw new UpdateFailure(400, { error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    }

    return {
        command: parsed.data,
        payload: parseMmoommRuntimeCommandPayload(parsed.data.commandName, parsed.data.payload),
        widgetId: widgetIdInput
    }
}

const requestFingerprint = (command: ParsedMmoommRuntimeCommand, payload: Record<string, unknown>): string => {
    const canonical = stableStringify({
        contractVersion: command.contractVersion,
        scope: command.scope,
        commandName: command.commandName,
        payload
    })
    if (typeof canonical !== 'string') {
        throw new UpdateFailure(400, { error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    }
    return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

const isOnboardingStartSelection = (command: ParsedMmoommRuntimeCommand, payload: Record<string, unknown>): boolean => {
    if (command.commandName !== 'mmoomm.onboarding.update') return false
    const change = payload.change
    return (
        typeof change === 'object' &&
        change !== null &&
        !Array.isArray(change) &&
        (change as Record<string, unknown>).type === 'select-start'
    )
}

const respondCommandError = (res: Response, error: unknown): boolean => {
    if (error instanceof UpdateFailure) {
        res.status(error.statusCode).json(error.body)
        return true
    }
    if (error instanceof RuntimeCommandTransactionError) {
        const status = error.code === 'REQUEST_SCOPE_MISMATCH' ? 403 : 503
        res.status(status).json({
            error: status === 403 ? 'Forbidden' : 'Runtime command service is unavailable',
            code: error.code
        })
        return true
    }
    return false
}

const respondUnexpectedFailure = (res: Response, error: unknown): void => {
    const sqlState =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/u.test(error.code)
            ? error.code
            : undefined
    const outboxCode = error instanceof RuntimeCommandOutboxStoreError ? error.code : undefined
    const outboxValidationStage = error instanceof RuntimeCommandOutboxStoreError ? error.validationStage : undefined
    console.error('[runtimeMmoommCommand] unexpected failure', {
        name: error instanceof Error ? error.name : 'UnknownError',
        ...(sqlState ? { sqlState } : {}),
        ...(outboxCode ? { outboxCode } : {}),
        ...(outboxValidationStage ? { outboxValidationStage } : {})
    })
    res.status(500).json({ error: 'Internal server error', code: 'RUNTIME_COMMAND_FAILED' })
}

export function createRuntimeMmoommCommandController(getDbExecutor: () => DbExecutor) {
    const query = createQueryHelper(getDbExecutor)

    const execute = async (req: Request, res: Response) => {
        const requestedApplicationId = req.params.applicationId
        if (!uuidV7Schema.safeParse(requestedApplicationId).success) {
            return res.status(400).json({ error: 'Invalid application ID', code: 'RUNTIME_COMMAND_INVALID' })
        }
        // PostgreSQL UUID values and room scope IDs use canonical lowercase text.
        const applicationId = requestedApplicationId.toLowerCase()

        const context = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId)
        if (!context) return
        if (!context.userId) {
            return res.status(401).json({ error: 'Current user is required', code: 'RUNTIME_COMMAND_UNAUTHORIZED' })
        }

        try {
            const parsed = parseMmoommRuntimeCommandRequest(req.body, req.query.widgetId, req.header('Idempotency-Key'))
            const registry = req.app.locals.productRuntimeAdapterRegistry as ProductRuntimeAdapterRegistry | undefined
            const policy = await resolveRuntimeMmoommCommandPolicy(context.manager, context.schemaName, registry)
            const roomOptions = await authorizeAndBuildRoomOptions(
                null,
                {
                    applicationId,
                    accessMode: 'member',
                    widgetId: parsed.widgetId,
                    workspaceId: context.currentWorkspaceId ?? undefined
                },
                req,
                registry
            )
            if (
                roomOptions.accessMode !== 'member' ||
                roomOptions.applicationId !== applicationId ||
                roomOptions.workspaceId !== context.currentWorkspaceId ||
                typeof roomOptions.scopeId !== 'string' ||
                roomOptions.scopeId.length === 0
            ) {
                throw new UpdateFailure(403, { error: 'Runtime command scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
            }

            const rewardEconomy =
                parsed.command.commandName === 'mmoomm.mission.claim'
                    ? createRuntimeEconomyService({
                          getDbExecutor,
                          query,
                          economyPolicy: await resolveRuntimeEconomyPolicy(context.manager, context.schemaName, registry)
                      })
                    : null

            const scope = {
                operationId: parsed.command.operationId,
                applicationId,
                actorId: context.userId,
                workspaceId: context.currentWorkspaceId,
                commandName: parsed.command.commandName,
                requestFingerprint: requestFingerprint(parsed.command, parsed.payload)
            }
            const commandContext = {
                applicationId,
                schemaName: context.schemaName,
                actorId: context.userId,
                workspaceId: context.currentWorkspaceId,
                workspacesEnabled: context.workspacesEnabled,
                runtimeScopeId: roomOptions.scopeId
            }
            let afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] = []
            const result = await executeRuntimeCommandForRequest(req, scope, async (transaction) => {
                const execution = await executeMmoommRuntimeCommand({
                    executor: transaction,
                    context: commandContext,
                    policy: policy.policy,
                    command: parsed.command,
                    payload: parsed.payload,
                    ...(rewardEconomy
                        ? {
                              grantMissionReward: ({ executor, credits, nowMs }) =>
                                  rewardEconomy.grantMissionRewardInTransaction({
                                      executor,
                                      ctx: context,
                                      applicationId,
                                      credits,
                                      nowMs
                                  })
                          }
                        : {})
                })
                let outboxEvent = execution.outboxEvent
                if (isOnboardingStartSelection(parsed.command, parsed.payload)) {
                    if (!outboxEvent) {
                        throw new UpdateFailure(503, {
                            error: 'Runtime command service is unavailable',
                            code: 'RUNTIME_COMMAND_OUTBOX_REQUIRED'
                        })
                    }
                    // Onboarding may move the player's ship to another world. Compute the outbox
                    // target from the transaction's updated state so delivery reaches that room.
                    const targetRoomOptions = await authorizeAndBuildRoomOptions(
                        null,
                        {
                            applicationId,
                            accessMode: 'member',
                            widgetId: parsed.widgetId,
                            workspaceId: context.currentWorkspaceId ?? undefined
                        },
                        req,
                        registry,
                        transaction
                    )
                    if (
                        targetRoomOptions.accessMode !== 'member' ||
                        targetRoomOptions.applicationId !== applicationId ||
                        targetRoomOptions.workspaceId !== context.currentWorkspaceId ||
                        typeof targetRoomOptions.scopeId !== 'string' ||
                        targetRoomOptions.scopeId.length === 0
                    ) {
                        throw new UpdateFailure(403, {
                            error: 'Runtime command scope is unavailable',
                            code: 'RUNTIME_COMMAND_SCOPE_DENIED'
                        })
                    }
                    outboxEvent = {
                        ...outboxEvent,
                        payload: { ...outboxEvent.payload, runtimeScopeId: targetRoomOptions.scopeId }
                    }
                }
                if (execution.destinationRoomEvent) {
                    const destinationEvent = destinationShipIntegrityEventSchema.safeParse(execution.destinationRoomEvent)
                    if (
                        !outboxEvent ||
                        outboxEvent.eventType !== 'mmoomm.gate-transfer.arrived' ||
                        outboxEvent.aggregateType !== 'flight_ship' ||
                        !destinationEvent.success ||
                        destinationEvent.data.aggregateId !== outboxEvent.aggregateId ||
                        outboxEvent.payload.shipId !== destinationEvent.data.payload.shipId
                    ) {
                        throw new UpdateFailure(503, {
                            error: 'Runtime command service is unavailable',
                            code: 'RUNTIME_COMMAND_OUTBOX_INVALID'
                        })
                    }
                    const targetRoomOptions = await authorizeAndBuildRoomOptions(
                        null,
                        {
                            applicationId,
                            accessMode: 'member',
                            widgetId: parsed.widgetId,
                            workspaceId: context.currentWorkspaceId ?? undefined
                        },
                        req,
                        registry,
                        transaction
                    )
                    if (
                        targetRoomOptions.accessMode !== 'member' ||
                        targetRoomOptions.applicationId !== applicationId ||
                        targetRoomOptions.workspaceId !== context.currentWorkspaceId ||
                        typeof targetRoomOptions.scopeId !== 'string' ||
                        targetRoomOptions.scopeId.length === 0 ||
                        targetRoomOptions.scopeId === roomOptions.scopeId
                    ) {
                        throw new UpdateFailure(403, {
                            error: 'Runtime command scope is unavailable',
                            code: 'RUNTIME_COMMAND_SCOPE_DENIED'
                        })
                    }
                    outboxEvent = {
                        ...outboxEvent,
                        payload: {
                            ...outboxEvent.payload,
                            runtimeDestination: {
                                scopeId: targetRoomOptions.scopeId,
                                aggregateType: destinationEvent.data.aggregateType,
                                aggregateId: destinationEvent.data.aggregateId,
                                eventType: destinationEvent.data.eventType,
                                payload: destinationEvent.data.payload
                            }
                        }
                    }
                }
                afterLifecycleRequests = execution.afterLifecycleRequests ?? []
                return {
                    response: execution.response,
                    ...(outboxEvent ? { outboxEvent } : {})
                }
            })
            if (result.kind === 'completed') {
                for (const request of afterLifecycleRequests) dispatchRuntimeLifecycleAfterCommit(context.manager, request)
            }
            return res.status(200).json(result.response)
        } catch (error) {
            if (respondCommandError(res, error)) return
            respondUnexpectedFailure(res, error)
        }
    }

    return { execute }
}
