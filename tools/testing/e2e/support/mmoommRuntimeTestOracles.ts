/**
 * Runtime expectations for the canonical MMOOMM fixture. These are test
 * oracles only: they never author metadata, generate a fixture, or own source.
 * Product values authoritative for generation live in the validated shadow plan.
 */

export const STARTING_BALANCE = 1000
export const STARTING_ORE_KG = 10
export const ORE_PRICE_PER_KG = 10
export const FUEL_PRICE_PER_LITER = 5
export const MAX_CARGO_MASS_KG = 100

export const MINING_RADIUS_METERS = 80
export const MINING_COOLDOWN_MS = 350
export const MINING_STATE_POLL_MS = 2000
export const CHUNK_MASS_MIN_KG = 0.8
export const CHUNK_MASS_MAX_KG = 3.2
export const CHUNK_VISUAL_LIFETIME_MS = 900
