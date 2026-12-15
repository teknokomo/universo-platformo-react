import { expect } from '../../fixtures/test'
import { apiGet } from './shared'
import type { ApiContext } from './shared'
import { assertMmoommNativeSceneScriptBindings } from './mmoommNativeSceneScriptBindings'
import type { MmoommNativeSceneScriptBinding } from './mmoommNativeSceneScriptBindings'

export type MmoommShadowScriptAsset = {
    id: string
    scriptName: string
}

type ProjectionBinding = Record<string, unknown> & {
    sceneId?: unknown
    scriptAssetId?: unknown
    scriptName?: unknown
    sceneEntityStableId?: unknown
    attributeValues?: unknown
    sortOrder?: unknown
    enabled?: unknown
}

const requireProjection = (value: unknown, label: string) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`${label} must be an object`)
    }
    return value as {
        item?: {
            scenes?: Array<{ id?: unknown; projectId?: unknown; payload?: Record<string, unknown> }>
            sceneScriptBindings?: ProjectionBinding[]
        }
    }
}

/** Verifies that canonical scene save produced the complete relational projection. */
export const assertMmoommSceneScriptBindingsProjection = async (input: {
    api: ApiContext
    metahubId: string
    projectId: string
    sceneId: string
    bindings: readonly MmoommNativeSceneScriptBinding[]
    scriptAssets: readonly MmoommShadowScriptAsset[]
}): Promise<{ bindings: MmoommNativeSceneScriptBinding[]; projectedBindings: ProjectionBinding[] }> => {
    const { api, metahubId, projectId, sceneId, bindings, scriptAssets } = input
    const scriptAssetByName = new Map(scriptAssets.map((asset) => [asset.scriptName, asset]))
    const exportPath = `/api/v1/metahub/${metahubId}/playcanvas/projects/${projectId}/export`
    const projectionResponse = await apiGet(api, exportPath)
    expect(projectionResponse.ok).toBe(true)
    const projection = requireProjection(await projectionResponse.json(), 'MMOOMM authoring projection')
    const projectedScene = projection.item?.scenes?.find((scene) => scene.id === sceneId)
    if (!projectedScene?.payload) {
        throw new Error('MMOOMM authoring projection is missing its saved scene payload')
    }
    assertMmoommNativeSceneScriptBindings(projectedScene.payload, bindings)
    const projectedBindings = (projection.item?.sceneScriptBindings ?? []).filter((binding) => binding.sceneId === sceneId)
    expect(projectedBindings).toHaveLength(bindings.length)
    expect(new Set(projectedBindings.map((binding) => binding.scriptAssetId)).size).toBe(bindings.length)
    expect(new Set(projectedBindings.map((binding) => binding.scriptName)).size).toBe(bindings.length)
    expect(new Set(projectedBindings.map((binding) => `${binding.sceneEntityStableId}:${binding.sortOrder}`)).size).toBe(bindings.length)
    for (const binding of bindings) {
        const scriptAsset = scriptAssetByName.get(binding.scriptName)
        if (!scriptAsset) throw new Error(`Missing mirrored script asset ${binding.scriptName}`)
        const projectedBinding = projectedBindings.find((candidate) => candidate.scriptName === binding.scriptName)
        expect(projectedBinding).toMatchObject({
            scriptAssetId: scriptAsset.id,
            sceneEntityStableId: binding.sceneEntityStableId,
            attributeValues: binding.attributeValues,
            sortOrder: binding.sortOrder,
            enabled: binding.enabled
        })
    }
    return { bindings: [...bindings], projectedBindings }
}
