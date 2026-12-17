import { isDeepStrictEqual } from 'node:util'

export type MmoommNativeSceneScriptBinding = {
    sceneEntityStableId: string
    scriptName: string
    attributeValues: Record<string, unknown>
    sortOrder: number
    enabled: boolean
}

export type MmoommNativeScenePayload = {
    entities?: unknown
} & Record<string, unknown>

type SceneEntity = {
    id?: unknown
    components?: unknown
} & Record<string, unknown>

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
    if (!isRecord(value)) {
        throw new Error(`${label} must be an object`)
    }
    return value
}

const requireSceneEntities = (payload: unknown): SceneEntity[] => {
    const record = requireRecord(payload, 'MMOOMM PlayCanvas scene payload')
    if (!Array.isArray(record.entities)) {
        throw new Error('MMOOMM PlayCanvas scene payload must include entities')
    }
    return record.entities.map((entity, index) => requireRecord(entity, `MMOOMM PlayCanvas scene entity ${index}`)) as SceneEntity[]
}

/**
 * Reads the same tagged Editor v2.30.4 shape as parseNativeSceneScriptBindings:
 * components.script.scripts.<scriptName> = { enabled, attributes } and
 * components.script.order = string[]. Binding sort order is local to the
 * entity's script component, matching the ordering contract PlayCanvas Editor
 * preserves when it normalizes or reorders scene entities. Binding enabled
 * state includes the entity, script component, and individual script flags.
 */
export const readMmoommNativeSceneScriptBindings = (payload: MmoommNativeScenePayload): MmoommNativeSceneScriptBinding[] => {
    const bindings: MmoommNativeSceneScriptBinding[] = []
    const seenScripts = new Set<string>()

    for (const [entityIndex, entity] of requireSceneEntities(payload).entries()) {
        if (typeof entity.id !== 'string' || entity.id.length === 0) {
            throw new Error(`MMOOMM PlayCanvas scene entity ${entityIndex} must include a stable id`)
        }
        const components = requireRecord(entity.components ?? {}, `MMOOMM PlayCanvas scene entity ${entity.id} components`)
        if (!Object.prototype.hasOwnProperty.call(components, 'script')) continue

        const scriptComponent = requireRecord(components.script, `MMOOMM PlayCanvas scene entity ${entity.id} script component`)
        const scripts = requireRecord(scriptComponent.scripts ?? {}, `MMOOMM PlayCanvas scene entity ${entity.id} scripts`)
        const scriptNames = Object.keys(scripts)
        const rawOrder = scriptComponent.order ?? scriptNames
        if (!Array.isArray(rawOrder) || rawOrder.some((entry) => typeof entry !== 'string')) {
            throw new Error(`MMOOMM PlayCanvas scene entity ${entity.id} script order must contain script names`)
        }
        const order = rawOrder as string[]
        if (order.length !== scriptNames.length || new Set(order).size !== order.length) {
            throw new Error(`MMOOMM PlayCanvas scene entity ${entity.id} script order must match its scripts exactly once`)
        }
        if (order.some((scriptName) => !Object.prototype.hasOwnProperty.call(scripts, scriptName))) {
            throw new Error(`MMOOMM PlayCanvas scene entity ${entity.id} script order references a missing script`)
        }

        for (const [sortOrder, scriptName] of order.entries()) {
            if (seenScripts.has(scriptName)) {
                throw new Error(`MMOOMM PlayCanvas scene contains duplicate script binding ${scriptName}`)
            }
            seenScripts.add(scriptName)
            const script = requireRecord(scripts[scriptName], `MMOOMM PlayCanvas script ${scriptName}`)
            const attributes = requireRecord(script.attributes ?? {}, `MMOOMM PlayCanvas script ${scriptName} attributes`)
            bindings.push({
                sceneEntityStableId: entity.id,
                scriptName,
                attributeValues: attributes,
                sortOrder,
                enabled: entity.enabled !== false && scriptComponent.enabled !== false && script.enabled !== false
            })
        }
    }

    return bindings
}

/** Fails when native scene bindings diverge from the canonical shadow projection. */
export const assertMmoommNativeSceneScriptBindings = (
    payload: MmoommNativeScenePayload,
    expectedBindings: readonly MmoommNativeSceneScriptBinding[]
): void => {
    const actualBindings = readMmoommNativeSceneScriptBindings(payload)
    if (actualBindings.length !== expectedBindings.length) {
        throw new Error(
            `MMOOMM native scene script binding count mismatch: expected ${expectedBindings.length}, received ${actualBindings.length}`
        )
    }
    for (const expected of expectedBindings) {
        const actual = actualBindings.find((binding) => binding.scriptName === expected.scriptName)
        if (!actual || !isDeepStrictEqual(actual, expected)) {
            throw new Error(`MMOOMM native scene script binding does not match the canonical shadow binding: ${expected.scriptName}`)
        }
    }
}

/** Returns whether any entity opts the scene into native binding reconciliation. */
export const hasMmoommNativeSceneScriptComponent = (payload: MmoommNativeScenePayload): boolean =>
    requireSceneEntities(payload).some((entity, index) => {
        const components = requireRecord(entity.components ?? {}, `MMOOMM PlayCanvas scene entity ${index} components`)
        return Object.prototype.hasOwnProperty.call(components, 'script')
    })

/** Keeps script-free MMOOMM projects outside native binding reconciliation. */
export const assertMmoommSceneHasNoNativeScriptBindings = (payload: MmoommNativeScenePayload): void => {
    if (hasMmoommNativeSceneScriptComponent(payload)) {
        throw new Error('MMOOMM Visual Linkup Lab scene must remain unmanaged by native script components')
    }
}
