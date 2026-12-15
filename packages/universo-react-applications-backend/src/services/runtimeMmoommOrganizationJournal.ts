import { createHash } from 'node:crypto'
import { MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { commandResponse, isPlainRecord, type PlainRecord } from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import type { DomainStore } from './runtimeMmoommOrganizationData'
import { MMOOMM_ORGANIZATION_OBJECTS } from './runtimeMmoommOrganizationData'
import type { MmoommOrganizationCommandName } from './runtimeMmoommOrganizationCommandContract'
import { organizationFailure, storeFailure, type MutationOutcome } from './runtimeMmoommOrganizationCommandSupport'

const MAX_JOURNAL_RESULT_BYTES = 32 * 1024

const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalize)
    if (!isPlainRecord(value)) return value
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map((key) => [key, canonicalize(value[key])])
    )
}

const fingerprint = (
    context: MmoommRuntimeCommandContext,
    commandName: MmoommOrganizationCommandName,
    payload: Record<string, unknown>
): string =>
    createHash('sha256')
        .update(JSON.stringify(canonicalize([context.applicationId, context.workspaceId, context.runtimeScopeId, commandName, payload])))
        .digest('hex')

const parseStoredResult = (value: unknown): PlainRecord => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_JOURNAL_RESULT_BYTES) {
        return organizationFailure('unavailable', 503, 'JOURNAL_INVALID')
    }
    let parsed: unknown
    try {
        parsed = JSON.parse(value)
    } catch {
        return organizationFailure('unavailable', 503, 'JOURNAL_INVALID')
    }
    if (!isPlainRecord(parsed)) return organizationFailure('unavailable', 503, 'JOURNAL_INVALID')
    return parsed
}

const replayIfPresent = async (
    store: DomainStore,
    context: MmoommRuntimeCommandContext,
    operationId: string,
    requestFingerprint: string
): Promise<MmoommRuntimeCommandExecution | null> => {
    let row: MmoommDomainRow
    try {
        row = await store.findById(MMOOMM_ORGANIZATION_OBJECTS.journal, operationId, true)
    } catch (error) {
        if (error instanceof MmoommDomainStoreError && error.code === 'ROW_NOT_FOUND') return null
        return storeFailure(error)
    }
    if (
        row.fields.ActorUserId !== context.actorId ||
        row.fields.OperationId !== operationId ||
        row.fields.RequestFingerprint !== requestFingerprint
    ) {
        organizationFailure('conflict', 409, 'IDEMPOTENCY_CONFLICT')
    }
    return { response: commandResponse(operationId, parseStoredResult(row.fields.ResultJson)) }
}

const appendJournal = async (params: {
    store: DomainStore
    context: MmoommRuntimeCommandContext
    operationId: string
    requestFingerprint: string
    outcome: MutationOutcome
}): Promise<void> => {
    const { store, context, operationId, requestFingerprint, outcome } = params
    const resultJson = JSON.stringify(outcome.result)
    if (Buffer.byteLength(resultJson, 'utf8') > MAX_JOURNAL_RESULT_BYTES) organizationFailure('unavailable', 503, 'RESULT_TOO_LARGE')
    const values: Record<string, unknown> = {
        OrganizationId: outcome.organizationId,
        ActorUserId: context.actorId,
        OperationId: operationId,
        RequestFingerprint: requestFingerprint,
        EventType: outcome.eventType,
        ResultJson: resultJson,
        OccurredAtMs: outcome.occurredAtMs
    }
    const eventData = outcome.eventData ?? {}
    if (typeof eventData.targetUserId === 'string') values.TargetUserId = eventData.targetUserId
    if (typeof eventData.resourceCode === 'string') values.ResourceCode = eventData.resourceCode
    if (typeof eventData.unitCode === 'string') values.UnitCode = eventData.unitCode
    if (typeof eventData.quantity === 'number') values.Quantity = eventData.quantity
    if (typeof eventData.itemDefinitionId === 'string') values.ItemDefinitionId = eventData.itemDefinitionId
    await store.insert({ codename: MMOOMM_ORGANIZATION_OBJECTS.journal, rowId: operationId, values })
}
export const executeMutation = async (params: {
    store: DomainStore
    context: MmoommRuntimeCommandContext
    operationId: string
    commandName: MmoommOrganizationCommandName
    payload: Record<string, unknown>
    work: () => Promise<MutationOutcome>
}): Promise<MmoommRuntimeCommandExecution> => {
    const requestFingerprint = fingerprint(params.context, params.commandName, params.payload)
    await params.store.lockAdvisory(`mmoomm-organization-operation:${params.context.applicationId}:${params.operationId}`)
    const replay = await replayIfPresent(params.store, params.context, params.operationId, requestFingerprint)
    if (replay) return replay
    const outcome = await params.work()
    await appendJournal({ ...params, requestFingerprint, outcome })
    return { response: commandResponse(params.operationId, outcome.result) }
}
