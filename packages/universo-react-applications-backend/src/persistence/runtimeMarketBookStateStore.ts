import { qColumn, qSchemaTable } from '@universo-react/database'
import { generateUuidV7, isUuidV7, type DbExecutor } from '@universo-react/utils'
import { acquireAdvisoryXactLock } from '@universo-react/utils/database'

const BOOK_STATES_TABLE = qSchemaTable('applications', 'obj_runtime_market_book_states')
const MARKET_CODE_PATTERN = /^[A-Z][A-Z0-9._-]{0,63}$/u
const CURRENCY_CODE_PATTERN = /^[A-Z][A-Z0-9._-]{0,15}$/u
const MAX_BOOK_STATE_BYTES = 1_048_576

export interface RuntimeMarketBookStateScope {
    applicationId: string
    workspaceId: string | null
    marketCode: string
    assetCode: string
    currencyCode: string
}

export interface RuntimeMarketBookStateSnapshot {
    state: Readonly<Record<string, unknown>>
    revision: number
}

export interface CompareAndSetRuntimeMarketBookStateInput {
    scope: RuntimeMarketBookStateScope
    expectedRevision: number
    nextState: Readonly<Record<string, unknown>>
}

interface NormalizedScope {
    applicationId: string
    workspaceScope: string
    marketCode: string
    assetCode: string
    currencyCode: string
}

interface BookStateRow {
    id: unknown
    state: unknown
    revision: unknown
}

export class RuntimeMarketBookStateStoreError extends Error {
    constructor(readonly code: 'INVALID_INPUT' | 'STORAGE_FAILURE') {
        super(code)
        this.name = 'RuntimeMarketBookStateStoreError'
    }
}

const invalidInput = (): RuntimeMarketBookStateStoreError => new RuntimeMarketBookStateStoreError('INVALID_INPUT')
const storageFailure = (): RuntimeMarketBookStateStoreError => new RuntimeMarketBookStateStoreError('STORAGE_FAILURE')

const normalizeScope = (scope: RuntimeMarketBookStateScope): NormalizedScope => {
    if (
        !scope ||
        !isUuidV7(scope.applicationId) ||
        (scope.workspaceId !== null && !isUuidV7(scope.workspaceId)) ||
        typeof scope.marketCode !== 'string' ||
        !MARKET_CODE_PATTERN.test(scope.marketCode) ||
        typeof scope.assetCode !== 'string' ||
        !MARKET_CODE_PATTERN.test(scope.assetCode) ||
        typeof scope.currencyCode !== 'string' ||
        !CURRENCY_CODE_PATTERN.test(scope.currencyCode)
    ) {
        throw invalidInput()
    }

    return {
        applicationId: scope.applicationId.toLowerCase(),
        workspaceScope: scope.workspaceId?.toLowerCase() ?? 'global',
        marketCode: scope.marketCode,
        assetCode: scope.assetCode,
        currencyCode: scope.currencyCode
    }
}

const lockBook = async (executor: DbExecutor, scope: NormalizedScope): Promise<void> => {
    await acquireAdvisoryXactLock(
        executor,
        JSON.stringify([
            'runtime-market-book-state',
            scope.applicationId,
            scope.workspaceScope,
            scope.marketCode,
            scope.assetCode,
            scope.currencyCode
        ])
    )
}

const serializeNextState = (state: Readonly<Record<string, unknown>>, expectedRevision: number): string => {
    if (
        state === null ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !Number.isSafeInteger(state.revision) ||
        state.revision !== expectedRevision + 1
    ) {
        throw invalidInput()
    }

    let serialized: string | undefined
    try {
        serialized = JSON.stringify(state)
    } catch {
        throw invalidInput()
    }
    if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_BOOK_STATE_BYTES) throw invalidInput()

    let parsed: unknown
    try {
        parsed = JSON.parse(serialized)
    } catch {
        throw invalidInput()
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalidInput()
    return serialized
}

const parseRevision = (value: unknown): number => {
    const text = typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
    if (!/^(0|[1-9][0-9]*)$/u.test(text)) throw storageFailure()
    const revision = Number(text)
    if (!Number.isSafeInteger(revision) || revision < 0) throw storageFailure()
    return revision
}

const parseStateObject = (value: unknown): Record<string, unknown> => {
    let state: unknown = value
    if (typeof value === 'string') {
        try {
            state = JSON.parse(value)
        } catch {
            throw storageFailure()
        }
    }
    if (state === null || typeof state !== 'object' || Array.isArray(state)) throw storageFailure()
    return state as Record<string, unknown>
}

const parseSnapshot = (row: BookStateRow): RuntimeMarketBookStateSnapshot => {
    if (typeof row.id !== 'string' || !isUuidV7(row.id)) throw storageFailure()
    const state = parseStateObject(row.state)
    const revision = parseRevision(row.revision)
    if (state.revision !== revision) throw storageFailure()
    return { state, revision }
}

const stateProjection = `${qColumn('id')}::text AS "id", ${qColumn('state')} AS "state", ${qColumn('revision')}::text AS "revision"`

const scopeParameters = (scope: NormalizedScope): unknown[] => [
    scope.applicationId,
    scope.workspaceScope,
    scope.marketCode,
    scope.assetCode,
    scope.currencyCode
]

const scopePredicate = `
    ${qColumn('application_id')} = $1::uuid
    AND ${qColumn('workspace_scope')} = $2
    AND ${qColumn('market_code')} = $3
    AND ${qColumn('asset_code')} = $4
    AND ${qColumn('currency_code')} = $5`

/** Load the current persisted state; a missing book is represented by null for policy initialization. */
export async function loadRuntimeMarketBookState(
    executor: DbExecutor,
    scope: RuntimeMarketBookStateScope
): Promise<RuntimeMarketBookStateSnapshot | null> {
    const normalized = normalizeScope(scope)
    const rows = await executor.query<BookStateRow>(
        `SELECT ${stateProjection}
           FROM ${BOOK_STATES_TABLE}
          WHERE ${scopePredicate}
          LIMIT 2`,
        scopeParameters(normalized)
    )
    if (rows.length === 0) return null
    if (rows.length !== 1) throw storageFailure()
    return parseSnapshot(rows[0])
}

/**
 * Persist the next trusted-policy state iff the stored revision matches. The nested transaction stays
 * inside a caller transaction, so order, fill, event, and state writes can commit or roll back together.
 */
export async function compareAndSetRuntimeMarketBookState(
    executor: DbExecutor,
    input: CompareAndSetRuntimeMarketBookStateInput
): Promise<RuntimeMarketBookStateSnapshot | null> {
    const scope = normalizeScope(input.scope)
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || input.expectedRevision >= Number.MAX_SAFE_INTEGER) {
        throw invalidInput()
    }
    const nextRevision = input.expectedRevision + 1
    const stateJson = serializeNextState(input.nextState, input.expectedRevision)

    return executor.transaction(async (transaction) => {
        await lockBook(transaction, scope)
        const parameters = scopeParameters(scope)

        if (input.expectedRevision === 0) {
            const id = generateUuidV7()
            if (!isUuidV7(id)) throw storageFailure()
            const inserted = await transaction.query<BookStateRow>(
                `INSERT INTO ${BOOK_STATES_TABLE} (
                    ${qColumn('id')}, ${qColumn('application_id')}, ${qColumn('workspace_scope')},
                    ${qColumn('market_code')}, ${qColumn('asset_code')}, ${qColumn('currency_code')},
                    ${qColumn('state')}, ${qColumn('revision')}
                 ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::jsonb, $8::bigint)
                 ON CONFLICT (
                    ${qColumn('application_id')}, ${qColumn('workspace_scope')}, ${qColumn('market_code')},
                    ${qColumn('asset_code')}, ${qColumn('currency_code')}
                 ) DO NOTHING
                 RETURNING ${stateProjection}`,
                [id, ...parameters, stateJson, nextRevision]
            )
            if (inserted.length > 1) throw storageFailure()
            if (inserted[0]) return parseSnapshot(inserted[0])
        }

        const updated = await transaction.query<BookStateRow>(
            `UPDATE ${BOOK_STATES_TABLE}
                SET ${qColumn('state')} = $6::jsonb,
                    ${qColumn('revision')} = $7::bigint,
                    ${qColumn('updated_at')} = now()
              WHERE ${scopePredicate}
                AND ${qColumn('revision')} = $8::bigint
              RETURNING ${stateProjection}`,
            [...parameters, stateJson, nextRevision, input.expectedRevision]
        )
        if (updated.length === 0) return null
        if (updated.length !== 1) throw storageFailure()
        return parseSnapshot(updated[0])
    })
}
