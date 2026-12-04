import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { OperationBehaviorDefinition } from '../mmoomm-shadow/types'
import { operationBehaviorMatchesPlan } from './operationBehaviorContract.ts'

const behavior: OperationBehaviorDefinition = {
    objectCodename: 'Operation',
    mode: 'transactional',
    postingMode: 'manual',
    moduleCodename: 'mmoomm-economy-posting-module',
    targetLedgers: ['WalletLedger', 'InventoryLedger'],
    lifecycleStates: [
        { codename: 'Draft', isInitial: true },
        { codename: 'Posted', isInitial: false },
        { codename: 'Voided', isInitial: false }
    ],
    recordNumberPrefix: 'OP-',
    effectiveDateFieldCodename: 'OccurredAt',
    immutability: 'posted'
}

const persisted = () => ({
    mode: 'transactional',
    immutability: 'posted',
    posting: { mode: 'manual', targetLedgers: ['WalletLedger', 'InventoryLedger'], moduleCodename: 'mmoomm-economy-posting-module' },
    lifecycle: {
        enabled: true,
        states: [{ codename: 'Draft', isInitial: true }, { codename: 'Posted' }, { codename: 'Voided' }]
    },
    numbering: { enabled: true, prefix: 'OP-' },
    effectiveDate: { enabled: true, fieldCodename: 'OccurredAt' }
})

describe('Operation recordBehavior contract', () => {
    it('accepts UI-normalized absent false lifecycle flags', () => {
        assert.equal(operationBehaviorMatchesPlan(persisted(), behavior), true)
    })

    it('rejects drift in every planned business value', () => {
        const mutations = [
            (value: ReturnType<typeof persisted>) => (value.mode = 'single'),
            (value: ReturnType<typeof persisted>) => (value.posting.mode = 'automatic'),
            (value: ReturnType<typeof persisted>) => value.posting.targetLedgers.reverse(),
            (value: ReturnType<typeof persisted>) => (value.lifecycle.states[1] = { codename: 'Other' }),
            (value: ReturnType<typeof persisted>) => (value.numbering.prefix = 'WRONG'),
            (value: ReturnType<typeof persisted>) => (value.effectiveDate.fieldCodename = 'Other'),
            (value: ReturnType<typeof persisted>) => (value.immutability = 'mutable')
        ]
        for (const mutate of mutations) {
            const value = persisted()
            mutate(value)
            assert.equal(operationBehaviorMatchesPlan(value, behavior), false)
        }
    })
})
