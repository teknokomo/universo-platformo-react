import { qColumn, qSchemaTable } from '@universo-react/database'
import { generateUuidV7, isUuidV7, isValidUuid, type DbExecutor } from '@universo-react/utils'
import { acquireAdvisoryXactLock } from '@universo-react/utils/database'

const ACCOUNTS_TABLE = qSchemaTable('applications', 'obj_runtime_organization_treasury_accounts')
const MOVEMENTS_TABLE = qSchemaTable('applications', 'obj_runtime_organization_treasury_movements')
const MAX_INT64 = BigInt('9223372036854775807')
const INTEGER_PATTERN = /^(0|[1-9][0-9]{0,18})$/u
const CURRENCY_PATTERN = /^[A-Z][A-Z0-9._-]{0,15}$/u

export interface RuntimeOrganizationTreasuryScope {
    applicationId: string
    workspaceId: string | null
    organizationId: string
    currencyCode: string
}

export interface RuntimeOrganizationTreasuryAccount {
    id: string
    balanceMinorUnits: string
}

export type RuntimeOrganizationTreasuryMovementKind = 'credit' | 'debit'

export interface AppendRuntimeOrganizationTreasuryMovementInput {
    scope: RuntimeOrganizationTreasuryScope
    operationId: string
    actorUserId: string
    kind: RuntimeOrganizationTreasuryMovementKind
    amountMinorUnits: string
}

export interface RuntimeOrganizationTreasuryMovement {
    id: string
    accountId: string
    operationId: string
    actorUserId: string
    kind: RuntimeOrganizationTreasuryMovementKind
    amountMinorUnits: string
    balanceAfterMinorUnits: string
    replayed: boolean
}

export type RuntimeOrganizationTreasuryStoreErrorCode =
    | 'INVALID_INPUT'
    | 'STORAGE_FAILURE'
    | 'OVERDRAFT'
    | 'BALANCE_OVERFLOW'
    | 'IDEMPOTENCY_CONFLICT'

export class RuntimeOrganizationTreasuryStoreError extends Error {
    constructor(readonly code: RuntimeOrganizationTreasuryStoreErrorCode) {
        super(code)
        this.name = 'RuntimeOrganizationTreasuryStoreError'
    }
}

interface NormalizedScope {
    applicationId: string
    workspaceScope: string
    organizationId: string
    currencyCode: string
}

interface AccountRow {
    id: unknown
    balanceMinorUnits: unknown
}

interface MovementRow {
    id: unknown
    accountId: unknown
    applicationId: unknown
    workspaceScope: unknown
    organizationId: unknown
    currencyCode: unknown
    operationId: unknown
    actorUserId: unknown
    kind: unknown
    amountMinorUnits: unknown
    balanceAfterMinorUnits: unknown
}

interface ParsedMovementRow {
    id: string
    accountId: string
    applicationId: string
    workspaceScope: string
    organizationId: string
    currencyCode: string
    operationId: string
    actorUserId: string
    kind: RuntimeOrganizationTreasuryMovementKind
    amountMinorUnits: string
    balanceAfterMinorUnits: string
}

const invalidInput = (): RuntimeOrganizationTreasuryStoreError => new RuntimeOrganizationTreasuryStoreError('INVALID_INPUT')
const storageFailure = (): RuntimeOrganizationTreasuryStoreError => new RuntimeOrganizationTreasuryStoreError('STORAGE_FAILURE')

const normalizeScope = (scope: RuntimeOrganizationTreasuryScope): NormalizedScope => {
    if (
        !scope ||
        !isUuidV7(scope.applicationId) ||
        (scope.workspaceId !== null && !isUuidV7(scope.workspaceId)) ||
        !isUuidV7(scope.organizationId) ||
        typeof scope.currencyCode !== 'string' ||
        !CURRENCY_PATTERN.test(scope.currencyCode)
    ) {
        throw invalidInput()
    }

    return {
        applicationId: scope.applicationId.toLowerCase(),
        workspaceScope: scope.workspaceId?.toLowerCase() ?? 'global',
        organizationId: scope.organizationId.toLowerCase(),
        currencyCode: scope.currencyCode
    }
}

const parseInt64 = (value: unknown, allowZero: boolean): string => {
    const text = typeof value === 'string' ? value : typeof value === 'bigint' ? value.toString() : ''
    if (!INTEGER_PATTERN.test(text)) throw storageFailure()
    const integer = BigInt(text)
    if (integer > MAX_INT64 || (!allowZero && integer === BigInt(0))) throw storageFailure()
    return text
}

const parseAccount = (row: AccountRow): RuntimeOrganizationTreasuryAccount => {
    if (typeof row.id !== 'string' || !isUuidV7(row.id)) throw storageFailure()
    return { id: row.id.toLowerCase(), balanceMinorUnits: parseInt64(row.balanceMinorUnits, true) }
}

const accountProjection = `${qColumn('id')}::text AS "id", ${qColumn('balance_minor_units')}::text AS "balanceMinorUnits"`

const acquireTreasuryLock = async (executor: DbExecutor, scope: NormalizedScope): Promise<void> => {
    await acquireAdvisoryXactLock(
        executor,
        JSON.stringify([
            'runtime-organization-treasury',
            scope.applicationId,
            scope.workspaceScope,
            scope.organizationId,
            scope.currencyCode
        ])
    )
}

const selectAccountForUpdate = async (executor: DbExecutor, scope: NormalizedScope): Promise<RuntimeOrganizationTreasuryAccount> => {
    const rows = await executor.query<AccountRow>(
        `SELECT ${accountProjection}
           FROM ${ACCOUNTS_TABLE}
          WHERE ${qColumn('application_id')} = $1::uuid
            AND ${qColumn('workspace_scope')} = $2
            AND ${qColumn('organization_id')} = $3::uuid
            AND ${qColumn('currency_code')} = $4
          FOR UPDATE`,
        [scope.applicationId, scope.workspaceScope, scope.organizationId, scope.currencyCode]
    )
    if (rows.length !== 1) throw storageFailure()
    return parseAccount(rows[0])
}

const ensureAccountInTransaction = async (executor: DbExecutor, scope: NormalizedScope): Promise<RuntimeOrganizationTreasuryAccount> => {
    await acquireTreasuryLock(executor, scope)
    const id = generateUuidV7()
    if (!isUuidV7(id)) throw storageFailure()

    await executor.query(
        `INSERT INTO ${ACCOUNTS_TABLE} (
            ${qColumn('id')}, ${qColumn('application_id')}, ${qColumn('workspace_scope')},
            ${qColumn('organization_id')}, ${qColumn('currency_code')}, ${qColumn('balance_minor_units')}
         ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, 0)
         ON CONFLICT (
            ${qColumn('application_id')}, ${qColumn('workspace_scope')}, ${qColumn('organization_id')}, ${qColumn('currency_code')}
         ) DO NOTHING`,
        [id, scope.applicationId, scope.workspaceScope, scope.organizationId, scope.currencyCode]
    )

    return selectAccountForUpdate(executor, scope)
}

const movementProjection = `
    ${qColumn('id')}::text AS "id",
    ${qColumn('account_id')}::text AS "accountId",
    ${qColumn('application_id')}::text AS "applicationId",
    ${qColumn('workspace_scope')} AS "workspaceScope",
    ${qColumn('organization_id')}::text AS "organizationId",
    ${qColumn('currency_code')} AS "currencyCode",
    ${qColumn('operation_id')}::text AS "operationId",
    ${qColumn('actor_user_id')}::text AS "actorUserId",
    ${qColumn('kind')} AS "kind",
    ${qColumn('amount_minor_units')}::text AS "amountMinorUnits",
    ${qColumn('balance_after_minor_units')}::text AS "balanceAfterMinorUnits"`

const parseMovement = (row: MovementRow): ParsedMovementRow => {
    if (
        typeof row.id !== 'string' ||
        !isUuidV7(row.id) ||
        typeof row.accountId !== 'string' ||
        !isUuidV7(row.accountId) ||
        typeof row.applicationId !== 'string' ||
        !isUuidV7(row.applicationId) ||
        typeof row.organizationId !== 'string' ||
        !isUuidV7(row.organizationId) ||
        typeof row.operationId !== 'string' ||
        !isUuidV7(row.operationId) ||
        typeof row.actorUserId !== 'string' ||
        !isValidUuid(row.actorUserId) ||
        typeof row.workspaceScope !== 'string' ||
        (row.workspaceScope !== 'global' && !isUuidV7(row.workspaceScope)) ||
        typeof row.currencyCode !== 'string' ||
        !CURRENCY_PATTERN.test(row.currencyCode) ||
        (row.kind !== 'credit' && row.kind !== 'debit')
    ) {
        throw storageFailure()
    }
    return {
        id: row.id.toLowerCase(),
        accountId: row.accountId.toLowerCase(),
        applicationId: row.applicationId.toLowerCase(),
        workspaceScope: row.workspaceScope,
        organizationId: row.organizationId.toLowerCase(),
        currencyCode: row.currencyCode,
        operationId: row.operationId.toLowerCase(),
        actorUserId: row.actorUserId.toLowerCase(),
        kind: row.kind,
        amountMinorUnits: parseInt64(row.amountMinorUnits, false),
        balanceAfterMinorUnits: parseInt64(row.balanceAfterMinorUnits, true)
    }
}

const projectMovement = (movement: ParsedMovementRow, replayed: boolean): RuntimeOrganizationTreasuryMovement => {
    return {
        id: movement.id,
        accountId: movement.accountId,
        operationId: movement.operationId,
        actorUserId: movement.actorUserId,
        kind: movement.kind,
        amountMinorUnits: movement.amountMinorUnits,
        balanceAfterMinorUnits: movement.balanceAfterMinorUnits,
        replayed
    }
}

const assertMovementReplayMatches = (
    existing: MovementRow,
    input: AppendRuntimeOrganizationTreasuryMovementInput,
    scope: NormalizedScope,
    accountId: string,
    amountMinorUnits: string
): RuntimeOrganizationTreasuryMovement => {
    const movement = parseMovement(existing)
    if (
        movement.applicationId.toLowerCase() !== scope.applicationId ||
        movement.workspaceScope !== scope.workspaceScope ||
        movement.organizationId.toLowerCase() !== scope.organizationId ||
        movement.currencyCode !== scope.currencyCode ||
        movement.accountId.toLowerCase() !== accountId ||
        movement.actorUserId.toLowerCase() !== input.actorUserId.toLowerCase() ||
        movement.kind !== input.kind ||
        movement.amountMinorUnits !== amountMinorUnits
    ) {
        throw new RuntimeOrganizationTreasuryStoreError('IDEMPOTENCY_CONFLICT')
    }
    return projectMovement(movement, true)
}

/** Acquire this scope's advisory lock on the caller's active transaction executor. */
export async function lockRuntimeOrganizationTreasury(executor: DbExecutor, scope: RuntimeOrganizationTreasuryScope): Promise<void> {
    await acquireTreasuryLock(executor, normalizeScope(scope))
}

/** Create a zero-balance account if needed and return it while its row remains locked until transaction end. */
export async function ensureRuntimeOrganizationTreasuryAccount(
    executor: DbExecutor,
    scope: RuntimeOrganizationTreasuryScope
): Promise<RuntimeOrganizationTreasuryAccount> {
    const normalized = normalizeScope(scope)
    return executor.transaction((transaction) => ensureAccountInTransaction(transaction, normalized))
}

/** Return the persisted minor-unit balance, or null when the scoped account has not been created. */
export async function getRuntimeOrganizationTreasuryBalance(
    executor: DbExecutor,
    scope: RuntimeOrganizationTreasuryScope
): Promise<string | null> {
    const normalized = normalizeScope(scope)
    const rows = await executor.query<{ balanceMinorUnits: unknown }>(
        `SELECT ${qColumn('balance_minor_units')}::text AS "balanceMinorUnits"
           FROM ${ACCOUNTS_TABLE}
          WHERE ${qColumn('application_id')} = $1::uuid
            AND ${qColumn('workspace_scope')} = $2
            AND ${qColumn('organization_id')} = $3::uuid
            AND ${qColumn('currency_code')} = $4
          LIMIT 2`,
        [normalized.applicationId, normalized.workspaceScope, normalized.organizationId, normalized.currencyCode]
    )
    if (rows.length === 0) return null
    if (rows.length !== 1) throw storageFailure()
    return parseInt64(rows[0].balanceMinorUnits, true)
}

/** Append one immutable movement and apply its balance delta in the same transaction. */
export async function appendRuntimeOrganizationTreasuryMovement(
    executor: DbExecutor,
    input: AppendRuntimeOrganizationTreasuryMovementInput
): Promise<RuntimeOrganizationTreasuryMovement> {
    const scope = normalizeScope(input.scope)
    if (
        !isUuidV7(input.operationId) ||
        !isValidUuid(input.actorUserId) ||
        (input.kind !== 'credit' && input.kind !== 'debit') ||
        typeof input.amountMinorUnits !== 'string' ||
        !INTEGER_PATTERN.test(input.amountMinorUnits) ||
        input.amountMinorUnits === '0' ||
        BigInt(input.amountMinorUnits) > MAX_INT64
    ) {
        throw invalidInput()
    }

    const operationId = input.operationId.toLowerCase()
    const actorUserId = input.actorUserId.toLowerCase()
    const amountMinorUnits = input.amountMinorUnits
    const amount = BigInt(amountMinorUnits)

    return executor.transaction(async (transaction) => {
        const account = await ensureAccountInTransaction(transaction, scope)
        await acquireAdvisoryXactLock(
            transaction,
            JSON.stringify(['runtime-organization-treasury-operation', scope.applicationId, operationId])
        )

        const existingRows = await transaction.query<MovementRow>(
            `SELECT ${movementProjection}
               FROM ${MOVEMENTS_TABLE}
              WHERE ${qColumn('application_id')} = $1::uuid
                AND ${qColumn('operation_id')} = $2::uuid
              LIMIT 1`,
            [scope.applicationId, operationId]
        )
        if (existingRows.length > 1) throw storageFailure()
        if (existingRows[0]) {
            return assertMovementReplayMatches(existingRows[0], { ...input, operationId, actorUserId }, scope, account.id, amountMinorUnits)
        }

        const currentBalance = BigInt(account.balanceMinorUnits)
        if (input.kind === 'debit' && amount > currentBalance) {
            throw new RuntimeOrganizationTreasuryStoreError('OVERDRAFT')
        }
        if (input.kind === 'credit' && currentBalance > MAX_INT64 - amount) {
            throw new RuntimeOrganizationTreasuryStoreError('BALANCE_OVERFLOW')
        }
        const nextBalance = input.kind === 'credit' ? currentBalance + amount : currentBalance - amount
        const nextBalanceText = nextBalance.toString()

        const updatedRows = await transaction.query<{ balanceMinorUnits: unknown }>(
            `UPDATE ${ACCOUNTS_TABLE}
                SET ${qColumn('balance_minor_units')} = $6::bigint,
                    ${qColumn('updated_at')} = now()
              WHERE ${qColumn('id')} = $1::uuid
                AND ${qColumn('application_id')} = $2::uuid
                AND ${qColumn('workspace_scope')} = $3
                AND ${qColumn('organization_id')} = $4::uuid
                AND ${qColumn('currency_code')} = $5
                AND ${qColumn('balance_minor_units')} = $7::bigint
              RETURNING ${qColumn('balance_minor_units')}::text AS "balanceMinorUnits"`,
            [
                account.id,
                scope.applicationId,
                scope.workspaceScope,
                scope.organizationId,
                scope.currencyCode,
                nextBalanceText,
                account.balanceMinorUnits
            ]
        )
        if (updatedRows.length !== 1 || parseInt64(updatedRows[0].balanceMinorUnits, true) !== nextBalanceText) throw storageFailure()

        const movementId = generateUuidV7()
        if (!isUuidV7(movementId)) throw storageFailure()
        const insertedRows = await transaction.query<MovementRow>(
            `INSERT INTO ${MOVEMENTS_TABLE} (
                ${qColumn('id')}, ${qColumn('account_id')}, ${qColumn('application_id')}, ${qColumn('workspace_scope')},
                ${qColumn('organization_id')}, ${qColumn('currency_code')}, ${qColumn('operation_id')},
                ${qColumn('actor_user_id')}, ${qColumn('kind')}, ${qColumn('amount_minor_units')}, ${qColumn('balance_after_minor_units')}
             ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6, $7::uuid, $8::uuid, $9, $10::bigint, $11::bigint)
             RETURNING ${movementProjection}`,
            [
                movementId,
                account.id,
                scope.applicationId,
                scope.workspaceScope,
                scope.organizationId,
                scope.currencyCode,
                operationId,
                actorUserId,
                input.kind,
                amountMinorUnits,
                nextBalanceText
            ]
        )
        if (insertedRows.length !== 1) throw storageFailure()
        return projectMovement(parseMovement(insertedRows[0]), false)
    })
}
