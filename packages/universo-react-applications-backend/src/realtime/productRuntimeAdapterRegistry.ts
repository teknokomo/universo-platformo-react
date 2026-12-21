import { createHash } from 'crypto'
import { suiteDataTransferAllowlistSchema } from '@teknokomo/platformo-react-contracts/archive'
import type { PlayCanvasRuntimeRoomPolicy, PlayCanvasRuntimeSceneConfig } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import type {
    ProductRuntimeAdapter,
    ProductRuntimeBrowserAdapterArtifact,
    ProductRuntimeBrowserUiArtifact,
    ProductRuntimeBrowserUiArtifactDescriptor,
    ProductRuntimeEconomyPolicy,
    ProductRuntimeAdapterSuiteDataTransferAllowlistEntry,
    ProductRuntimeSuiteDataTransferStorageBinding,
    ProductRuntimeSuiteDataTransferCodec,
    ResolvedProductRuntimeEconomyPolicy,
    ResolvedProductRuntimeScene
} from './productRuntimeAdapterTypes'
import {
    MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES,
    productRuntimeBrowserUiArtifactDescriptorSchema
} from './productRuntimeAdapterTypes'
import { productRuntimeSuiteDataTransferStorageBindingSchema } from './productRuntimeAdapterTypes'
import { consumeVerifiedProductRuntimeAdapterAttestation } from './productRuntimeArtifactAttestation'
import type { ProductRuntimeAdapterProvenanceAttestation } from './productRuntimeArtifactAttestation'

export type {
    ProductRuntimeAdapter,
    ProductRuntimeAdapterManifest,
    ProductRuntimeBrowserAdapterArtifact,
    ProductRuntimeBrowserUiArtifact,
    ProductRuntimeBrowserUiArtifactDescriptor,
    ProductRuntimeEconomyPolicy,
    ProductRuntimeMetahubArchiveSnapshotPreparation,
    ProductRuntimeSceneMetadataProjectionInput,
    ProductRuntimeSuiteDataTransferCodec,
    ProductRuntimeSuiteDataTransferResult,
    ResolvedProductRuntimeEconomyPolicy,
    ResolvedProductRuntimeScene
} from './productRuntimeAdapterTypes'
export type { ProductRuntimeAdapterProvenanceAttestation } from './productRuntimeArtifactAttestation'
export type {
    PlayCanvasRuntimeRoomCapabilities,
    PlayCanvasRuntimeRoomClient,
    PlayCanvasRuntimeRoomContext,
    PlayCanvasRuntimeRoomPolicy,
    PlayCanvasRuntimeRoomPolicyFactory,
    PlayCanvasRuntimeSceneConfig,
    PlayCanvasVector3Like
} from '@teknokomo/platformo-react-contracts/playcanvas/host'

export class ProductRuntimeAdapterError extends Error {
    readonly code:
        | 'PRODUCT_ADAPTER_NOT_FOUND'
        | 'PRODUCT_ADAPTER_VERSION_MISMATCH'
        | 'PRODUCT_ADAPTER_PROTOCOL_MISMATCH'
        | 'PRODUCT_ADAPTER_SCHEMA_MISMATCH'
        | 'PRODUCT_ADAPTER_POLICY_MISMATCH'
        | 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        | 'PRODUCT_ADAPTER_PROVENANCE_MISMATCH'
        | 'PRODUCT_ADAPTER_CONFIGURATION_INVALID'
    readonly statusCode: number

    constructor(code: ProductRuntimeAdapterError['code']) {
        super(code)
        this.name = 'ProductRuntimeAdapterError'
        this.code = code
        this.statusCode =
            code === 'PRODUCT_ADAPTER_NOT_FOUND'
                ? 404
                : code === 'PRODUCT_ADAPTER_PROTOCOL_MISMATCH'
                ? 426
                : code === 'PRODUCT_ADAPTER_PROVENANCE_MISMATCH'
                ? 403
                : code === 'PRODUCT_ADAPTER_CONFIGURATION_INVALID'
                ? 400
                : 409
    }
}

const REQUIRED_POLICY_METHODS = [
    'onCreate',
    'onJoin',
    'onDrop',
    'onReconnect',
    'onLeave',
    'onMessage',
    'onTick',
    'onDispose',
    'resolveParticipantContext'
] as const

const hasExactProductIdentitySelector = (metadata: unknown, productId: string): boolean => {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false
    try {
        const descriptor = Object.getOwnPropertyDescriptor(metadata, 'productId')
        return Boolean(descriptor && descriptor.enumerable && 'value' in descriptor && descriptor.value === productId)
    } catch {
        return false
    }
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

const cloneAndFreezeSuiteDataTransferAllowlist = (
    value: unknown
): readonly ProductRuntimeAdapterSuiteDataTransferAllowlistEntry[] | undefined => {
    if (value === undefined) return undefined
    if (typeof suiteDataTransferAllowlistSchema?.safeParse !== 'function') {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
    }
    const parsed = suiteDataTransferAllowlistSchema.safeParse(value)
    if (!parsed.success) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')

    return Object.freeze(
        parsed.data.map((entry) => {
            return Object.freeze({
                ...entry,
                schema: Object.freeze({ ...entry.schema }),
                recordSchema: Object.freeze({
                    ...entry.recordSchema,
                    fields: Object.freeze(entry.recordSchema.fields.map((field) => Object.freeze({ ...field })))
                }),
                allowedSourceScopeKinds: Object.freeze([...entry.allowedSourceScopeKinds]),
                allowedTargetScopes: Object.freeze([...entry.allowedTargetScopes]),
                allowedTargetOwnerRoles: Object.freeze([...entry.allowedTargetOwnerRoles])
            })
        })
    )
}

const cloneAndFreezeSuiteDataTransferCodecs = (
    value: unknown,
    allowlist: readonly ProductRuntimeAdapterSuiteDataTransferAllowlistEntry[] | undefined
): Readonly<Record<string, ProductRuntimeSuiteDataTransferCodec>> | undefined => {
    if (value === undefined) return undefined
    if (!isPlainRecord(value) || !allowlist) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')

    const allowedDatasetKeys = new Set(allowlist.map(({ datasetKey }) => datasetKey))
    const registered: Record<string, ProductRuntimeSuiteDataTransferCodec> = Object.create(null)
    for (const datasetKey of Object.keys(value)) {
        const codecDescriptor = Object.getOwnPropertyDescriptor(value, datasetKey)
        if (!allowedDatasetKeys.has(datasetKey) || !codecDescriptor || !codecDescriptor.enumerable || !('value' in codecDescriptor)) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
        }
        const candidate = codecDescriptor.value
        if (!isPlainRecord(candidate) || !exactDataTransferCodecKeys(candidate)) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
        }
        const storageBindingDescriptor = Object.getOwnPropertyDescriptor(candidate, 'storageBinding')
        const storageBinding =
            storageBindingDescriptor && 'value' in storageBindingDescriptor
                ? productRuntimeSuiteDataTransferStorageBindingSchema.safeParse(storageBindingDescriptor.value)
                : null
        const projectSourceRecord = Object.getOwnPropertyDescriptor(candidate, 'projectSourceRecord')?.value
        const mergeTargetRecord = Object.getOwnPropertyDescriptor(candidate, 'mergeTargetRecord')?.value
        if (!storageBinding?.success || typeof projectSourceRecord !== 'function' || typeof mergeTargetRecord !== 'function') {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
        }
        const immutableStorageBinding: ProductRuntimeSuiteDataTransferStorageBinding = Object.freeze({ ...storageBinding.data })
        registered[datasetKey] = Object.freeze({
            storageBinding: immutableStorageBinding,
            projectSourceRecord,
            mergeTargetRecord
        })
    }
    return Object.freeze(registered)
}

const exactDataTransferCodecKeys = (value: Record<string, unknown>): boolean => {
    const keys = Object.keys(value)
    return (
        keys.length === 3 && keys.includes('storageBinding') && keys.includes('projectSourceRecord') && keys.includes('mergeTargetRecord')
    )
}

const REQUIRED_ECONOMY_POLICY_METHODS = [
    'resolveNomenclatureUnit',
    'buildMarketEntries',
    'summarizeCargo',
    'isWithinMarketRadius',
    'evaluateTrade',
    'validateMiningConfig',
    'evaluateMiningFire',
    'roundMiningMass'
] as const

/** Rejects partial or malformed policy objects before they reach a runtime route. */
export const assertProductRuntimeEconomyPolicy = (policy: unknown): ProductRuntimeEconomyPolicy => {
    if (!isPlainRecord(policy) || REQUIRED_ECONOMY_POLICY_METHODS.some((method) => typeof policy[method] !== 'function')) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
    }
    const marketNomenclatureCodes = policy.marketNomenclatureCodes
    if (
        typeof policy.defaultMiningResourceCode !== 'string' ||
        policy.defaultMiningResourceCode.length === 0 ||
        policy.defaultMiningResourceCode.length > 64 ||
        typeof policy.miningOperationKind !== 'string' ||
        policy.miningOperationKind.length === 0 ||
        policy.miningOperationKind.length > 64 ||
        !Array.isArray(marketNomenclatureCodes) ||
        marketNomenclatureCodes.length === 0 ||
        marketNomenclatureCodes.length > 64 ||
        marketNomenclatureCodes.some((code) => typeof code !== 'string' || code.length === 0 || code.length > 64) ||
        new Set(marketNomenclatureCodes).size !== marketNomenclatureCodes.length
    ) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
    }
    return Object.freeze({
        ...policy,
        marketNomenclatureCodes: Object.freeze([...marketNomenclatureCodes])
    }) as unknown as ProductRuntimeEconomyPolicy
}

/** Validates a factory result before any product code participates in a room. */
export const assertProductRoomPolicy = (policy: unknown): PlayCanvasRuntimeRoomPolicy => {
    if (
        !policy ||
        typeof policy !== 'object' ||
        (policy as { policyVersion?: unknown }).policyVersion !== 1 ||
        REQUIRED_POLICY_METHODS.some((method) => typeof (policy as Record<string, unknown>)[method] !== 'function')
    ) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
    }
    return policy as PlayCanvasRuntimeRoomPolicy
}

/** One verified adapter per product identity for this server process. */
export class ProductRuntimeAdapterRegistry {
    private readonly adapters = new Map<
        string,
        {
            adapter: ProductRuntimeAdapter
            browserArtifact?: ProductRuntimeBrowserAdapterArtifact
            browserUiArtifact?: ProductRuntimeBrowserUiArtifact
            provenance?: ProductRuntimeAdapterProvenanceAttestation
        }
    >()

    register(
        adapter: ProductRuntimeAdapter,
        browserArtifact?: ProductRuntimeBrowserAdapterArtifact,
        browserUiArtifact?: ProductRuntimeBrowserUiArtifact
    ): void {
        if (
            !adapter?.manifest ||
            adapter.policyVersion !== 1 ||
            typeof adapter.createRoomPolicy !== 'function' ||
            (adapter.normalizePlayCanvasRuntimeManifestMetadata !== undefined &&
                typeof adapter.normalizePlayCanvasRuntimeManifestMetadata !== 'function') ||
            (adapter.projectEditorSceneMetadata !== undefined && typeof adapter.projectEditorSceneMetadata !== 'function') ||
            (adapter.createEconomyPolicy !== undefined && typeof adapter.createEconomyPolicy !== 'function') ||
            (adapter.resolveRuntimeSceneConfig !== undefined && typeof adapter.resolveRuntimeSceneConfig !== 'function') ||
            (adapter.prepareSuiteArchiveMetahubSnapshot !== undefined &&
                typeof adapter.prepareSuiteArchiveMetahubSnapshot !== 'function') ||
            typeof adapter.manifest.productId !== 'string' ||
            !adapter.manifest.productId.trim() ||
            adapter.manifest.productId.length > 128 ||
            typeof adapter.manifest.productVersion !== 'string' ||
            !adapter.manifest.productVersion.trim() ||
            adapter.manifest.productVersion.length > 80 ||
            !Number.isSafeInteger(adapter.manifest.protocolVersion) ||
            adapter.manifest.protocolVersion <= 0 ||
            typeof adapter.manifest.schemaFingerprint !== 'string' ||
            !adapter.manifest.schemaFingerprint.trim() ||
            adapter.manifest.schemaFingerprint.length > 512
        ) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
        }
        if (
            browserArtifact &&
            (browserArtifact.descriptor.productId !== adapter.manifest.productId ||
                browserArtifact.descriptor.productVersion !== adapter.manifest.productVersion ||
                browserArtifact.descriptor.protocolVersion !== adapter.manifest.protocolVersion ||
                browserArtifact.descriptor.schemaFingerprint !== adapter.manifest.schemaFingerprint ||
                browserArtifact.descriptor.adapterAbiVersion !== adapter.manifest.browserAdapter?.adapterAbiVersion ||
                !/^[a-f0-9]{64}$/u.test(browserArtifact.descriptor.artifactHash) ||
                browserArtifact.bytes.length === 0)
        ) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        if (
            adapter.manifest.browserAdapter &&
            (!browserArtifact ||
                !/^[a-f0-9]{64}$/u.test(adapter.manifest.artifactHash ?? '') ||
                adapter.manifest.artifactHash !== browserArtifact.descriptor.artifactHash)
        ) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        const browserUiManifest = adapter.manifest.browserUi
        if ((adapter.manifest.browserUi !== undefined && !browserUiManifest) || browserUiManifest || browserUiArtifact) {
            const manifestDescriptor = productRuntimeBrowserUiArtifactDescriptorSchema.safeParse(browserUiManifest?.descriptor)
            const artifactDescriptor = productRuntimeBrowserUiArtifactDescriptorSchema.safeParse(browserUiArtifact?.descriptor)
            if (
                !browserUiManifest ||
                typeof browserUiManifest.artifactPath !== 'string' ||
                !browserUiManifest.artifactPath.trim() ||
                browserUiManifest.artifactPath !== browserUiManifest.artifactPath.trim() ||
                !browserUiArtifact ||
                !Buffer.isBuffer(browserUiArtifact.bytes) ||
                browserUiArtifact.bytes.length === 0 ||
                browserUiArtifact.bytes.length > MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES ||
                !manifestDescriptor.success ||
                !artifactDescriptor.success ||
                JSON.stringify(manifestDescriptor.data) !== JSON.stringify(artifactDescriptor.data) ||
                artifactDescriptor.data.productId !== adapter.manifest.productId ||
                artifactDescriptor.data.productVersion !== adapter.manifest.productVersion ||
                createHash('sha256').update(browserUiArtifact.bytes).digest('hex') !== artifactDescriptor.data.artifactHash
            ) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
            }
        }
        const current = this.adapters.get(adapter.manifest.productId)?.adapter
        if (current && current.manifest.productVersion !== adapter.manifest.productVersion) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_VERSION_MISMATCH')
        }
        if (current && current.manifest.protocolVersion !== adapter.manifest.protocolVersion) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_PROTOCOL_MISMATCH')
        }
        if (current && current.manifest.schemaFingerprint !== adapter.manifest.schemaFingerprint) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_SCHEMA_MISMATCH')
        }

        const suiteDataTransferAllowlist = cloneAndFreezeSuiteDataTransferAllowlist(adapter.manifest.suiteDataTransferAllowlist)
        const suiteDataTransferCodecs = cloneAndFreezeSuiteDataTransferCodecs(adapter.suiteDataTransferCodecs, suiteDataTransferAllowlist)
        const registeredAdapter = Object.freeze({
            ...adapter,
            ...(suiteDataTransferCodecs ? { suiteDataTransferCodecs } : {}),
            manifest: Object.freeze({
                ...adapter.manifest,
                ...(suiteDataTransferAllowlist ? { suiteDataTransferAllowlist } : {}),
                ...(adapter.manifest.browserAdapter ? { browserAdapter: Object.freeze({ ...adapter.manifest.browserAdapter }) } : {}),
                ...(adapter.manifest.browserUi
                    ? {
                          browserUi: Object.freeze({
                              ...adapter.manifest.browserUi,
                              descriptor: Object.freeze({ ...adapter.manifest.browserUi.descriptor })
                          })
                      }
                    : {})
            })
        }) as ProductRuntimeAdapter
        this.adapters.set(adapter.manifest.productId, {
            adapter: registeredAdapter,
            ...(browserArtifact
                ? {
                      browserArtifact: {
                          descriptor: { ...browserArtifact.descriptor },
                          bytes: Buffer.from(browserArtifact.bytes)
                      }
                  }
                : {}),
            ...(browserUiArtifact
                ? {
                      browserUiArtifact: {
                          descriptor: Object.freeze({ ...browserUiArtifact.descriptor }),
                          bytes: Buffer.from(browserUiArtifact.bytes)
                      }
                  }
                : {})
        })
    }

    /** Registers only the exact adapter instance bound by the trusted loader. */
    registerLoadedAdapter(
        adapter: ProductRuntimeAdapter,
        browserArtifact: ProductRuntimeBrowserAdapterArtifact | undefined,
        browserUiArtifact: ProductRuntimeBrowserUiArtifact | undefined
    ): ProductRuntimeAdapter {
        const sourceAttestation = consumeVerifiedProductRuntimeAdapterAttestation(adapter)
        if (
            !sourceAttestation ||
            sourceAttestation.productId !== adapter.manifest.productId ||
            sourceAttestation.productVersion !== adapter.manifest.productVersion ||
            sourceAttestation.protocolVersion !== adapter.manifest.protocolVersion ||
            sourceAttestation.schemaFingerprint !== adapter.manifest.schemaFingerprint ||
            sourceAttestation.packageVersion !== adapter.manifest.productVersion ||
            sourceAttestation.adapterArtifactSha256 !== (browserArtifact?.descriptor.artifactHash ?? null)
        ) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }

        const productId = adapter.manifest.productId
        const previousRecord = this.adapters.get(productId)
        this.register(adapter, browserArtifact, browserUiArtifact)
        const record = this.adapters.get(productId)
        const registeredAdapter = record?.adapter
        const registeredManifest = registeredAdapter?.manifest
        const registeredArtifactSha256 = registeredManifest?.browserAdapter ? registeredManifest.artifactHash ?? null : null
        if (
            !record ||
            !registeredManifest ||
            registeredManifest.productId !== sourceAttestation.productId ||
            registeredManifest.productVersion !== sourceAttestation.productVersion ||
            registeredManifest.protocolVersion !== sourceAttestation.protocolVersion ||
            registeredManifest.schemaFingerprint !== sourceAttestation.schemaFingerprint ||
            registeredArtifactSha256 !== sourceAttestation.adapterArtifactSha256
        ) {
            if (previousRecord) this.adapters.set(productId, previousRecord)
            else this.adapters.delete(productId)
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        this.adapters.set(productId, { ...record, provenance: sourceAttestation })
        return record.adapter
    }

    /** Returns provenance only for the exact adapter instance held by this registry. */
    resolveVerifiedArtifactProvenance(adapter: ProductRuntimeAdapter): ProductRuntimeAdapterProvenanceAttestation | undefined {
        if (!adapter?.manifest || typeof adapter.manifest.productId !== 'string') return undefined
        const record = this.adapters.get(adapter.manifest.productId)
        if (record?.adapter !== adapter) return undefined
        return record.provenance
    }

    resolveVersion(productId: string, productVersion: string): ProductRuntimeAdapter {
        const adapter = this.adapters.get(productId)?.adapter
        if (!adapter) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
        if (adapter.manifest.productVersion !== productVersion) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_VERSION_MISMATCH')
        }
        return adapter
    }

    resolveBrowserArtifact(descriptor: ProductRuntimeBrowserAdapterArtifact['descriptor']): ProductRuntimeBrowserAdapterArtifact {
        const adapter = this.resolve(
            descriptor.productId,
            descriptor.productVersion,
            descriptor.protocolVersion,
            descriptor.schemaFingerprint
        )
        const record = this.adapters.get(adapter.manifest.productId)?.browserArtifact
        if (
            !record ||
            record.descriptor.adapterAbiVersion !== descriptor.adapterAbiVersion ||
            record.descriptor.artifactHash !== descriptor.artifactHash
        ) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        return { descriptor: { ...record.descriptor }, bytes: Buffer.from(record.bytes) }
    }

    resolveBrowserDescriptorForManifestMetadata(metadata: unknown): ProductRuntimeBrowserAdapterArtifact['descriptor'] | undefined {
        for (const { adapter, browserArtifact } of this.adapters.values()) {
            if (
                !browserArtifact ||
                !adapter.normalizePlayCanvasRuntimeManifestMetadata ||
                !hasExactProductIdentitySelector(metadata, adapter.manifest.productId)
            ) {
                continue
            }
            try {
                if (adapter.normalizePlayCanvasRuntimeManifestMetadata(metadata)) return { ...browserArtifact.descriptor }
            } catch {
                // Untrusted manifest metadata must not select a product adapter.
            }
        }
        return undefined
    }

    resolveBrowserUiDescriptorForManifestMetadata(metadata: unknown): ProductRuntimeBrowserUiArtifactDescriptor | undefined {
        for (const { adapter, browserUiArtifact } of this.adapters.values()) {
            if (
                !browserUiArtifact ||
                !adapter.normalizePlayCanvasRuntimeManifestMetadata ||
                !hasExactProductIdentitySelector(metadata, adapter.manifest.productId)
            ) {
                continue
            }
            try {
                const normalized = adapter.normalizePlayCanvasRuntimeManifestMetadata(metadata)
                if (!isPlainRecord(normalized) || normalized.productId !== adapter.manifest.productId) continue
                return { ...browserUiArtifact.descriptor }
            } catch {
                // Untrusted manifest metadata must not select a product adapter.
            }
        }
        return undefined
    }

    resolveBrowserUiArtifact(descriptor: ProductRuntimeBrowserUiArtifactDescriptor): ProductRuntimeBrowserUiArtifact {
        const parsedDescriptor = productRuntimeBrowserUiArtifactDescriptorSchema.safeParse(descriptor)
        if (!parsedDescriptor.success) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        const adapter = this.resolveVersion(parsedDescriptor.data.productId, parsedDescriptor.data.productVersion)
        const record = this.adapters.get(adapter.manifest.productId)?.browserUiArtifact
        if (
            !record ||
            JSON.stringify(record.descriptor) !== JSON.stringify(parsedDescriptor.data) ||
            createHash('sha256').update(record.bytes).digest('hex') !== parsedDescriptor.data.artifactHash
        ) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        return { descriptor: { ...record.descriptor }, bytes: Buffer.from(record.bytes) }
    }

    resolveRuntimeSceneConfigFromManifestMetadata(metadata: unknown): ResolvedProductRuntimeScene | undefined {
        const matches: ResolvedProductRuntimeScene[] = []
        for (const { adapter } of this.adapters.values()) {
            const resolver = adapter.resolveRuntimeSceneConfig
            const normalize = adapter.normalizePlayCanvasRuntimeManifestMetadata
            if (!resolver || !normalize || !hasExactProductIdentitySelector(metadata, adapter.manifest.productId)) continue
            try {
                const productConfiguration = normalize(metadata)
                if (!productConfiguration) continue
                if (!isPlainRecord(productConfiguration)) {
                    throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
                }
                const scene: PlayCanvasRuntimeSceneConfig | undefined = resolver(metadata)
                if (scene === undefined) continue
                if (!isPlainRecord(scene) || (scene.objects !== undefined && !Array.isArray(scene.objects))) {
                    throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
                }
                matches.push({
                    manifest: { ...adapter.manifest },
                    scene,
                    productConfiguration: Object.freeze({ ...productConfiguration })
                })
            } catch (error) {
                if (error instanceof ProductRuntimeAdapterError) throw error
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
            }
        }
        if (matches.length > 1) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
        return matches[0]
    }

    /**
     * Resolves product economy policy only from the persisted manifest's exact
     * product selector and the adapter registered from the trusted artifact.
     */
    resolveEconomyPolicyFromManifestMetadata(metadata: unknown): ResolvedProductRuntimeEconomyPolicy | undefined {
        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined
        let productId: unknown
        try {
            const descriptor = Object.getOwnPropertyDescriptor(metadata, 'productId')
            if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return undefined
            productId = descriptor.value
        } catch {
            return undefined
        }
        if (typeof productId !== 'string' || productId.length === 0 || productId.length > 128) return undefined

        const adapter = this.adapters.get(productId)?.adapter
        if (!adapter) return undefined
        if (!adapter.createEconomyPolicy || !adapter.normalizePlayCanvasRuntimeManifestMetadata) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
        }

        try {
            const normalized = adapter.normalizePlayCanvasRuntimeManifestMetadata(metadata)
            if (
                !isPlainRecord(normalized) ||
                normalized.productId !== adapter.manifest.productId ||
                adapter.manifest.productId !== productId
            ) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
            }
            const policy = assertProductRuntimeEconomyPolicy(adapter.createEconomyPolicy())
            return { manifest: { ...adapter.manifest }, policy }
        } catch (error) {
            if (error instanceof ProductRuntimeAdapterError) throw error
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
        }
    }

    resolve(productId: string, productVersion: string, protocolVersion: number, schemaFingerprint: string): ProductRuntimeAdapter {
        const adapter = this.resolveVersion(productId, productVersion)
        if (adapter.manifest.protocolVersion !== protocolVersion) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_PROTOCOL_MISMATCH')
        }
        if (adapter.manifest.schemaFingerprint !== schemaFingerprint) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_SCHEMA_MISMATCH')
        }
        return adapter
    }

    list(): ProductRuntimeAdapter[] {
        return [...this.adapters.values()].map(({ adapter }) => adapter)
    }
}
