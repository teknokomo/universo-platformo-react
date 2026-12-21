import { qSchema } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import {
    getRuntimeOrganizationTreasuryBalance,
    lockRuntimeOrganizationTreasury,
    appendRuntimeOrganizationTreasuryMovement,
    RuntimeOrganizationTreasuryStoreError,
    type RuntimeOrganizationTreasuryScope
} from '../persistence/runtimeOrganizationTreasuryStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { readStringConstant, resolveEconomyConstants } from './runtimeEconomySupport'
import {
    appendRuntimeMmoommWalletMovement,
    lockRuntimeMmoommWallet,
    readRuntimeMmoommWalletBalanceUnits
} from './runtimeMmoommWalletLedger'
import { assertActiveMember, organizationFailure } from './runtimeMmoommOrganizationCommandSupport'
import { canonicalizeOrganizationUserId, loadOrganizationAggregate, type DomainStore } from './runtimeMmoommOrganizationData'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import type { MmoommOrganizationCommandName } from './runtimeMmoommOrganizationCommandContract'

type TreasuryCommandParams = Readonly<{
    executor: DbExecutor
    store: DomainStore
    context: MmoommRuntimeCommandContext
    operationId: string
    commandName: MmoommOrganizationCommandName
    payload: Record<string, unknown>
    nowMs: number
}>

const treasuryFailure = (error: unknown): never => {
    if (error instanceof UpdateFailure) throw error
    if (error instanceof RuntimeOrganizationTreasuryStoreError) {
        if (error.code === 'OVERDRAFT') organizationFailure('treasury_insufficient_funds', 409, 'TREASURY_INSUFFICIENT_FUNDS')
        if (error.code === 'BALANCE_OVERFLOW') organizationFailure('unavailable', 409, 'TREASURY_BALANCE_OVERFLOW')
        if (error.code === 'IDEMPOTENCY_CONFLICT') organizationFailure('conflict', 409, 'TREASURY_IDEMPOTENCY_CONFLICT')
    }
    return organizationFailure('unavailable', 503, 'TREASURY_UNAVAILABLE')
}

const resolveCurrencyCode = async (executor: DbExecutor, schemaName: string): Promise<string> => {
    const constants = await resolveEconomyConstants(executor, { schemaName, schemaIdent: qSchema(schemaName) })
    return readStringConstant(constants, 'CurrencyCode')
}

const buildTreasuryScope = (
    context: MmoommRuntimeCommandContext,
    organizationId: string,
    currencyCode: string
): RuntimeOrganizationTreasuryScope => ({
    applicationId: context.applicationId,
    workspaceId: context.workspaceId,
    organizationId,
    currencyCode
})

/** Execute member-funded organization treasury operations inside the authenticated runtime command transaction. */
export const executeOrganizationTreasuryCommand = async (params: TreasuryCommandParams): Promise<MmoommRuntimeCommandExecution | null> => {
    const { commandName, payload, context, executor, store, operationId, nowMs } = params
    if (
        commandName !== 'mmoomm.organization.treasury.snapshot' &&
        commandName !== 'mmoomm.organization.treasury.deposit' &&
        commandName !== 'mmoomm.organization.treasury.withdraw'
    ) {
        return null
    }

    const organizationId = typeof payload.organizationId === 'string' ? payload.organizationId : ''
    const actorId = canonicalizeOrganizationUserId(context.actorId)
    const currencyCode = await resolveCurrencyCode(executor, context.schemaName)
    const scope = buildTreasuryScope(context, organizationId, currencyCode)

    if (commandName === 'mmoomm.organization.treasury.snapshot') {
        const aggregate = await loadOrganizationAggregate(store, organizationId, true)
        const member = assertActiveMember(aggregate.snapshot, actorId)
        const treasuryBalance = await getRuntimeOrganizationTreasuryBalance(executor, scope)
        return {
            response: {
                organizationId,
                currencyCode,
                balanceMinorUnits: treasuryBalance ?? '0',
                canDeposit: true,
                canWithdraw: member.role === 'owner' || member.role === 'manager'
            }
        }
    }

    const amountMinorUnits = typeof payload.amountMinorUnits === 'number' ? payload.amountMinorUnits : NaN
    if (!Number.isSafeInteger(amountMinorUnits) || amountMinorUnits < 1) {
        organizationFailure('invalid_input', 400, 'TREASURY_AMOUNT_INVALID')
    }
    const isDeposit = commandName === 'mmoomm.organization.treasury.deposit'

    const walletContext = {
        executor,
        applicationId: context.applicationId,
        schemaName: context.schemaName,
        actorId,
        workspaceId: context.workspaceId
    }

    try {
        // Keep market and treasury mutations in the same wallet -> treasury -> organization order.
        await lockRuntimeMmoommWallet(walletContext, currencyCode)
        await lockRuntimeOrganizationTreasury(executor, scope)
        await store.lockAdvisory(`mmoomm-organization:${context.applicationId}:${context.workspaceId ?? 'global'}:${organizationId}`)
        const aggregate = await loadOrganizationAggregate(store, organizationId, true)
        const member = assertActiveMember(aggregate.snapshot, actorId)
        if (!isDeposit && member.role !== 'owner' && member.role !== 'manager') {
            organizationFailure('permission_denied', 403, 'TREASURY_WITHDRAW_PERMISSION_DENIED')
        }

        if (isDeposit) {
            const walletBalanceUnits = await readRuntimeMmoommWalletBalanceUnits(walletContext, currencyCode)
            if (walletBalanceUnits < amountMinorUnits)
                organizationFailure('treasury_insufficient_funds', 409, 'PLAYER_WALLET_INSUFFICIENT_FUNDS')
            await appendRuntimeMmoommWalletMovement(walletContext, {
                walletUserId: actorId,
                currencyCode,
                amountUnits: -amountMinorUnits,
                sourceObjectId: 'mmoomm:organization-treasury',
                sourceRowId: operationId,
                sourceLineId: 'treasury:member-deposit',
                occurredAtMs: nowMs
            })
            const movement = await appendRuntimeOrganizationTreasuryMovement(executor, {
                scope,
                operationId,
                actorUserId: actorId,
                kind: 'credit',
                amountMinorUnits: String(amountMinorUnits)
            })
            const playerBalanceAfter = await readRuntimeMmoommWalletBalanceUnits(walletContext, currencyCode)
            return {
                response: {
                    organizationId,
                    currencyCode,
                    movement: 'deposit',
                    amountMinorUnits: String(amountMinorUnits),
                    balanceMinorUnits: movement.balanceAfterMinorUnits,
                    playerWalletBalanceMinorUnits: String(playerBalanceAfter),
                    operationId
                }
            }
        }

        const treasuryBalance = await getRuntimeOrganizationTreasuryBalance(executor, scope)
        if (BigInt(treasuryBalance ?? '0') < BigInt(amountMinorUnits)) {
            organizationFailure('treasury_insufficient_funds', 409, 'TREASURY_INSUFFICIENT_FUNDS')
        }
        const movement = await appendRuntimeOrganizationTreasuryMovement(executor, {
            scope,
            operationId,
            actorUserId: actorId,
            kind: 'debit',
            amountMinorUnits: String(amountMinorUnits)
        })
        await appendRuntimeMmoommWalletMovement(walletContext, {
            walletUserId: actorId,
            currencyCode,
            amountUnits: amountMinorUnits,
            sourceObjectId: 'mmoomm:organization-treasury',
            sourceRowId: operationId,
            sourceLineId: 'treasury:member-withdrawal',
            occurredAtMs: nowMs
        })
        const playerBalanceAfter = await readRuntimeMmoommWalletBalanceUnits(walletContext, currencyCode)
        return {
            response: {
                organizationId,
                currencyCode,
                movement: 'withdrawal',
                amountMinorUnits: String(amountMinorUnits),
                balanceMinorUnits: movement.balanceAfterMinorUnits,
                playerWalletBalanceMinorUnits: String(playerBalanceAfter),
                operationId
            }
        }
    } catch (error) {
        return treasuryFailure(error)
    }
}
