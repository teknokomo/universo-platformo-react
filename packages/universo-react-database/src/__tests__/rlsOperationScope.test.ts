import { createRlsOperationScope, createTransactionOutcomeHookRegistry } from '../rlsOperationScope'

describe('createRlsOperationScope', () => {
    it('does not register transactions after admission closes', async () => {
        const scope = createRlsOperationScope()
        const operation = jest.fn(async () => undefined)

        scope.closeAdmission()
        const transaction = scope.runSerializedTransaction(operation)

        await expect(transaction.promise).rejects.toThrow('RLS transaction scope is closed')
        await expect(scope.closeAndDrain()).resolves.toEqual([])
        expect(operation).not.toHaveBeenCalled()
    })
})

describe('transaction outcome hook registry', () => {
    it('deduplicates keyed hooks across nested scopes and merges successful child hooks', async () => {
        const parent = createTransactionOutcomeHookRegistry()
        const child = createTransactionOutcomeHookRegistry(parent)
        const first = jest.fn()
        const duplicate = jest.fn()
        const nested = jest.fn()

        parent.register(first, 'asset:1')
        child.register(duplicate, 'asset:1')
        child.register(nested, 'asset:2')
        child.seal()
        child.mergeInto(parent)
        await parent.finalize({ status: 'committed' })

        expect(first).toHaveBeenCalledWith({ status: 'committed' })
        expect(duplicate).not.toHaveBeenCalled()
        expect(nested).toHaveBeenCalledWith({ status: 'committed' })
    })

    it('allows admitted child hooks to merge into a sealed request scope', async () => {
        const request = createTransactionOutcomeHookRegistry()
        const transaction = createTransactionOutcomeHookRegistry(request)
        const hook = jest.fn()

        transaction.register(hook)
        request.seal()
        transaction.seal()
        transaction.mergeInto(request)
        await request.finalize({ status: 'rolled_back' })

        expect(hook).toHaveBeenCalledWith({ status: 'rolled_back' })
    })

    it('attempts every hook and surfaces all finalization failures', async () => {
        const registry = createTransactionOutcomeHookRegistry()
        const firstFailure = new Error('first recovery failed')
        const secondFailure = new Error('second recovery failed')
        const first = jest.fn().mockRejectedValue(firstFailure)
        const second = jest.fn().mockRejectedValue(secondFailure)
        registry.register(first)
        registry.register(second)

        await expect(registry.finalize({ status: 'unknown' })).rejects.toMatchObject({
            name: 'DbTransactionOutcomeHookError',
            failures: [firstFailure, secondFailure]
        })
        expect(first).toHaveBeenCalledTimes(1)
        expect(second).toHaveBeenCalledTimes(1)
    })

    it('rejects new hooks once a scope is sealed', () => {
        const registry = createTransactionOutcomeHookRegistry()
        registry.seal()

        expect(() => registry.register(jest.fn())).toThrow('Transaction outcome hook scope is closed')
    })
})
