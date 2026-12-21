import {
    appendRuntimeOrganizationTreasuryMovement,
    ensureRuntimeOrganizationTreasuryAccount,
    getRuntimeOrganizationTreasuryBalance,
    lockRuntimeOrganizationTreasury
} from '../../persistence/runtimeOrganizationTreasuryStore'
import { createMockDbExecutor } from '../utils/dbMocks'

const applicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const organizationId = '019ccefc-2f7b-7b36-82f4-85cdb1312269'
const actorUserId = '550e8400-e29b-41d4-a716-446655440000'
const operationId = '019ccefc-2f7b-7b36-82f4-85cdb131226b'
const accountId = '019ccefc-2f7b-7b36-82f4-85cdb131226c'
const movementId = '019ccefc-2f7b-7b36-82f4-85cdb131226d'

const scope = {
    applicationId,
    workspaceId: null,
    organizationId,
    currencyCode: 'CREDITS'
}

const existingMovement = {
    id: movementId,
    accountId,
    applicationId,
    workspaceScope: 'global',
    organizationId,
    currencyCode: 'CREDITS',
    operationId,
    actorUserId,
    kind: 'debit',
    amountMinorUnits: '25',
    balanceAfterMinorUnits: '75'
}

const configureAppendExecutor = (
    txExecutor: ReturnType<typeof createMockDbExecutor>['txExecutor'],
    options: { balance: string; existing?: typeof existingMovement | null }
): void => {
    txExecutor.query.mockImplementation(async (sql: string, parameters?: unknown[]) => {
        if (sql.includes('pg_advisory_xact_lock')) return []
        if (sql.includes('INSERT INTO "applications"."obj_runtime_organization_treasury_accounts"')) return []
        if (sql.includes('FROM "applications"."obj_runtime_organization_treasury_accounts"') && sql.includes('FOR UPDATE')) {
            return [{ id: accountId, balanceMinorUnits: options.balance }]
        }
        if (sql.includes('FROM "applications"."obj_runtime_organization_treasury_movements"')) {
            return options.existing ? [options.existing] : []
        }
        if (sql.startsWith('UPDATE "applications"."obj_runtime_organization_treasury_accounts"')) {
            return [{ balanceMinorUnits: parameters?.[5] }]
        }
        if (sql.includes('INSERT INTO "applications"."obj_runtime_organization_treasury_movements"')) {
            return [
                {
                    id: parameters?.[0],
                    accountId: parameters?.[1],
                    applicationId: parameters?.[2],
                    workspaceScope: parameters?.[3],
                    organizationId: parameters?.[4],
                    currencyCode: parameters?.[5],
                    operationId: parameters?.[6],
                    actorUserId: parameters?.[7],
                    kind: parameters?.[8],
                    amountMinorUnits: parameters?.[9],
                    balanceAfterMinorUnits: parameters?.[10]
                }
            ]
        }
        throw new Error(`Unexpected treasury test query: ${sql}`)
    })
}

describe('runtime organization treasury store', () => {
    it('uses a bound transaction-scoped lock key for one app/workspace/org/currency account', async () => {
        const { executor } = createMockDbExecutor()

        await lockRuntimeOrganizationTreasury(executor, scope)

        expect(executor.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [
            JSON.stringify(['runtime-organization-treasury', applicationId, 'global', organizationId, 'CREDITS'])
        ])
        await expect(
            lockRuntimeOrganizationTreasury(executor, { ...scope, organizationId: '550e8400-e29b-41d4-a716-446655440000' })
        ).rejects.toMatchObject({
            code: 'INVALID_INPUT'
        })
    })

    it('creates a scoped account with a zero balance and returns its locked row', async () => {
        const { executor, txExecutor } = createMockDbExecutor()
        txExecutor.query.mockImplementation(async (sql: string, parameters?: unknown[]) => {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.includes('INSERT INTO "applications"."obj_runtime_organization_treasury_accounts"')) {
                expect(parameters?.[1]).toBe(applicationId)
                expect(parameters?.[2]).toBe('global')
                expect(parameters?.[3]).toBe(organizationId)
                expect(parameters?.[4]).toBe('CREDITS')
                expect(sql).toContain('VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, 0)')
                return []
            }
            if (sql.includes('FOR UPDATE')) return [{ id: accountId, balanceMinorUnits: '0' }]
            throw new Error(`Unexpected treasury test query: ${sql}`)
        })

        await expect(ensureRuntimeOrganizationTreasuryAccount(executor, scope)).resolves.toEqual({ id: accountId, balanceMinorUnits: '0' })
        expect(executor.transaction).toHaveBeenCalledTimes(1)
    })

    it('reads an existing balance as an exact integer string and returns null for a missing account', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([{ balanceMinorUnits: '9007199254740993' }]).mockResolvedValueOnce([])

        await expect(getRuntimeOrganizationTreasuryBalance(executor, scope)).resolves.toBe('9007199254740993')
        await expect(getRuntimeOrganizationTreasuryBalance(executor, scope)).resolves.toBeNull()
    })

    it('atomically debits and appends one UUID v7 movement with quoted SQL identifiers', async () => {
        const { executor, txExecutor } = createMockDbExecutor()
        configureAppendExecutor(txExecutor, { balance: '100' })

        await expect(
            appendRuntimeOrganizationTreasuryMovement(executor, {
                scope,
                operationId,
                actorUserId,
                kind: 'debit',
                amountMinorUnits: '25'
            })
        ).resolves.toMatchObject({
            id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu),
            accountId,
            operationId,
            actorUserId,
            kind: 'debit',
            amountMinorUnits: '25',
            balanceAfterMinorUnits: '75',
            replayed: false
        })

        const updateCall = txExecutor.query.mock.calls.find(([sql]) =>
            sql.startsWith('UPDATE "applications"."obj_runtime_organization_treasury_accounts"')
        )
        const insertCall = txExecutor.query.mock.calls.find(([sql]) =>
            sql.includes('INSERT INTO "applications"."obj_runtime_organization_treasury_movements"')
        )
        expect(updateCall?.[0]).toContain('"balance_minor_units" = $6::bigint')
        expect(insertCall?.[0]).toContain('"operation_id"')
        expect(insertCall?.[0]).not.toContain(operationId)
        expect(insertCall?.[1]).toEqual(expect.arrayContaining([operationId, actorUserId, 'debit', '25', '75']))
        expect(executor.transaction).toHaveBeenCalledTimes(1)
    })

    it('replays an identical operation without applying the balance delta twice', async () => {
        const { executor, txExecutor } = createMockDbExecutor()
        configureAppendExecutor(txExecutor, { balance: '75', existing: existingMovement })

        await expect(
            appendRuntimeOrganizationTreasuryMovement(executor, {
                scope,
                operationId,
                actorUserId,
                kind: 'debit',
                amountMinorUnits: '25'
            })
        ).resolves.toMatchObject({ id: movementId, balanceAfterMinorUnits: '75', replayed: true })

        expect(
            txExecutor.query.mock.calls.some(([sql]) =>
                sql.startsWith('UPDATE "applications"."obj_runtime_organization_treasury_accounts"')
            )
        ).toBe(false)
        expect(
            txExecutor.query.mock.calls.some(([sql]) =>
                sql.includes('INSERT INTO "applications"."obj_runtime_organization_treasury_movements"')
            )
        ).toBe(false)
    })

    it('credits an existing zero-balance account through an explicit movement', async () => {
        const { executor, txExecutor } = createMockDbExecutor()
        configureAppendExecutor(txExecutor, { balance: '0' })

        await expect(
            appendRuntimeOrganizationTreasuryMovement(executor, {
                scope,
                operationId,
                actorUserId,
                kind: 'credit',
                amountMinorUnits: '25'
            })
        ).resolves.toMatchObject({ kind: 'credit', amountMinorUnits: '25', balanceAfterMinorUnits: '25', replayed: false })
    })

    it('rejects reused operation IDs with different payloads and rejects overdraft before writes', async () => {
        const replayExecutor = createMockDbExecutor()
        configureAppendExecutor(replayExecutor.txExecutor, { balance: '75', existing: existingMovement })
        await expect(
            appendRuntimeOrganizationTreasuryMovement(replayExecutor.executor, {
                scope,
                operationId,
                actorUserId,
                kind: 'credit',
                amountMinorUnits: '25'
            })
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
        expect(
            replayExecutor.txExecutor.query.mock.calls.some(([sql]) =>
                sql.startsWith('UPDATE "applications"."obj_runtime_organization_treasury_accounts"')
            )
        ).toBe(false)

        const overdraftExecutor = createMockDbExecutor()
        configureAppendExecutor(overdraftExecutor.txExecutor, { balance: '10' })
        await expect(
            appendRuntimeOrganizationTreasuryMovement(overdraftExecutor.executor, {
                scope,
                operationId,
                actorUserId,
                kind: 'debit',
                amountMinorUnits: '11'
            })
        ).rejects.toMatchObject({ code: 'OVERDRAFT' })
        expect(
            overdraftExecutor.txExecutor.query.mock.calls.some(([sql]) =>
                sql.startsWith('UPDATE "applications"."obj_runtime_organization_treasury_accounts"')
            )
        ).toBe(false)
    })
})
