import type { ProductRuntimeEconomyPolicy } from '../../realtime/productRuntimeAdapterTypes'

type TradeInput = Parameters<ProductRuntimeEconomyPolicy['evaluateTrade']>[0]
type MiningConfig = Parameters<ProductRuntimeEconomyPolicy['validateMiningConfig']>[0]
type MiningInput = Parameters<ProductRuntimeEconomyPolicy['evaluateMiningFire']>[0]

export type RuntimeEconomyPolicyFixtureOptions = Readonly<{
    pricesByNomenclature?: Readonly<Record<string, number>>
    marketSidesByNomenclature?: Readonly<Record<string, 'buy' | 'sell'>>
    evaluateTrade?: ProductRuntimeEconomyPolicy['evaluateTrade']
    validateMiningConfig?: ProductRuntimeEconomyPolicy['validateMiningConfig']
    evaluateMiningFire?: ProductRuntimeEconomyPolicy['evaluateMiningFire']
}>

const roundFixtureMass = (value: number): number => Math.round(value * 10) / 10

/**
 * A deliberately neutral policy double for Platformo persistence tests.
 * Product rule decisions are tested in the product repository; these tests
 * supply deterministic intents while exercising host authorization, SQL,
 * transactions, idempotency and ledger behavior.
 */
export const createRuntimeEconomyPolicyFixture = (options: RuntimeEconomyPolicyFixtureOptions = {}): ProductRuntimeEconomyPolicy => {
    const pricesByNomenclature = options.pricesByNomenclature ?? { ORE: 10, FUEL: 5 }
    const marketSidesByNomenclature = options.marketSidesByNomenclature ?? { ORE: 'sell', FUEL: 'buy' }
    const nomenclatureCodes = Object.keys(pricesByNomenclature)

    return {
        marketNomenclatureCodes: nomenclatureCodes,
        defaultMiningResourceCode: 'ORE',
        miningOperationKind: 'Mine',
        resolveNomenclatureUnit: (code, unit) => unit?.trim() || code,
        buildMarketEntries: (nomenclature) => ({
            ok: true,
            value: nomenclature.map(({ code, name, unit }) => ({
                nomenclatureCode: code,
                nomenclatureName: name || code,
                side: marketSidesByNomenclature[code] ?? 'sell',
                price: pricesByNomenclature[code] ?? 1,
                unit: unit?.trim() || code
            }))
        }),
        summarizeCargo: (rows) => {
            const quantities = new Map<string, number>()
            const massPerUnitByCode = new Map<string, number>()
            for (const row of rows) {
                quantities.set(row.nomenclatureCode, (quantities.get(row.nomenclatureCode) ?? 0) + row.quantity)
                massPerUnitByCode.set(row.nomenclatureCode, row.massPerUnitKg)
            }
            const summary = [...quantities].map(([nomenclatureCode, quantity]) => {
                const massPerUnitKg = massPerUnitByCode.get(nomenclatureCode) ?? 0
                return {
                    nomenclatureCode,
                    quantity,
                    massPerUnitKg,
                    massKg: Math.max(0, quantity * massPerUnitKg)
                }
            })
            return {
                quantities: summary,
                quantityByCode: Object.fromEntries(quantities),
                usedKg: summary.reduce((total, row) => total + row.massKg, 0)
            }
        },
        isWithinMarketRadius: (shipPosition, stationPositions, radius) =>
            Boolean(
                shipPosition &&
                    Number.isFinite(radius) &&
                    radius >= 0 &&
                    stationPositions.some(
                        (station) =>
                            Math.hypot(shipPosition.x - station.x, shipPosition.y - station.y, shipPosition.z - station.z) <= radius
                    )
            ),
        evaluateTrade: (input: TradeInput) => {
            if (options.evaluateTrade) return options.evaluateTrade(input)
            const price = input.marketEntry?.price ?? 1
            const operationTypeCode = input.kind === 'sell' ? 'Sell' : 'Buy'
            return {
                ok: true,
                value: {
                    operationTypeCode,
                    operationKind: operationTypeCode,
                    quantity: input.request.quantity,
                    unitPrice: price,
                    totalPrice: input.request.quantity * price
                }
            }
        },
        validateMiningConfig: (config: MiningConfig) => options.validateMiningConfig?.(config) ?? { ok: true, value: undefined },
        evaluateMiningFire: (input: MiningInput) => {
            if (options.evaluateMiningFire) return options.evaluateMiningFire(input)
            if (input.lastMinedAtMs !== null && input.lastMinedAtMs > input.nowMs - input.config.miningCooldownMs) {
                return { ok: false, code: 'MINING_COOLDOWN' }
            }
            const asteroid = input.asteroid
            if (!asteroid) return { ok: false, code: 'MINING_TARGET_NOT_FOUND' }
            const capacityLeftKg = Math.max(0, input.cargoCapacityKg - input.cargoUsedKg)
            const quantity = roundFixtureMass(Math.min(2.1, asteroid.remainingQuantityKg, capacityLeftKg))
            if (quantity <= 0) return { ok: false, code: 'ECONOMY_CAPACITY_EXCEEDED' }
            const remainingQuantityKg = roundFixtureMass(Math.max(0, asteroid.remainingQuantityKg - quantity))
            return {
                ok: true,
                value: {
                    operationTypeCode: 'Mine',
                    operationKind: 'Mine',
                    nomenclatureCode: 'ORE',
                    asteroidCode: asteroid.code,
                    quantity,
                    unitPrice: 0,
                    totalPrice: 0,
                    chunks: [{ id: 'test-policy-chunk', massKg: quantity, scale: 1 }],
                    remainingQuantityKg,
                    asteroidStatus: remainingQuantityKg > 0 ? 'Active' : 'Depleted',
                    capacityKg: input.cargoCapacityKg
                }
            }
        },
        roundMiningMass: roundFixtureMass
    }
}
