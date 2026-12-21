import type {
    PlayCanvasBrowserAdapterDescriptor,
    PlayCanvasRuntimeRoomPolicyFactory,
    PlayCanvasRuntimeSceneConfig,
    PlayCanvasRuntimeSceneResolver
} from '@teknokomo/platformo-react-contracts/playcanvas/host'
import type { SuiteDataTransferAllowlist } from '@teknokomo/platformo-react-contracts/archive'
import type { EconomyAsteroidState, EconomyMarketEntry, EconomyMiningChunk, EconomyTradeRequest } from '@universo-react/types'
import { PLAYCANVAS_HOST_CONTRACT_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import { z } from 'zod'

export const PRODUCT_RUNTIME_BROWSER_UI_ABI_VERSION = 1 as const
export const MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES = 4 * 1024 * 1024

export const productRuntimeBrowserUiArtifactDescriptorSchema = z
    .object({
        artifactType: z.literal('mmoomm-browser-ui'),
        browserUiAbiVersion: z.literal(PRODUCT_RUNTIME_BROWSER_UI_ABI_VERSION),
        productId: z
            .string()
            .min(1)
            .max(128)
            .refine((value) => value === value.trim()),
        productVersion: z
            .string()
            .min(1)
            .max(80)
            .refine((value) => value === value.trim()),
        hostContractVersion: z.literal(PLAYCANVAS_HOST_CONTRACT_VERSION),
        moduleFormat: z.literal('esm'),
        artifactHash: z.string().regex(/^[a-f0-9]{64}$/u)
    })
    .strict()

export type ProductRuntimeBrowserUiArtifactDescriptor = Readonly<z.infer<typeof productRuntimeBrowserUiArtifactDescriptorSchema>>

type ProductRuntimeAdapterSuiteDataTransferRecordField = Readonly<SuiteDataTransferAllowlist[number]['recordSchema']['fields'][number]>

export type ProductRuntimeAdapterSuiteDataTransferAllowlistEntry = Readonly<
    Omit<
        SuiteDataTransferAllowlist[number],
        'schema' | 'recordSchema' | 'allowedSourceScopeKinds' | 'allowedTargetScopes' | 'allowedTargetOwnerRoles'
    > & {
        schema: Readonly<SuiteDataTransferAllowlist[number]['schema']>
        recordSchema: Readonly<{ fields: readonly ProductRuntimeAdapterSuiteDataTransferRecordField[] }>
        allowedSourceScopeKinds: readonly SuiteDataTransferAllowlist[number]['allowedSourceScopeKinds'][number][]
        allowedTargetScopes: readonly SuiteDataTransferAllowlist[number]['allowedTargetScopes'][number][]
        allowedTargetOwnerRoles: readonly SuiteDataTransferAllowlist[number]['allowedTargetOwnerRoles'][number][]
    }
>

export type ProductRuntimeSuiteDataTransferResult<T> =
    | Readonly<{ ok: true; value: T; changed?: boolean }>
    | Readonly<{ ok: false; code: string }>

const suiteDataTransferBindingCodenameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{0,127}$/u)

export const productRuntimeSuiteDataTransferStorageBindingSchema = z.strictObject({
    objectCodename: suiteDataTransferBindingCodenameSchema,
    ownerFieldCodename: suiteDataTransferBindingCodenameSchema,
    revisionFieldCodename: suiteDataTransferBindingCodenameSchema,
    stateFieldCodename: suiteDataTransferBindingCodenameSchema
})

export type ProductRuntimeSuiteDataTransferStorageBinding = Readonly<z.infer<typeof productRuntimeSuiteDataTransferStorageBindingSchema>>

export interface ProductRuntimeSuiteDataTransferCodec {
    readonly storageBinding: ProductRuntimeSuiteDataTransferStorageBinding
    projectSourceRecord(
        input: Readonly<{
            sourceRow: Readonly<{ id: string; fields: Readonly<Record<string, unknown>> }>
            authenticatedSourceOwnerId: string
        }>
    ): ProductRuntimeSuiteDataTransferResult<Readonly<Record<string, unknown>>>
    mergeTargetRecord(
        input: Readonly<{
            record: Readonly<Record<string, unknown>>
            authenticatedTargetOwnerId: string
            targetState: unknown | null
        }>
    ): ProductRuntimeSuiteDataTransferResult<unknown>
}

export interface ProductRuntimeBrowserUiArtifact {
    descriptor: ProductRuntimeBrowserUiArtifactDescriptor
    bytes: Buffer
}

export interface ProductRuntimeAdapterManifest {
    productId: string
    productVersion: string
    protocolVersion: number
    schemaFingerprint: string
    /** Metahub source namespaces that must be present exactly once in a trusted suite archive. */
    suiteArchiveSources?: readonly Readonly<{ namespace: string }>[]
    /** Product-owned datasets this exact trusted adapter revision permits the host to transfer. */
    readonly suiteDataTransferAllowlist?: readonly ProductRuntimeAdapterSuiteDataTransferAllowlistEntry[]
    artifactHash?: string
    browserAdapter?: {
        artifactPath: string
        adapterAbiVersion: number
    }
    browserUi?: {
        artifactPath: string
        descriptor: ProductRuntimeBrowserUiArtifactDescriptor
    }
}

export interface ProductRuntimeBrowserAdapterArtifact {
    descriptor: PlayCanvasBrowserAdapterDescriptor
    bytes: Buffer
}

export interface ProductRuntimeMetahubArchiveSnapshotPreparation {
    snapshot: Readonly<Record<string, unknown>>
    trustedRootSections: readonly string[]
    trustedContentPaths: readonly (readonly (string | number)[])[]
}

export interface ProductRuntimeSceneMetadataProjectionInput {
    metadata: unknown
    entities: readonly unknown[]
}

export type ProductRuntimeEconomyPolicyResult<T> = { ok: true; value: T } | { ok: false; code: string }
export const isProductRuntimeEconomyPolicySuccess = <T>(result: ProductRuntimeEconomyPolicyResult<T>): result is { ok: true; value: T } =>
    result.ok === true
export const unwrapProductRuntimeEconomyPolicyResult = <T>(
    result: ProductRuntimeEconomyPolicyResult<T>,
    onFailure: (code: string) => never
): T => (result.ok === true ? result.value : onFailure(result.code))
export type ProductRuntimeEconomyPosition = Readonly<{ x: number; y: number; z: number }>

export interface ProductRuntimeEconomyPolicy {
    readonly marketNomenclatureCodes: readonly string[]
    readonly defaultMiningResourceCode: string
    readonly miningOperationKind: string
    resolveNomenclatureUnit(nomenclatureCode: string, unit: string | null): string
    buildMarketEntries(
        nomenclature: readonly Readonly<{ code: string; name: string; unit: string | null }>[],
        prices: Readonly<Record<string, number>>
    ): ProductRuntimeEconomyPolicyResult<EconomyMarketEntry[]>
    summarizeCargo(rows: readonly Readonly<{ nomenclatureCode: string; quantity: number; massPerUnitKg: number }>[]): Readonly<{
        quantities: readonly Readonly<{
            nomenclatureCode: string
            quantity: number
            massPerUnitKg: number
            massKg: number
        }>[]
        quantityByCode: Readonly<Record<string, number>>
        usedKg: number
    }>
    isWithinMarketRadius(
        shipPosition: ProductRuntimeEconomyPosition | null,
        stationPositions: readonly ProductRuntimeEconomyPosition[],
        marketRadiusMeters: number
    ): boolean
    evaluateTrade(
        input: Readonly<{
            kind: 'buy' | 'sell'
            request: Pick<EconomyTradeRequest, 'nomenclatureCode' | 'quantity'>
            nomenclature: Readonly<{ code: string; massPerUnitKg: number }> | null
            marketEntry: Pick<EconomyMarketEntry, 'nomenclatureCode' | 'side' | 'price'> | null
            atStation: boolean
            marketEnabled: boolean | null
            walletBalance: number
            cargoQuantityByCode: Readonly<Record<string, number>>
            cargoUsedKg: number
            maxCargoMassKg: number
        }>
    ): ProductRuntimeEconomyPolicyResult<
        Readonly<{
            operationTypeCode: 'Buy' | 'Sell'
            operationKind: 'Buy' | 'Sell'
            quantity: number
            unitPrice: number
            totalPrice: number
        }>
    >
    validateMiningConfig(
        config: Readonly<{
            miningRadiusMeters: number
            miningCooldownMs: number
            chunksPerHitMin: number
            chunksPerHitMax: number
            chunkMassMinKg: number
            chunkMassMaxKg: number
            chunkMassSkew: number
            chunkVisualLifetimeMs: number
            statePollMs: number
        }>
    ): ProductRuntimeEconomyPolicyResult<void>
    evaluateMiningFire(
        input: Readonly<{
            asteroid: (EconomyAsteroidState & Readonly<{ chunkMinKg?: number | null; chunkMaxKg?: number | null }>) | null
            shipPosition: ProductRuntimeEconomyPosition | null
            config: Readonly<{
                miningRadiusMeters: number
                miningCooldownMs: number
                chunksPerHitMin: number
                chunksPerHitMax: number
                chunkMassMinKg: number
                chunkMassMaxKg: number
                chunkMassSkew: number
                chunkVisualLifetimeMs: number
                statePollMs: number
            }>
            lastMinedAtMs: number | null
            nowMs: number
            cargoUsedKg: number
            cargoCapacityKg: number
            random: () => number
        }>
    ): ProductRuntimeEconomyPolicyResult<
        Readonly<{
            operationTypeCode: 'Mine'
            operationKind: 'Mine'
            nomenclatureCode: 'ORE'
            asteroidCode: string
            quantity: number
            unitPrice: 0
            totalPrice: 0
            chunks: EconomyMiningChunk[]
            remainingQuantityKg: number
            asteroidStatus: 'Active' | 'Depleted'
            capacityKg: number
        }>
    >
    roundMiningMass(value: number): number
}

/** Trusted product-owned rules attached to the neutral runtime host. */
export interface ProductRuntimeAdapter {
    /** Adapter registration ABI; independent of the neutral room-policy ABI. */
    readonly policyVersion: 1
    manifest: ProductRuntimeAdapterManifest
    createRoomPolicy: PlayCanvasRuntimeRoomPolicyFactory
    /** Projects untrusted manifest metadata at the trusted product boundary. */
    normalizePlayCanvasRuntimeManifestMetadata?: (metadata: unknown) => Record<string, unknown> | undefined
    /** Projects Editor scene metadata from bounded, script-free entity summaries. */
    projectEditorSceneMetadata?: (input: ProductRuntimeSceneMetadataProjectionInput) => unknown
    /** Product-owned pure economy and mining decisions; persistence stays in Platformo. */
    createEconomyPolicy?: () => ProductRuntimeEconomyPolicy
    /** Projects product-owned scene metadata into a neutral host DTO. */
    resolveRuntimeSceneConfig?: PlayCanvasRuntimeSceneResolver['resolveRuntimeSceneConfig']
    /** Verifies exact product-owned authoring sources and removes derived archive artifacts before restore. */
    prepareSuiteArchiveMetahubSnapshot?: (
        snapshot: Readonly<Record<string, unknown>>
    ) => ProductRuntimeMetahubArchiveSnapshotPreparation | undefined
    /** Product-owned record projection/merge functions for manifest-allowlisted datasets. */
    readonly suiteDataTransferCodecs?: Readonly<Record<string, ProductRuntimeSuiteDataTransferCodec>>
}

export interface ResolvedProductRuntimeScene {
    manifest: ProductRuntimeAdapterManifest
    scene: PlayCanvasRuntimeSceneConfig
    productConfiguration: unknown
}

export interface ResolvedProductRuntimeEconomyPolicy {
    manifest: ProductRuntimeAdapterManifest
    policy: ProductRuntimeEconomyPolicy
}
