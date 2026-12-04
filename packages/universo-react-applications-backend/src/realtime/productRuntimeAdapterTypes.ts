import type {
    PlayCanvasBrowserAdapterDescriptor,
    PlayCanvasRuntimeRoomPolicyFactory,
    PlayCanvasRuntimeSceneConfig,
    PlayCanvasRuntimeSceneResolver
} from '@teknokomo/platformo-react-contracts/playcanvas/host'
import type { EconomyAsteroidState, EconomyMarketEntry, EconomyMiningChunk, EconomyTradeRequest } from '@universo-react/types'

export interface ProductRuntimeAdapterManifest {
    productId: string
    productVersion: string
    protocolVersion: number
    schemaFingerprint: string
    artifactHash?: string
    browserAdapter?: {
        artifactPath: string
        adapterAbiVersion: number
    }
}

export interface ProductRuntimeBrowserAdapterArtifact {
    descriptor: PlayCanvasBrowserAdapterDescriptor
    bytes: Buffer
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
