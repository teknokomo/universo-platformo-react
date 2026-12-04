import type { PlayCanvasRuntimeManifest } from '@universo-react/types'
import type { MmoommShadowPlan, RuntimeViewport } from './types'

export type ShadowScriptAsset = { id: string; scriptName: string }

export type ShadowSceneIdentity = {
    projectCodename: string
    sceneCodename: string
    projectId: string
    sceneId: string
}

export type MmoommShadowRunResult = {
    runId: string
    planSha256: string
    metahubId: string
    projectIds: Record<string, string>
    sceneIds: Record<string, string>
    scenes: ShadowSceneIdentity[]
    scriptAssetIds: Record<string, string>
    scriptAssets: ShadowScriptAsset[]
    runtimeModuleIds: Record<string, string>
    operationId: string
    asteroidId: string
    manifests: Record<string, PlayCanvasRuntimeManifest>
    layoutIds: Record<string, string>
    publicationId: string
    applicationId: string
    connectorId: string
    scopedLayoutCount: number
    viewports: RuntimeViewport[]
    artifact: { snapshotPath: string; evidencePath: string }
}

const requireIdentity = (value: string, label: string): string => {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} must have a durable non-empty identity`)
    return value
}

/** Mutable, fail-closed identity carrier shared by the ordered shadow steps. */
export class MmoommShadowStepContext {
    readonly plan: MmoommShadowPlan
    readonly runId: string
    readonly planSha256: string
    private readonly projects = new Map<string, string>()
    private readonly scenes = new Map<string, ShadowSceneIdentity>()
    private readonly scripts = new Map<string, ShadowScriptAsset>()
    private readonly modules = new Map<string, string>()
    private readonly manifests = new Map<string, PlayCanvasRuntimeManifest>()
    private readonly layouts = new Map<string, string>()
    private readonly economyObjects = new Map<string, string>()
    private readonly miningObjects = new Map<string, string>()
    private metahubId?: string
    private operationId?: string
    private asteroidId?: string
    private publicationId?: string
    private applicationId?: string
    private connectorId?: string
    private scopedLayoutCount = 0
    private viewports: RuntimeViewport[] = []
    private artifact?: MmoommShadowRunResult['artifact']

    constructor(plan: MmoommShadowPlan, runId: string, planSha256: string) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId)) throw new Error('Shadow runId must be a safe path segment')
        this.plan = plan
        this.runId = runId
        this.planSha256 = requireIdentity(planSha256, 'Plan SHA-256')
    }

    setMetahubId(id: string): void {
        this.metahubId = requireIdentity(id, 'Metahub')
    }

    requireMetahubId(): string {
        return requireIdentity(this.metahubId ?? '', 'Metahub')
    }

    setProjectId(codename: string, id: string): void {
        if (this.projects.has(codename)) throw new Error(`Project ${codename} was registered twice`)
        this.projects.set(codename, requireIdentity(id, `Project ${codename}`))
    }

    requireProjectId(codename: string): string {
        return requireIdentity(this.projects.get(codename) ?? '', `Project ${codename}`)
    }

    hasProject(codename: string): boolean {
        return this.projects.has(codename)
    }

    setSceneId(projectCodename: string, sceneCodename: string, sceneId: string): void {
        const key = `${projectCodename}/${sceneCodename}`
        if (this.scenes.has(key)) throw new Error(`Scene ${key} was registered twice`)
        this.scenes.set(key, {
            projectCodename,
            sceneCodename,
            projectId: this.requireProjectId(projectCodename),
            sceneId: requireIdentity(sceneId, `Scene ${key}`)
        })
    }

    requireScene(projectCodename: string, sceneCodename: string): ShadowSceneIdentity {
        const key = `${projectCodename}/${sceneCodename}`
        const scene = this.scenes.get(key)
        if (!scene) throw new Error(`Scene ${key} has not been authored`)
        return scene
    }

    requireSingleScene(projectCodename: string): ShadowSceneIdentity {
        const candidates = [...this.scenes.values()].filter((scene) => scene.projectCodename === projectCodename)
        if (candidates.length !== 1) throw new Error(`Expected exactly one authored scene for project ${projectCodename}`)
        return candidates[0]
    }

    setScriptAsset(scriptName: string, asset: ShadowScriptAsset): void {
        if (this.scripts.has(scriptName)) throw new Error(`Script ${scriptName} was registered twice`)
        if (asset.scriptName !== scriptName) throw new Error(`Script identity mismatch for ${scriptName}`)
        this.scripts.set(scriptName, { id: requireIdentity(asset.id, `Script ${scriptName}`), scriptName })
    }

    requireScriptAsset(scriptName: string): ShadowScriptAsset {
        const asset = this.scripts.get(scriptName)
        if (!asset) throw new Error(`Script ${scriptName} has no durable script asset id`)
        return asset
    }

    requireScriptAssets(scriptNames: readonly string[]): ShadowScriptAsset[] {
        return scriptNames.map((name) => this.requireScriptAsset(name))
    }

    setRuntimeModuleId(codename: string, id: string): void {
        if (this.modules.has(codename)) throw new Error(`Runtime module ${codename} was registered twice`)
        this.modules.set(codename, requireIdentity(id, `Runtime module ${codename}`))
    }

    requireRuntimeModuleId(codename: string): string {
        return requireIdentity(this.modules.get(codename) ?? '', `Runtime module ${codename}`)
    }

    setEconomyObjectId(codename: string, id: string): void {
        if (this.economyObjects.has(codename)) throw new Error(`Economy object ${codename} was registered twice`)
        this.economyObjects.set(codename, requireIdentity(id, `Economy object ${codename}`))
    }

    requireEconomyObjectId(codename: string): string {
        return requireIdentity(this.economyObjects.get(codename) ?? '', `Economy object ${codename}`)
    }

    setMiningObjectId(codename: string, id: string): void {
        if (this.miningObjects.has(codename)) throw new Error(`Mining object ${codename} was registered twice`)
        this.miningObjects.set(codename, requireIdentity(id, `Mining object ${codename}`))
    }

    requireMiningObjectId(codename: string): string {
        return requireIdentity(this.miningObjects.get(codename) ?? '', `Mining object ${codename}`)
    }

    setOperationId(id: string): void {
        if (this.operationId) throw new Error('Operation identity was registered twice')
        this.operationId = requireIdentity(id, 'Operation')
    }

    requireOperationId(): string {
        return requireIdentity(this.operationId ?? '', 'Operation')
    }

    setAsteroidId(id: string): void {
        if (this.asteroidId) throw new Error('Asteroid identity was registered twice')
        this.asteroidId = requireIdentity(id, 'Asteroid')
    }

    requireAsteroidId(): string {
        return requireIdentity(this.asteroidId ?? '', 'Asteroid')
    }

    setManifest(projectCodename: string, manifest: PlayCanvasRuntimeManifest): void {
        if (this.manifests.has(projectCodename)) throw new Error(`Manifest for ${projectCodename} was registered twice`)
        this.manifests.set(projectCodename, manifest)
    }

    requireManifest(projectCodename: string): PlayCanvasRuntimeManifest {
        const manifest = this.manifests.get(projectCodename)
        if (!manifest) throw new Error(`Published manifest for ${projectCodename} is unavailable`)
        return manifest
    }

    setLayoutId(key: string, id: string): void {
        if (this.layouts.has(key)) throw new Error(`Layout ${key} was registered twice`)
        this.layouts.set(key, requireIdentity(id, `Layout ${key}`))
    }

    requireLayoutId(key: string): string {
        return requireIdentity(this.layouts.get(key) ?? '', `Layout ${key}`)
    }

    setPublishedRuntime(ids: { publicationId: string; applicationId: string; connectorId: string }): void {
        this.publicationId = requireIdentity(ids.publicationId, 'Publication')
        this.applicationId = requireIdentity(ids.applicationId, 'Application')
        this.connectorId = requireIdentity(ids.connectorId, 'Connector')
    }

    requirePublishedRuntime(): { publicationId: string; applicationId: string; connectorId: string } {
        return {
            publicationId: requireIdentity(this.publicationId ?? '', 'Publication'),
            applicationId: requireIdentity(this.applicationId ?? '', 'Application'),
            connectorId: requireIdentity(this.connectorId ?? '', 'Connector')
        }
    }

    setRuntimeVerification(scopedLayoutCount: number, viewports: RuntimeViewport[]): void {
        this.scopedLayoutCount = scopedLayoutCount
        this.viewports = viewports.map((viewport) => ({ ...viewport }))
    }

    setArtifact(artifact: MmoommShadowRunResult['artifact']): void {
        if (this.artifact) throw new Error('Shadow artifact paths were registered twice')
        this.artifact = { ...artifact }
    }

    /** Returns a detached evidence/result object and fails if any required identity is unresolved. */
    toResult(): MmoommShadowRunResult {
        return {
            runId: this.runId,
            planSha256: this.planSha256,
            metahubId: this.requireMetahubId(),
            projectIds: Object.fromEntries(this.projects),
            sceneIds: Object.fromEntries([...this.scenes].map(([key, scene]) => [key, scene.sceneId])),
            scenes: [...this.scenes.values()].map((scene) => ({ ...scene })),
            scriptAssetIds: Object.fromEntries([...this.scripts].map(([name, asset]) => [name, asset.id])),
            scriptAssets: [...this.scripts.values()].map((asset) => ({ ...asset })),
            runtimeModuleIds: Object.fromEntries(this.modules),
            operationId: this.requireOperationId(),
            asteroidId: this.requireAsteroidId(),
            manifests: Object.fromEntries(this.manifests),
            layoutIds: Object.fromEntries(this.layouts),
            ...this.requirePublishedRuntime(),
            scopedLayoutCount: this.scopedLayoutCount,
            viewports: this.viewports.map((viewport) => ({ ...viewport })),
            artifact: this.artifact
                ? { ...this.artifact }
                : (() => {
                      throw new Error('Shadow artifact paths are unavailable')
                  })()
        }
    }
}
