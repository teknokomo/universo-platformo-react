import type { PlayCanvasEditorScenePayload, PlayCanvasSceneScriptBinding } from '@universo-react/types'
import { MetahubValidationError } from '../../shared/domainErrors'

export interface NativeSceneScriptBindingSeed {
    sceneEntityStableId: string
    scriptName: string
    attributeValues: Record<string, unknown>
    sortOrder: number
    enabled: boolean
    effectiveEnabled: boolean
}

export interface NativeSceneScriptBindings {
    managed: boolean
    bindings: NativeSceneScriptBindingSeed[]
}

export type DirectSceneScriptBindingPayload = Pick<
    PlayCanvasSceneScriptBinding,
    'sceneId' | 'sceneEntityStableId' | 'scriptName' | 'attributeValues' | 'sortOrder' | 'enabled'
>

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const invalidPayload = (details: Record<string, unknown>): never => {
    throw new MetahubValidationError('PlayCanvas editor scene script component is not supported', {
        messageCode: 'playcanvas.editor.scenePayloadUnsupported',
        ...details
    })
}

/**
 * Parses the tagged Editor v2.30.4 script component shape:
 * components.script.scripts.<scriptName> = { enabled, attributes }
 * components.script.order = string[].
 * A scene without any native script component is unmanaged and reconciles to
 * an empty binding set so removed native scripts cannot remain executable.
 */
export const parseNativeSceneScriptBindings = (payload: PlayCanvasEditorScenePayload, sceneId: string): NativeSceneScriptBindings => {
    if (!payload || !Array.isArray(payload.entities)) invalidPayload({ sceneId, reason: 'entitiesRequired' })

    const bindings: NativeSceneScriptBindingSeed[] = []
    const seenScripts = new Set<string>()
    const seenEntities = new Set<string>()
    let managed = false
    for (const entity of payload.entities) {
        if (!entity || typeof entity.id !== 'string' || !entity.id.trim() || entity.id.trim() !== entity.id || entity.id.length > 160) {
            invalidPayload({ sceneId, reason: 'sceneEntityIdInvalid' })
        }
        if (seenEntities.has(entity.id)) {
            throw new MetahubValidationError('PlayCanvas scene contains duplicate entity ids', {
                messageCode: 'playcanvas.editor.scenePayloadUnsupported',
                sceneId,
                entityId: entity.id,
                reason: 'duplicateSceneEntityId'
            })
        }
        seenEntities.add(entity.id)
        if (entity.enabled !== undefined && typeof entity.enabled !== 'boolean') {
            invalidPayload({ sceneId, entityId: entity.id, reason: 'entityEnabledInvalid' })
        }

        const components = entity.components
        if (components === undefined) continue
        if (!isRecord(components)) invalidPayload({ sceneId, entityId: entity.id, reason: 'componentsInvalid' })
        if (!Object.prototype.hasOwnProperty.call(components, 'script')) continue
        managed = true
        const scriptComponent = components.script
        if (!isRecord(scriptComponent)) invalidPayload({ entityId: entity.id })
        const component = scriptComponent as Record<string, unknown>
        if (component.enabled !== undefined && typeof component.enabled !== 'boolean') {
            invalidPayload({ sceneId, entityId: entity.id, reason: 'scriptComponentEnabledInvalid' })
        }

        const rawScriptsValue = component.scripts === undefined ? {} : component.scripts
        if (!isRecord(rawScriptsValue)) invalidPayload({ entityId: entity.id })
        const rawScripts = rawScriptsValue as Record<string, unknown>
        const rawOrder = component.order
        if (rawOrder !== undefined && (!Array.isArray(rawOrder) || rawOrder.some((entry) => typeof entry !== 'string'))) {
            invalidPayload({ entityId: entity.id })
        }

        const scriptNames = Object.keys(rawScripts)
        const order = (rawOrder as string[] | undefined) ?? scriptNames
        if (order.length !== scriptNames.length || new Set(order).size !== order.length) {
            invalidPayload({ entityId: entity.id, reason: 'scriptOrderMismatch' })
        }
        if (order.some((scriptName) => !Object.prototype.hasOwnProperty.call(rawScripts, scriptName))) {
            invalidPayload({ entityId: entity.id, reason: 'scriptOrderMismatch' })
        }

        for (const [sortOrder, scriptName] of order.entries()) {
            if (!scriptName.trim() || scriptName.length > 160 || scriptName.trim() !== scriptName) {
                invalidPayload({ sceneId, entityId: entity.id, scriptName, reason: 'scriptNameInvalid' })
            }
            if (seenScripts.has(scriptName)) {
                throw new MetahubValidationError('PlayCanvas scene contains duplicate script bindings', {
                    messageCode: 'playcanvas.runtime.duplicateScriptBinding',
                    sceneId,
                    scriptName
                })
            }
            seenScripts.add(scriptName)
            const script = rawScripts[scriptName]
            if (!isRecord(script)) invalidPayload({ entityId: entity.id, scriptName })
            const scriptRecord = script as Record<string, unknown>
            if (scriptRecord.enabled !== undefined && typeof scriptRecord.enabled !== 'boolean') {
                invalidPayload({ sceneId, entityId: entity.id, scriptName, reason: 'scriptEnabledInvalid' })
            }
            const attributesValue = scriptRecord.attributes === undefined ? {} : scriptRecord.attributes
            if (!isRecord(attributesValue)) invalidPayload({ entityId: entity.id, scriptName })
            const attributes = attributesValue as Record<string, unknown>
            const enabled = scriptRecord.enabled !== false
            bindings.push({
                sceneEntityStableId: entity.id,
                scriptName,
                attributeValues: attributes,
                sortOrder,
                enabled,
                effectiveEnabled: entity.enabled !== false && component.enabled !== false && enabled
            })
        }
    }

    return { managed, bindings }
}

/**
 * Applies a direct binding write to the canonical Editor scene payload. The
 * relational binding table is a derived projection and must never be the only
 * writer of executable script state.
 */
export const applyDirectSceneScriptBindingToPayload = (
    payload: PlayCanvasEditorScenePayload,
    input: DirectSceneScriptBindingPayload
): PlayCanvasEditorScenePayload => {
    parseNativeSceneScriptBindings(payload, input.sceneId)
    if (!payload.entities.some((entity) => entity.id === input.sceneEntityStableId)) {
        invalidPayload({ entityId: input.sceneEntityStableId, reason: 'sceneEntityMissing' })
    }

    const entities = payload.entities.map((entity) => {
        const components = entity.components ?? {}
        const hasScriptComponent = Object.prototype.hasOwnProperty.call(components, 'script')
        const scriptComponent = isRecord(components.script) ? components.script : {}
        const scripts = isRecord(scriptComponent.scripts) ? { ...scriptComponent.scripts } : {}
        const currentOrder = Array.isArray(scriptComponent.order) ? (scriptComponent.order as string[]) : Object.keys(scripts)
        const order = currentOrder.filter(
            (scriptName) => scriptName !== input.scriptName && Object.prototype.hasOwnProperty.call(scripts, scriptName)
        )
        delete scripts[input.scriptName]

        if (entity.id === input.sceneEntityStableId) {
            Object.defineProperty(scripts, input.scriptName, {
                value: {
                    enabled: input.enabled,
                    attributes: input.attributeValues
                },
                enumerable: true,
                configurable: true,
                writable: true
            })
            const insertAt = Math.min(Math.max(input.sortOrder, 0), order.length)
            order.splice(insertAt, 0, input.scriptName)
        }

        if (!hasScriptComponent && entity.id !== input.sceneEntityStableId) {
            return entity
        }

        return {
            ...entity,
            components: {
                ...components,
                script: {
                    ...scriptComponent,
                    scripts,
                    order
                }
            }
        }
    })

    const nextPayload = { ...payload, entities }
    const reconciled = parseNativeSceneScriptBindings(nextPayload, input.sceneId)
    const savedBinding = reconciled.bindings.find((binding) => binding.scriptName === input.scriptName)
    if (!savedBinding || savedBinding.sceneEntityStableId !== input.sceneEntityStableId || savedBinding.sortOrder !== input.sortOrder) {
        invalidPayload({ sceneId: input.sceneId, scriptName: input.scriptName, reason: 'scriptOrderMismatch' })
    }
    return nextPayload
}
