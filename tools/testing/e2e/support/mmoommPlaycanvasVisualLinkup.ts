import type { Page, TestInfo } from '@playwright/test'
import { expect } from '../fixtures/test'
import { expectNoPageHorizontalOverflow } from './browser/runtimeUx'
import { collectMmoommEntityMetadataEvidence } from './mmoommShareDbEntityMetadata'
import {
    expectPlayCanvasEditorCanvasPainted,
    expectPlayCanvasEditorFullscreenHost,
    expectPlayCanvasEditorIframeLoaded,
    fetchPlayCanvasEditorCompatibilityConfig,
    readSerializedPlayCanvasEditorScene
} from './playcanvasEditorAuthoring'
import {
    readMeshPixelsFromCanvasScreenshot,
    readMmoommEditorProjectionEvidence,
    type MmoommEditorMeshPixelEvidence
} from './mmoommPlaycanvasEditorEvidence'

type MmoommEditorVisualMaterialEvidence = {
    exists: boolean
    meshInstances: number
    materialAppliedCount: number
    opacity: number | null
    blendType: number | string | null
    depthWrite: boolean | null
    useFog: boolean | null
    diffuse: { r: number; g: number; b: number } | null
    emissive: { r: number; g: number; b: number } | null
    emissiveIntensity: number | null
}

type MmoommEditorMaterialAssetRegistryEvidence = {
    id: number
    exists: boolean
    name: string | null
    type: string | null
    preload: boolean | null
    hasData: boolean
    diffuse: unknown
    opacity: number | null
    blendType: number | string | null
    depthWrite: boolean | null
    useFog: boolean | null
    metadataBlendType: string | null
}

type MmoommEditorMaterialAssetRegistrySummary = {
    materialCount: number
    hostedAssetAdapterInstalled: boolean
    hostedAssetObserverCount: number
    persistedAssetsLoadEmitted: boolean
    representativeAssets: MmoommEditorMaterialAssetRegistryEvidence[]
}

const MMOOMM_VISUAL_LINKUP_EDITOR_REPRESENTATIVE_ENTITY_NAMES = [
    ...Array.from({ length: 16 }, (_, index) => {
        const prefix = `Linkup Lab ${String(index + 1).padStart(2, '0')}`
        return [`${prefix} ship Core`, `${prefix} ship Glow`, `${prefix} station Core`, `${prefix} station Glow`]
    }).flat()
] as string[]
export const MMOOMM_VISUAL_LINKUP_LAB_PROJECT_NAME = 'MMOOMM Visual Linkup Lab'
export const MMOOMM_VISUAL_LINKUP_LAB_METADATA_KEY = 'visualLab'

type LinkupObjectType = 'ship' | 'station' | 'rockAsteroid' | 'iceAsteroid'
type LinkupVariantFamily = 'softWhiteLinkup' | 'typeGlow' | 'lowPolyRetrowave' | 'channelDegradation'

type LinkupVariantConfig = {
    slug: string
    title: string
    family: LinkupVariantFamily
    fogDensity: number
    coreOpacity: number
    glowOpacity: number
    shellScale: number
    lowPolyBands?: number
}

export const LINKUP_OBJECT_GLOW: Record<LinkupObjectType, [number, number, number]> = {
    ship: [0.15, 0.85, 1],
    station: [0.9, 0.25, 1],
    rockAsteroid: [1, 0.58, 0.18],
    iceAsteroid: [0.45, 0.8, 1]
}

const LINKUP_SCENE_FOG = { type: 'exp2', color: [0.045, 0.055, 0.08], density: 0.014 } as const
const LINKUP_EDITOR_MATERIAL_BASE_ID = 920_000_000

export const LINKUP_VARIANTS = [
    {
        slug: 'white-link-halo',
        title: 'White Link Halo',
        family: 'softWhiteLinkup',
        fogDensity: 0.018,
        coreOpacity: 0.68,
        glowOpacity: 0.12,
        shellScale: 1.06
    },
    {
        slug: 'mist-core',
        title: 'Dense Mist',
        family: 'softWhiteLinkup',
        fogDensity: 0.026,
        coreOpacity: 0.54,
        glowOpacity: 0.1,
        shellScale: 1.08
    },
    {
        slug: 'soft-station-read',
        title: 'Soft Station Read',
        family: 'softWhiteLinkup',
        fogDensity: 0.022,
        coreOpacity: 0.6,
        glowOpacity: 0.14,
        shellScale: 1.07
    },
    {
        slug: 'near-white-core',
        title: 'Near White',
        family: 'softWhiteLinkup',
        fogDensity: 0.03,
        coreOpacity: 0.48,
        glowOpacity: 0.1,
        shellScale: 1.05
    },
    {
        slug: 'cyan-magenta',
        title: 'Cyan Magenta',
        family: 'typeGlow',
        fogDensity: 0.018,
        coreOpacity: 0.62,
        glowOpacity: 0.2,
        shellScale: 1.1
    },
    { slug: 'amber-ice', title: 'Amber Ice', family: 'typeGlow', fogDensity: 0.02, coreOpacity: 0.58, glowOpacity: 0.18, shellScale: 1.12 },
    {
        slug: 'classification-minimal',
        title: 'Classification Minimal',
        family: 'typeGlow',
        fogDensity: 0.024,
        coreOpacity: 0.66,
        glowOpacity: 0.12,
        shellScale: 1.06
    },
    {
        slug: 'classification-strong',
        title: 'Classification Strong',
        family: 'typeGlow',
        fogDensity: 0.022,
        coreOpacity: 0.62,
        glowOpacity: 0.24,
        shellScale: 1.14
    },
    {
        slug: 'lowpoly-clean',
        title: 'Lowpoly Clean',
        family: 'lowPolyRetrowave',
        fogDensity: 0.016,
        coreOpacity: 0.7,
        glowOpacity: 0.12,
        shellScale: 1.05,
        lowPolyBands: 10
    },
    {
        slug: 'lowpoly-radar',
        title: 'Lowpoly Radar',
        family: 'lowPolyRetrowave',
        fogDensity: 0.02,
        coreOpacity: 0.65,
        glowOpacity: 0.16,
        shellScale: 1.07,
        lowPolyBands: 8
    },
    {
        slug: 'retrowave-soft',
        title: 'Retrowave Soft',
        family: 'lowPolyRetrowave',
        fogDensity: 0.022,
        coreOpacity: 0.6,
        glowOpacity: 0.2,
        shellScale: 1.09,
        lowPolyBands: 8
    },
    {
        slug: 'retrowave-aggressive',
        title: 'Retrowave Aggressive',
        family: 'lowPolyRetrowave',
        fogDensity: 0.018,
        coreOpacity: 0.58,
        glowOpacity: 0.28,
        shellScale: 1.16,
        lowPolyBands: 6
    },
    {
        slug: 'linkup-boot',
        title: 'Linkup Boot',
        family: 'channelDegradation',
        fogDensity: 0.028,
        coreOpacity: 0.5,
        glowOpacity: 0.11,
        shellScale: 1.08
    },
    {
        slug: 'sensor-dropout',
        title: 'Sensor Dropout',
        family: 'channelDegradation',
        fogDensity: 0.034,
        coreOpacity: 0.45,
        glowOpacity: 0.14,
        shellScale: 1.1
    },
    {
        slug: 'dense-fog-relay',
        title: 'Dense Fog Relay',
        family: 'channelDegradation',
        fogDensity: 0.042,
        coreOpacity: 0.42,
        glowOpacity: 0.18,
        shellScale: 1.12
    },
    {
        slug: 'near-whiteout',
        title: 'Near Whiteout',
        family: 'channelDegradation',
        fogDensity: 0.052,
        coreOpacity: 0.36,
        glowOpacity: 0.22,
        shellScale: 1.15
    }
] satisfies readonly LinkupVariantConfig[]

export const LINKUP_OBJECT_TYPES = Object.keys(LINKUP_OBJECT_GLOW) as LinkupObjectType[]

const readMmoommVisualLabMaterialEvidence = async (page: Page) => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    const representativeNames = [
        'Linkup Lab 01 ship Core',
        'Linkup Lab 01 ship Glow',
        'Linkup Lab 06 station Glow',
        'Linkup Lab 16 rockAsteroid Core'
    ]
    return editorFrame.locator('body').evaluate((_, entityNames) => {
        const editor = (window as unknown as { editor?: { call?: (method: string, ...args: unknown[]) => unknown } }).editor
        const app = editor?.call?.('viewport:app') as
            | {
                  root?: {
                      findByName?: (name: string) => {
                          render?: { meshInstances?: unknown[] }
                      } | null
                  }
              }
            | null
            | undefined
        const readColor = (value: unknown): { r: number; g: number; b: number } | null => {
            const color = value as { r?: unknown; g?: unknown; b?: unknown } | null | undefined
            if (!color) return null
            const r = Number(color.r)
            const g = Number(color.g)
            const b = Number(color.b)
            return [r, g, b].every(Number.isFinite) ? { r, g, b } : null
        }
        const hasLiveVisualMaterial = (material: Record<string, unknown> | undefined): boolean =>
            Boolean(
                material &&
                    Number.isFinite(Number(material.opacity)) &&
                    typeof material.depthWrite === 'boolean' &&
                    typeof material.useFog === 'boolean' &&
                    readColor(material.diffuse) &&
                    (Number(material.opacity) < 1 ||
                        typeof material.blendType === 'number' ||
                        typeof material.blendType === 'string' ||
                        readColor(material.emissive))
            )
        const readMaterial = (name: string): MmoommEditorVisualMaterialEvidence => {
            const entity = app?.root?.findByName?.(name)
            const meshInstances = Array.isArray(entity?.render?.meshInstances) ? entity.render.meshInstances : []
            const material = (meshInstances[0] as { material?: Record<string, unknown> } | undefined)?.material
            return {
                exists: Boolean(entity),
                meshInstances: meshInstances.length,
                materialAppliedCount: meshInstances.filter((meshInstance) =>
                    hasLiveVisualMaterial((meshInstance as { material?: Record<string, unknown> } | undefined)?.material)
                ).length,
                opacity: Number.isFinite(Number(material?.opacity)) ? Number(material?.opacity) : null,
                blendType:
                    typeof material?.blendType === 'string' || typeof material?.blendType === 'number'
                        ? (material.blendType as string | number)
                        : null,
                depthWrite: typeof material?.depthWrite === 'boolean' ? material.depthWrite : null,
                useFog: typeof material?.useFog === 'boolean' ? material.useFog : null,
                diffuse: readColor(material?.diffuse),
                emissive: readColor(material?.emissive),
                emissiveIntensity: Number.isFinite(Number(material?.emissiveIntensity)) ? Number(material?.emissiveIntensity) : null
            }
        }
        editor?.call?.('viewport:render')
        return Object.fromEntries(entityNames.map((name) => [name, readMaterial(name)]))
    }, representativeNames)
}

const expectMmoommVisualLabLiveMaterialsApplied = async (page: Page, label: string) => {
    let evidence = await readMmoommVisualLabMaterialEvidence(page)
    try {
        await expect
            .poll(
                async () => {
                    evidence = await readMmoommVisualLabMaterialEvidence(page)
                    return Object.values(evidence).every(
                        (material) =>
                            material.exists &&
                            material.meshInstances > 0 &&
                            material.depthWrite === false &&
                            material.useFog === true &&
                            material.opacity !== null
                    )
                },
                {
                    message: `${label} live material properties must settle after the Editor asset registry finishes loading`,
                    timeout: 30_000,
                    intervals: [250, 500, 1_000]
                }
            )
            .toBe(true)
    } catch (error) {
        const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
        const diagnostics = await editorFrame.locator('body').evaluate((_, entityNames) => {
            const windowWithBridge = window as unknown as {
                editor?: {
                    call?: (method: string, ...args: unknown[]) => unknown
                    api?: { globals?: { entities?: { get?: (id: string) => unknown }; assets?: { list?: () => unknown[] } } }
                }
                __UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__?: Record<string, unknown>
            }
            const editor = windowWithBridge.editor
            const app = editor?.call?.('viewport:app') as
                | { root?: { findByName?: (name: string) => { guid?: unknown; render?: { meshInstances?: unknown[] } } | null } }
                | null
                | undefined
            const readMaterial = (name: string) => {
                const entity = app?.root?.findByName?.(name)
                const meshInstances = Array.isArray(entity?.render?.meshInstances) ? entity.render.meshInstances : []
                const material = (meshInstances[0] as { material?: Record<string, unknown> } | undefined)?.material
                return {
                    guid: entity?.guid ?? null,
                    meshInstances: meshInstances.length,
                    material: material
                        ? {
                              opacity: material.opacity ?? null,
                              depthWrite: material.depthWrite ?? null,
                              useFog: material.useFog ?? null,
                              blendType: material.blendType ?? null,
                              signature: material.__universoMmoommVisualMaterialSignature ?? null
                          }
                        : null
                }
            }
            const bridge = windowWithBridge.__UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__ ?? {}
            return {
                live: Object.fromEntries(entityNames.map((name) => [name, readMaterial(name)])),
                bridge: {
                    hostedAssetAdapterInstalled: bridge.hostedAssetAdapterInstalled ?? null,
                    hostedAssetObserverCount: bridge.hostedAssetObserverCount ?? null,
                    lastHydratedPersistedEntityCount: bridge.lastHydratedPersistedEntityCount ?? null,
                    lastMaterializedPersistedEntityCount: bridge.lastMaterializedPersistedEntityCount ?? null,
                    lastMmoommVisualMaterialAppliedCount: bridge.lastMmoommVisualMaterialAppliedCount ?? null,
                    lastMmoommVisualMaterialReapplyCount: bridge.lastMmoommVisualMaterialReapplyCount ?? null,
                    lastPersistedVisualMaterialEntryCount: bridge.lastPersistedVisualMaterialEntryCount ?? null,
                    lastPersistedVisualMaterialEntryNames: bridge.lastPersistedVisualMaterialEntryNames ?? null,
                    lastRealtimePersistedEntityCount: bridge.lastRealtimePersistedEntityCount ?? null,
                    lastPayloadPersistedEntityCount: bridge.lastPayloadPersistedEntityCount ?? null,
                    lastPayloadVisualMaterialEntityCount: bridge.lastPayloadVisualMaterialEntityCount ?? null,
                    lastPersistedEntityHydrationCreateError: bridge.lastPersistedEntityHydrationCreateError ?? null,
                    lastRealtimeSceneError: bridge.lastRealtimeSceneError ?? null
                },
                apiAssetCount: (() => {
                    try {
                        return editor?.api?.globals?.assets?.list?.()?.length ?? null
                    } catch {
                        return null
                    }
                })()
            }
        }, Object.keys(evidence))
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`${message}\n${label} material diagnostics: ${JSON.stringify({ evidence, diagnostics })}`)
    }
    const entries = Object.entries(evidence)
    expect(entries.length, `${label} must inspect representative live materials`).toBeGreaterThanOrEqual(4)
    for (const [name, material] of entries) {
        expect(material.exists, `${label} ${name} must exist in the live Editor viewport`).toBe(true)
        expect(material.meshInstances, `${label} ${name} must have live mesh instances`).toBeGreaterThan(0)
        expect(material.opacity, `${label} ${name} must expose a live material opacity`).toEqual(expect.any(Number))
        expect(material.depthWrite, `${label} ${name} translucent material must disable depth writes`).toBe(false)
        expect(material.useFog, `${label} ${name} material must use scene fog`).toBe(true)
        expect(material.diffuse, `${label} ${name} material must expose diffuse color`).toEqual(expect.any(Object))
    }
    expect(
        entries.reduce((total, [, material]) => total + material.materialAppliedCount, 0),
        `${label} must apply MMOOMM visual materials to live Editor mesh instances`
    ).toBeGreaterThanOrEqual(entries.length)
    const opacityValues = entries.map(([, material]) => material.opacity).filter((value): value is number => typeof value === 'number')
    expect(
        Math.max(...opacityValues) - Math.min(...opacityValues),
        `${label} live material opacities must remain distinct`
    ).toBeGreaterThan(0.2)
    const glowMaterials = entries.filter(([name]) => name.endsWith('Glow')).map(([, material]) => material)
    expect(
        glowMaterials.some((material) => material.blendType === 1 || material.blendType === 'additive'),
        `${label} glow shells must use additive blending`
    ).toBe(true)
    expect(
        glowMaterials.some((material) => (material.emissiveIntensity ?? 0) >= 2),
        `${label} glow shells must retain high emissive intensity`
    ).toBe(true)
}

const readMmoommVisualLabMaterialAssetRegistryEvidence = async (page: Page) => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    const representativeAssetIds = [
        LINKUP_EDITOR_MATERIAL_BASE_ID + 1,
        LINKUP_EDITOR_MATERIAL_BASE_ID + 2,
        LINKUP_EDITOR_MATERIAL_BASE_ID + 3,
        LINKUP_EDITOR_MATERIAL_BASE_ID + 503,
        LINKUP_EDITOR_MATERIAL_BASE_ID + 1_503
    ]
    return editorFrame.locator('body').evaluate((_, assetIds) => {
        const windowWithBridge = window as unknown as {
            editor?: { call?: (method: string, ...args: unknown[]) => unknown }
            __UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__?: {
                hostedAssetAdapterInstalled?: boolean
                hostedAssetObserverCount?: number
                persistedAssetsLoadEmitted?: boolean
            }
        }
        const editor = windowWithBridge.editor
        const toArray = (value: unknown): unknown[] => {
            if (Array.isArray(value)) return value
            const candidate = value as { array?: unknown; data?: unknown } | null
            if (Array.isArray(candidate?.data)) return candidate.data
            if (typeof candidate?.array === 'function') {
                try {
                    const array = candidate.array()
                    return Array.isArray(array) ? array : []
                } catch {
                    return []
                }
            }
            return []
        }
        const readJson = (asset: unknown): Record<string, unknown> => {
            if (typeof (asset as { json?: unknown } | null)?.json === 'function') {
                return (asset as { json: () => Record<string, unknown> }).json() ?? {}
            }
            return (asset as Record<string, unknown> | null) ?? {}
        }
        const readAsset = (id: number): MmoommEditorMaterialAssetRegistryEvidence => {
            const asset = editor?.call?.('assets:get', id) ?? editor?.call?.('assets:get', String(id))
            const get =
                typeof (asset as { get?: unknown } | null)?.get === 'function'
                    ? (path: string) => (asset as { get: (path: string) => unknown }).get(path)
                    : null
            const json = readJson(asset)
            const data = (json.data && typeof json.data === 'object' ? json.data : get?.('data')) as Record<string, unknown> | undefined
            const metadata = (json.metadata && typeof json.metadata === 'object' ? json.metadata : get?.('metadata')) as
                | Record<string, unknown>
                | undefined
            const mmoomm = metadata?.mmoomm as { visualMaterial?: { blendType?: unknown } } | undefined
            const readDataField = (field: string): unknown => get?.(`data.${field}`) ?? data?.[field]
            return {
                id,
                exists: Boolean(asset),
                name: typeof (get?.('name') ?? json.name) === 'string' ? String(get?.('name') ?? json.name) : null,
                type: typeof (get?.('type') ?? json.type) === 'string' ? String(get?.('type') ?? json.type) : null,
                preload: typeof (get?.('preload') ?? json.preload) === 'boolean' ? Boolean(get?.('preload') ?? json.preload) : null,
                hasData: Boolean(data && typeof data === 'object'),
                diffuse: readDataField('diffuse') ?? null,
                opacity: Number.isFinite(Number(readDataField('opacity'))) ? Number(readDataField('opacity')) : null,
                blendType:
                    typeof readDataField('blendType') === 'number' || typeof readDataField('blendType') === 'string'
                        ? (readDataField('blendType') as number | string)
                        : null,
                depthWrite: typeof readDataField('depthWrite') === 'boolean' ? (readDataField('depthWrite') as boolean) : null,
                useFog: typeof readDataField('useFog') === 'boolean' ? (readDataField('useFog') as boolean) : null,
                metadataBlendType: typeof mmoomm?.visualMaterial?.blendType === 'string' ? mmoomm.visualMaterial.blendType : null
            }
        }
        const registryAssets = [...toArray(editor?.call?.('assets:list')), ...toArray(editor?.call?.('assets:raw'))]
        const materialIds = new Set<string>()
        for (const asset of registryAssets) {
            const json = readJson(asset)
            const get =
                typeof (asset as { get?: unknown } | null)?.get === 'function'
                    ? (path: string) => (asset as { get: (path: string) => unknown }).get(path)
                    : null
            const type = get?.('type') ?? json.type
            const id = get?.('id') ?? json.id
            const data = get?.('data') ?? json.data
            const metadata = get?.('metadata') ?? json.metadata
            if (type !== 'material') continue
            if (typeof id !== 'string' && typeof id !== 'number') continue
            if (!data || typeof data !== 'object') continue
            if (!metadata || typeof metadata !== 'object') continue
            materialIds.add(String(id))
        }
        const bridge = windowWithBridge.__UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__
        return {
            materialCount: materialIds.size,
            hostedAssetAdapterInstalled: bridge?.hostedAssetAdapterInstalled === true,
            hostedAssetObserverCount: Number(bridge?.hostedAssetObserverCount ?? 0),
            persistedAssetsLoadEmitted: bridge?.persistedAssetsLoadEmitted === true,
            representativeAssets: assetIds.map(readAsset)
        } satisfies MmoommEditorMaterialAssetRegistrySummary
    }, representativeAssetIds)
}

const expectMmoommVisualLabMaterialAssetsAvailableInEditor = async (page: Page, label: string) => {
    const evidence = await readMmoommVisualLabMaterialAssetRegistryEvidence(page)
    const expectedMaterialAssetCount = LINKUP_VARIANTS.length * (1 + LINKUP_OBJECT_TYPES.length * 2)
    expect(
        evidence.hostedAssetAdapterInstalled,
        `${label} must install the hosted Editor asset adapter for scene-local material assets`
    ).toBe(true)
    expect(
        evidence.hostedAssetObserverCount,
        `${label} must expose all scene-local material assets through the hosted Editor asset adapter`
    ).toBeGreaterThanOrEqual(expectedMaterialAssetCount)
    expect(evidence.persistedAssetsLoadEmitted, `${label} must emit Editor asset load events after scene-local asset hydration`).toBe(true)
    expect(
        evidence.materialCount,
        `${label} must register all scene-local material assets in real Editor assets:list/assets:raw`
    ).toBeGreaterThanOrEqual(expectedMaterialAssetCount)
    expect(evidence.representativeAssets.length, `${label} must inspect representative material assets`).toBeGreaterThanOrEqual(5)
    for (const asset of evidence.representativeAssets) {
        expect(asset.exists, `${label} material asset ${asset.id} must be registered in Editor assets`).toBe(true)
        expect(asset.name, `${label} material asset ${asset.id} must expose a readable name`).toEqual(expect.any(String))
        expect(asset.type, `${label} material asset ${asset.id} must be a material`).toBe('material')
        expect(asset.hasData, `${label} material asset ${asset.id} must carry material data for the inspector`).toBe(true)
        expect(Array.isArray(asset.diffuse), `${label} material asset ${asset.id} must expose diffuse color data`).toBe(true)
        expect(asset.opacity, `${label} material asset ${asset.id} must expose numeric opacity data`).toEqual(expect.any(Number))
        expect(typeof asset.blendType, `${label} material asset ${asset.id} must use numeric PlayCanvas blendType data`).toBe('number')
        expect(asset.depthWrite, `${label} material asset ${asset.id} translucent material must disable depth writes`).toBe(false)
        expect(asset.useFog, `${label} material asset ${asset.id} must use scene fog`).toBe(true)
        expect(asset.metadataBlendType, `${label} material asset ${asset.id} must keep readable MMOOMM blend metadata`).toMatch(
            /^(normal|additive)$/
        )
    }
    expect(
        evidence.representativeAssets.some((asset) => asset.blendType === 1 && asset.metadataBlendType === 'additive'),
        `${label} must expose additive glow material assets in the Editor registry`
    ).toBe(true)
    expect(
        evidence.representativeAssets.some((asset) => asset.blendType === 2 && asset.metadataBlendType === 'normal'),
        `${label} must expose normal core/marker material assets in the Editor registry`
    ).toBe(true)
}

const expectMmoommVisualLinkupEditorViewportReadable = async (page: Page, label: string) => {
    await expect
        .poll(
            async () => {
                const projections = await readMmoommEditorProjectionEvidence(page, MMOOMM_VISUAL_LINKUP_EDITOR_REPRESENTATIVE_ENTITY_NAMES)
                return MMOOMM_VISUAL_LINKUP_EDITOR_REPRESENTATIVE_ENTITY_NAMES.filter((name) => {
                    const bounds = projections[name].bounds
                    return bounds !== undefined && bounds.maxX > bounds.minX + 6 && bounds.maxY > bounds.minY + 6
                }).length
            },
            { timeout: 20_000 }
        )
        .toBeGreaterThanOrEqual(8)

    const projections = await readMmoommEditorProjectionEvidence(page, MMOOMM_VISUAL_LINKUP_EDITOR_REPRESENTATIVE_ENTITY_NAMES)
    const canvasHost = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]').locator('#canvas-3d')
    const screenshot = await canvasHost.screenshot()
    const visiblePixelEvidence: MmoommEditorMeshPixelEvidence[] = []
    for (const entityName of MMOOMM_VISUAL_LINKUP_EDITOR_REPRESENTATIVE_ENTITY_NAMES) {
        const projection = projections[entityName]
        expect(projection.width, `${label} ${entityName} viewport width must be positive`).toBeGreaterThan(0)
        expect(projection.height, `${label} ${entityName} viewport height must be positive`).toBeGreaterThan(0)
        expect(Number.isFinite(projection.x), `${label} ${entityName} x projection must be finite`).toBe(true)
        expect(Number.isFinite(projection.y), `${label} ${entityName} y projection must be finite`).toBe(true)
        expect(Number.isFinite(projection.z), `${label} ${entityName} z projection must be finite`).toBe(true)
        if (!projection.bounds) continue
        const pixelEvidence = readMeshPixelsFromCanvasScreenshot(screenshot, projection, `${label} ${entityName}`)
        expect(pixelEvidence.sampleCount, `${label} ${entityName} projected mesh bounds must contain sampled pixels`).toBeGreaterThan(8)
        if (
            pixelEvidence.foregroundPixelCount >= Math.max(2, Math.floor(pixelEvidence.sampleCount * 0.04)) &&
            pixelEvidence.colorBuckets > 1
        ) {
            visiblePixelEvidence.push(pixelEvidence)
        }
    }
    expect(
        visiblePixelEvidence.length,
        `${label} must paint readable Visual Linkup Lab meshes in the Editor viewport`
    ).toBeGreaterThanOrEqual(6)
}

export const expectImportedMmoommVisualLinkupLabThroughFullscreenEditor = async (
    page: Page,
    metahubId: string,
    projectId: string,
    testInfo: TestInfo
) => {
    await page.goto(
        `/metahub/${metahubId}/resources/packages/playcanvas-editor/editor/fullscreen?projectId=${encodeURIComponent(projectId)}`
    )
    await expect(page).toHaveURL(
        new RegExp(`/metahub/${metahubId}/resources/packages/playcanvas-editor/editor/fullscreen\\?projectId=${projectId}`)
    )
    await expectPlayCanvasEditorIframeLoaded(page, 'en', { readyTimeoutMs: 150_000 })
    const compatibilityConfig = await fetchPlayCanvasEditorCompatibilityConfig(page, metahubId)
    expect(compatibilityConfig.projectId, 'Imported MMOOMM Visual Linkup Lab config must target the requested project').toBe(projectId)
    await expectPlayCanvasEditorFullscreenHost(page)
    await expectNoPageHorizontalOverflow(page, 'Imported MMOOMM Visual Linkup Lab fullscreen PlayCanvas Editor')

    const scene = await expectMmoommVisualLinkupLabScene(page, 'Imported MMOOMM Visual Linkup Lab scene')
    expect(scene.entities?.length ?? 0, 'Imported MMOOMM Visual Linkup Lab Editor scene must not be empty').toBeGreaterThanOrEqual(100)
    expect(
        scene.assets?.length ?? 0,
        'Imported MMOOMM Visual Linkup Lab Editor scene must keep scene-local materials'
    ).toBeGreaterThanOrEqual(100)

    await testInfo.attach('imported-mmoomm-visual-linkup-lab-playcanvas-editor-fullscreen.png', {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png'
    })
}

export const expectMmoommVisualLinkupLabScene = async (page: Page, label: string) => {
    const expectedMaterialAssetCount = LINKUP_VARIANTS.length * (1 + LINKUP_OBJECT_TYPES.length * 2)
    let scene = (await readSerializedPlayCanvasEditorScene(page)) as {
        settings?: { render?: Record<string, unknown> }
        assets?: Array<{ id?: unknown; type?: unknown; data?: unknown; metadata?: Record<string, unknown> }>
        entities?: Array<{
            name?: unknown
            position?: unknown
            scale?: unknown
            components?: Record<string, unknown>
            metadata?: Record<string, unknown>
        }>
        metadata?: { mmoomm?: Record<string, unknown> }
    }
    const bridgeEvidence = await page
        .frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
        .locator('body')
        .evaluate(() => {
            const bridge = (
                window as unknown as {
                    __UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__?: {
                        mmoommVisualLinkupLabMetadata?: unknown
                        mmoommVisualLinkupMaterialAssets?: unknown[]
                        mmoommVisualLinkupEntityMetadataByName?: Record<string, { mmoomm?: unknown }>
                    }
                }
            ).__UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__
            const stagedMaterialAssets = Array.isArray(bridge?.mmoommVisualLinkupMaterialAssets)
                ? bridge.mmoommVisualLinkupMaterialAssets.filter((asset) => asset && typeof asset === 'object')
                : []
            return {
                metadata: bridge?.mmoommVisualLinkupLabMetadata ?? null,
                entityMetadataByName: bridge?.mmoommVisualLinkupEntityMetadataByName ?? {},
                stagedMaterialAssets
            }
        })
    const entities = scene.entities ?? []
    const names = entities.map((entity) => entity.name)
    expect(names, `${label} must include the lab camera`).toContain('MMOOMM Linkup Lab Camera')
    expect(names, `${label} must include the lab key light`).toContain('MMOOMM Linkup Lab Key Light')
    const labCamera = entities.find((entity) => entity.name === 'MMOOMM Linkup Lab Camera')
    expect(labCamera?.components?.camera, `${label} camera must persist a PlayCanvas camera component`).toEqual(
        expect.objectContaining({ enabled: true })
    )
    expect(labCamera?.components?.render, `${label} camera must not be serialized as a render placeholder`).toBeUndefined()
    for (const [index, variant] of LINKUP_VARIANTS.entries()) {
        const prefix = `Linkup Lab ${String(index + 1).padStart(2, '0')}`
        expect(names, `${label} must include variant ${variant.title}`).toContain(`${prefix} ${variant.title}`)
        for (const objectType of LINKUP_OBJECT_TYPES) {
            expect(names, `${label} must include ${variant.slug} ${objectType} core`).toContain(`${prefix} ${objectType} Core`)
            expect(names, `${label} must include ${variant.slug} ${objectType} glow`).toContain(`${prefix} ${objectType} Glow`)
            const core = entities.find((entity) => entity.name === `${prefix} ${objectType} Core`)
            const glow = entities.find((entity) => entity.name === `${prefix} ${objectType} Glow`)
            for (const entity of [core, glow]) {
                const render = entity?.components?.render as { materialAssets?: unknown[] } | undefined
                expect(render?.materialAssets, `${label} ${String(entity?.name)} must reference a material asset`).toEqual([
                    expect.any(Number)
                ])
                expect(render?.materialAssets?.[0], `${label} ${String(entity?.name)} material asset id must be positive`).toBeGreaterThan(
                    0
                )
            }
        }
    }
    const referencedMaterialIds = new Set(
        entities
            .flatMap((entity) => {
                const render = entity.components?.render as { materialAssets?: unknown[] } | undefined
                return Array.isArray(render?.materialAssets) ? render.materialAssets : []
            })
            .filter((value): value is number => Number.isInteger(value) && Number(value) > 0)
            .map(String)
    )
    const readMaterialAssetsById = (payload: typeof scene) => {
        const materialAssetsById = new Map<string, { id?: unknown; type?: unknown; data?: unknown; metadata?: Record<string, unknown> }>()
        for (const asset of [...(payload.assets ?? []), ...bridgeEvidence.stagedMaterialAssets]) {
            const candidate = asset as { id?: unknown; type?: unknown; data?: unknown; metadata?: Record<string, unknown> }
            if (candidate.type !== 'material') continue
            if (typeof candidate.id !== 'string' && typeof candidate.id !== 'number') continue
            materialAssetsById.set(String(candidate.id), candidate)
        }
        return materialAssetsById
    }
    try {
        await expect
            .poll(
                async () => {
                    const candidate = (await readSerializedPlayCanvasEditorScene(page)) as {
                        assets?: Array<{ id?: unknown; type?: unknown; data?: unknown; metadata?: Record<string, unknown> }>
                    }
                    return Array.from(readMaterialAssetsById(candidate as typeof scene).values()).filter((asset) => {
                        const metadataData = asset.metadata?.data
                        return Boolean(
                            asset.data &&
                                typeof asset.data === 'object' &&
                                metadataData &&
                                typeof metadataData === 'object' &&
                                asset.metadata?.mmoomm
                        )
                    }).length
                },
                {
                    message: `${label} must load scene-local material assets into the Editor asset registry`,
                    timeout: 45_000,
                    intervals: [500, 1_000, 2_000]
                }
            )
            .toBeGreaterThanOrEqual(expectedMaterialAssetCount)
    } catch (error) {
        const diagnostics = await page
            .frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
            .locator('body')
            .evaluate(() => {
                const bridge = (
                    window as unknown as {
                        __UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__?: Record<string, unknown>
                    }
                ).__UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__
                return bridge
                    ? {
                          fullBootMode: bridge.fullBootMode,
                          lastLoadedSceneAssetCount: bridge.lastLoadedSceneAssetCount,
                          sceneLocalAssetCount: bridge.lastSceneLocalAssetCount,
                          fullBootStorageAssetCount: bridge.lastFullBootStorageAssetCount,
                          fullBootAssetCount: bridge.lastFullBootAssetCount,
                          serializedAssetCount: bridge.lastSerializedAssetCount,
                          serializedAssetIds: bridge.lastSerializedAssetIds,
                          serializeError: bridge.serializeError,
                          storageError: bridge.storageError
                      }
                    : null
            })
            .catch(() => null)
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`${message}. Asset bridge diagnostics: ${JSON.stringify(diagnostics)}`)
    }
    scene = (await readSerializedPlayCanvasEditorScene(page)) as typeof scene
    const persistedEntities = scene.entities ?? []
    const materialAssetsById = readMaterialAssetsById(scene)
    const materialAssets = Array.from(materialAssetsById.values())
    expect(
        materialAssets.length,
        `${label} must persist material assets for variant markers, cores, and glow shells`
    ).toBeGreaterThanOrEqual(expectedMaterialAssetCount)
    for (const materialId of referencedMaterialIds) {
        const asset = materialAssetsById.get(materialId)
        expect(asset, `${label} referenced material ${materialId} must be present in scene assets`).toBeTruthy()
        expect(asset?.data, `${label} material ${materialId} must carry PlayCanvas material data`).toEqual(
            expect.objectContaining({ diffuse: expect.any(Array), opacity: expect.any(Number), useFog: true })
        )
        expect(asset?.metadata?.data, `${label} material ${materialId} metadata must mirror PlayCanvas material data`).toEqual(
            expect.objectContaining({ diffuse: expect.any(Array), opacity: expect.any(Number), useFog: true })
        )
        expect(asset?.metadata?.mmoomm, `${label} material ${materialId} must carry MMOOMM visual material metadata`).toEqual(
            expect.objectContaining({ visualMaterial: expect.any(Object) })
        )
    }
    const entityMetadataEvidence = collectMmoommEntityMetadataEvidence(persistedEntities, [
        ...(scene.assets ?? []),
        ...bridgeEvidence.stagedMaterialAssets
    ])
    expect(entityMetadataEvidence, `${label} must retain metadata on every visual-linkup entity`).toHaveLength(expectedMaterialAssetCount)
    for (const entityEvidence of entityMetadataEvidence) {
        expect(
            entityEvidence.actualVisualMaterial,
            `${label} ${entityEvidence.entityName} metadata must match linked material ${entityEvidence.materialId}`
        ).toEqual(entityEvidence.expectedVisualMaterial)
    }
    for (const [name, expectedMetadata] of Object.entries(bridgeEvidence.entityMetadataByName)) {
        const entity = persistedEntities.find((candidate) => candidate.name === name)
        expect(entity, `${label} ${name} must be serialized`).toBeTruthy()
        expect(entity?.metadata?.mmoomm, `${label} ${name} ShareDB metadata must match staged authoring data`).toEqual(
            expectedMetadata.mmoomm
        )
    }
    const visualLab = (scene.metadata?.mmoomm?.[MMOOMM_VISUAL_LINKUP_LAB_METADATA_KEY] ?? bridgeEvidence.metadata) as
        | { variantCount?: unknown; objectTypes?: unknown; objects?: unknown; sceneFog?: unknown }
        | undefined
    expect(visualLab?.variantCount, `${label} metadata must record variant count`).toBe(LINKUP_VARIANTS.length)
    expect(visualLab?.objectTypes, `${label} metadata must record object type coverage`).toEqual(LINKUP_OBJECT_TYPES)
    expect(Array.isArray(visualLab?.objects) ? visualLab.objects.length : 0, `${label} metadata must record object evidence`).toBe(
        LINKUP_VARIANTS.length * LINKUP_OBJECT_TYPES.length
    )
    expect(visualLab?.sceneFog, `${label} metadata must record fog evidence`).toEqual(expect.objectContaining(LINKUP_SCENE_FOG))
    expect(scene.settings?.render, `${label} must persist real PlayCanvas scene fog settings`).toEqual(
        expect.objectContaining({
            fog: LINKUP_SCENE_FOG.type,
            fog_color: LINKUP_SCENE_FOG.color,
            fog_density: LINKUP_SCENE_FOG.density
        })
    )
    await expectMmoommVisualLabMaterialAssetsAvailableInEditor(page, label)
    await expectMmoommVisualLabLiveMaterialsApplied(page, label)
    await expectMmoommVisualLinkupEditorViewportReadable(page, `${label} viewport readability`)
    await expectPlayCanvasEditorCanvasPainted(page, `${label} viewport`)
    return scene
}
