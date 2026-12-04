import type { OperationBehaviorDefinition } from '../mmoomm-shadow/types'

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export const operationBehaviorMatchesPlan = (value: unknown, behavior: OperationBehaviorDefinition): boolean => {
    if (!isRecord(value)) return false
    const posting = isRecord(value.posting) ? value.posting : undefined
    const lifecycle = isRecord(value.lifecycle) ? value.lifecycle : undefined
    const numbering = isRecord(value.numbering) ? value.numbering : undefined
    const effectiveDate = isRecord(value.effectiveDate) ? value.effectiveDate : undefined
    const targetLedgers = Array.isArray(posting?.targetLedgers) ? posting.targetLedgers : []
    const states = Array.isArray(lifecycle?.states) ? lifecycle.states : []
    return (
        value.mode === behavior.mode &&
        value.immutability === behavior.immutability &&
        posting?.mode === behavior.postingMode &&
        posting?.moduleCodename === behavior.moduleCodename &&
        JSON.stringify(targetLedgers) === JSON.stringify(behavior.targetLedgers) &&
        lifecycle?.enabled === true &&
        states.length === behavior.lifecycleStates.length &&
        behavior.lifecycleStates.every((state, index) => {
            const persisted = states[index]
            return isRecord(persisted) && persisted.codename === state.codename && (persisted.isInitial ?? false) === state.isInitial
        }) &&
        numbering?.enabled === true &&
        numbering.prefix === behavior.recordNumberPrefix &&
        effectiveDate?.enabled === true &&
        effectiveDate.fieldCodename === behavior.effectiveDateFieldCodename
    )
}
