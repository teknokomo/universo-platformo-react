import type { Page, TestInfo } from '@playwright/test'
import { expect } from '@playwright/test'
import type { EconomyMiningState } from '@universo-react/types'
import { requestApi } from './backend/api-session.mjs'
import {
    MMOOMM_ECONOMY_INVENTORY_LEDGER_CODENAME,
    MMOOMM_ECONOMY_OPERATION_CODENAME,
    MMOOMM_MINING_ASTEROID_CODENAME,
    readCodenameText
} from './mmoommAppFixtureContract.shared'
import {
    assertPngHasVisibleContent,
    MMOOMM_ECONOMY_PANEL_TIMEOUT,
    parseLocalizedAmount,
    postWithCsrf,
    readJsonBody,
    type EconomyApiSession,
    type EconomyDatabaseClient
} from './mmoommEconomyProof'
import { expectMmoommCanvasPainted } from './mmoommRuntimeProof.canvas'
import { ensureMmoommShipControlLease } from './mmoommRuntimeProof.runtime'
import { MMOOMM_ROTATE_RIGHT_BUTTON_NAME, MMOOMM_STOP_BUTTON_NAME } from './mmoommRuntimeProof.navigation'

/**
 * MMOOMM mining proof helpers (mining plan Phase E, TZ DOC-2026-006).
 *
 * Every assertion is driven through the published runtime mining surface —
 * the belt canvas oracles (`canvas.dataset.mining*`), the mining HUD testids,
 * the flight canvas toolbar fire button and the
 * `/api/v1/applications/:id/runtime/economy/mining/*` REST routes — plus
 * direct SQL reads against the application schema for the store of record
 * (Mine Operation rows, InventoryLedger facts, asteroid remainders).
 * The helpers never write through SQL: the DB layer is read-only here.
 */

export type MiningApiSession = EconomyApiSession
export type MiningDatabaseClient = EconomyDatabaseClient

/** Timeout for one belt/HUD load: aligned with `MMOOMM_RUNTIME_EXPECT_TIMEOUT`. */
export const MMOOMM_MINING_EXPECT_TIMEOUT = MMOOMM_ECONOMY_PANEL_TIMEOUT

export type MiningStatePayload = EconomyMiningState

export type MiningFireResult = { status: number; payload: Record<string, unknown> | null }
export type MiningStateResult = { status: number; payload: MiningStatePayload | null }

export type MiningFirePayload = {
    operationId?: unknown
    asteroid?: { code?: unknown; remainingQuantityKg?: unknown; status?: unknown }
    chunks?: Array<{ id?: unknown; massKg?: unknown; scale?: unknown }>
    cargo?: { usedKg?: unknown; capacityKg?: unknown }
    wallet?: { balance?: unknown; currency?: unknown }
}

const MINING_FIRE_PATH_PATTERN = /\/runtime\/economy\/mining\/fire(?:\?|$)/
const MINING_STATE_PATH_PATTERN = /\/runtime\/economy\/mining\/state(?:\?|$)/
const MAX_CAMERA_SWEEP_STEPS = 28
// Collision-safe targets plus the visible Stop round-trip can leave a small standoff.
// Keep it well inside the fixture's 80 m mining radius; the UI fire still proves server acceptance.
const MINING_FLIGHT_ARRIVAL_TOLERANCE_METERS = 25
// The fixture cruises at 36 m/s and decelerates at 48 m/s², so braking alone takes about 13.5 m.
// Stop at 40 m to leave room for fixed-tick and command-delivery delay while retaining the 25 m arrival oracle.
const MINING_FLIGHT_STOP_TRIGGER_METERS = 40
const MINING_FLIGHT_STOP_TRIGGER_POLL_MS = 100
const MAX_FLIGHT_CROSS_TRACK_ERROR_METERS = 10

/**
 * Belt asteroid codes authored by the fixture (TZ §7.7) — five rows, remainders
 * 120/160/90/200/140 kg. Only the ORDER is asserted here; stocks come from the
 * belt state API payload, never from this module.
 */
export const MMOOMM_MINING_BELT_SIZE = 5

/** The fire target is safely out of mining range above this distance (radius 80 m + max asteroid effective radius 5 m, TZ §9.2). */
export const MINING_OUT_OF_RANGE_DISTANCE_METERS = 90

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------
// Canvas belt oracles (mining TZ §11: canvas.dataset mining* attributes)
// ---------------------------------------------------------------------------

type MiningControlCanvas = HTMLCanvasElement & {
    __playcanvasPickAsteroid?: (clientX: number, clientY: number) => { code: string; point: unknown } | null
    __playcanvasPickAt?: (
        clientX: number,
        clientY: number,
        includeGround: boolean
    ) => { point: { x: number; y: number; z: number }; objectId?: string | null } | null
}

export const getMiningCanvas = (page: Page) => page.locator('[data-testid="playcanvas-canvas"], [data-playcanvas-runtime] canvas').first()

export const getMiningRuntimeControls = (page: Page) =>
    page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui').or(page.getByTestId('playcanvas-canvas-widget')).first()

const getMiningHud = (page: Page) =>
    page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui__hud, [data-testid="playcanvas-widget-hud"]').first()

const getMiningCargoHud = (page: Page) =>
    page
        .locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui__hud-item')
        .filter({ hasText: /(?:Cargo|Груз)/i })
        .or(page.getByTestId('playcanvas-hud-cargo'))
        .first()

export const getMiningError = (page: Page) =>
    page.locator('[data-testid="mining-error"], [data-product-ui="mmoomm"] .mmoomm-browser-ui__alerts [role="alert"]').first()

export const getMiningFireButton = (page: Page) =>
    page
        .getByTestId('mining-fire-button')
        .or(
            page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui__actions-region').getByRole('button', {
                name: /^(Fire mining laser|Laser is recharging|Огонь добычного лазера|Лазер перезаряжается)$/i
            })
        )
        .first()

const readMiningCanvasDataset = async (page: Page): Promise<Record<string, string>> =>
    page.evaluate(() => {
        const canvas = document.querySelector(
            '[data-testid="playcanvas-canvas"], [data-playcanvas-runtime] canvas'
        ) as HTMLCanvasElement | null
        return canvas ? { ...canvas.dataset } : {}
    })

/**
 * Belt snapshot rendered on the canvas: the mining layer publishes
 * `data-mining-asteroid-count` once the belt state poll delivered asteroids.
 */
export const expectMiningBeltVisible = async (
    page: Page,
    label = 'MMOOMM mining belt',
    expectedAsteroidCount = MMOOMM_MINING_BELT_SIZE
): Promise<void> => {
    const canvas = getMiningCanvas(page)
    await expect(canvas, `${label} realtime canvas must render`).toBeVisible({ timeout: MMOOMM_MINING_EXPECT_TIMEOUT })
    await expect(canvas, `${label} must render the fixture belt (${expectedAsteroidCount} asteroids)`).toHaveAttribute(
        'data-mining-asteroid-count',
        String(expectedAsteroidCount),
        { timeout: MMOOMM_MINING_EXPECT_TIMEOUT }
    )
    await expectMiningHud(page, label)
}

/** The shared PlayCanvas HUD and its product-owned cargo status item. */
export const expectMiningHud = async (page: Page, label = 'MMOOMM mining HUD'): Promise<void> => {
    await expect(getMiningHud(page), `${label} must render`).toBeVisible({ timeout: MMOOMM_MINING_EXPECT_TIMEOUT })
    await expect(getMiningCargoHud(page), `${label} cargo value must render`).toBeVisible({
        timeout: MMOOMM_MINING_EXPECT_TIMEOUT
    })
}

/**
 * Parses the HUD cargo line `Cargo: {used} / {max} kg` (RU: `Груз: … кг`) —
 * locale-tolerant through `parseLocalizedAmount`.
 */
export const readMiningCargoHud = async (page: Page, label = 'MMOOMM mining HUD'): Promise<{ usedKg: number; capacityKg: number }> => {
    const cargoValue = getMiningCargoHud(page)
    await expect(cargoValue, `${label} cargo value must render`).toBeVisible({ timeout: MMOOMM_MINING_EXPECT_TIMEOUT })
    const text = (await cargoValue.innerText()).trim()
    const match = text.match(/([\d.,\s\u00a0\u202f]+)\s*\/\s*([\d.,\s\u00a0\u202f]+)/)
    if (!match) {
        throw new Error(`E2E could not parse the mining HUD cargo line from "${text}"`)
    }
    return {
        usedKg: parseLocalizedAmount(match[1].trim()),
        capacityKg: parseLocalizedAmount(match[2].trim())
    }
}

export const expectMiningCargoHud = async (
    page: Page,
    expected: { usedKg: number; capacityKg?: number },
    label = 'MMOOMM mining HUD'
): Promise<void> => {
    await expect
        .poll(() => readMiningCargoHud(page, label), {
            timeout: MMOOMM_MINING_EXPECT_TIMEOUT,
            message: `${label} rendered cargo value`
        })
        .toMatchObject({
            usedKg: expect.closeTo(expected.usedKg, 1),
            ...(expected.capacityKg !== undefined ? { capacityKg: expect.closeTo(expected.capacityKg, 1) } : {})
        })
}

/**
 * Sweeps the canvas with the runtime's own asteroid raycast
 * (`__playcanvasPickAsteroid`) and returns the screen centroid of the requested
 * asteroid. This is the deterministic first-target oracle: the
 * `miningTargetScreenX/Y` datasets only exist AFTER a target is selected, so
 * they cannot bootstrap the first click.
 */
const findAsteroidScreenPoint = async (page: Page, code: string): Promise<{ x: number; y: number } | null> =>
    page.evaluate((asteroidCode) => {
        const canvas = document.querySelector(
            '[data-testid="playcanvas-canvas"], [data-playcanvas-runtime] canvas'
        ) as MiningControlCanvas | null
        if (!canvas || typeof canvas.__playcanvasPickAsteroid !== 'function') return null
        const rect = canvas.getBoundingClientRect()
        if (rect.width <= 8 || rect.height <= 8) return null
        const hits: Array<{ x: number; y: number }> = []
        const step = 14
        for (let y = rect.top + step / 2; y < rect.bottom - step / 2; y += step) {
            for (let x = rect.left + step / 2; x < rect.right - step / 2; x += step) {
                const hit = canvas.__playcanvasPickAsteroid?.(x, y)
                if (hit && hit.code === asteroidCode) {
                    hits.push({ x, y })
                }
            }
        }
        if (hits.length === 0) return null
        const centroid = hits.reduce((acc, point) => ({ x: acc.x + point.x / hits.length, y: acc.y + point.y / hits.length }), {
            x: 0,
            y: 0
        })
        return { x: centroid.x, y: centroid.y }
    }, code)

/**
 * Asteroid spheres can partially occlude each other from the current camera,
 * so the centroid of the visible-pixel sweep can land on the occluder. Returns
 * the per-pixel hit candidates (deduplicated, sorted by distance to the
 * centroid) so the selector can click them one by one until the runtime target
 * actually becomes the expected code.
 */
const findAsteroidScreenCandidates = async (page: Page, code: string): Promise<Array<{ x: number; y: number }>> => {
    const centroid = await findAsteroidScreenPoint(page, code)
    if (!centroid) return []
    return page.evaluate(
        ({ asteroidCode, center }) => {
            const canvas = document.querySelector(
                '[data-testid="playcanvas-canvas"], [data-playcanvas-runtime] canvas'
            ) as MiningControlCanvas | null
            if (!canvas || typeof canvas.__playcanvasPickAsteroid !== 'function') return []
            const rect = canvas.getBoundingClientRect()
            if (rect.width <= 8 || rect.height <= 8) return []
            const hits: Array<{ x: number; y: number }> = []
            const step = 14
            for (let y = rect.top + step / 2; y < rect.bottom - step / 2; y += step) {
                for (let x = rect.left + step / 2; x < rect.right - step / 2; x += step) {
                    const hit = canvas.__playcanvasPickAsteroid?.(x, y)
                    if (hit && hit.code === asteroidCode) {
                        hits.push({ x, y })
                    }
                }
            }
            return hits.sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y)).slice(0, 6)
        },
        { asteroidCode: code, center: centroid }
    )
}

/** Proves that one product-owned asteroid is pickable in the current view without rotating the camera. */
export const expectMiningAsteroidVisibleInCurrentView = async (
    page: Page,
    code: string,
    label = 'MMOOMM initial asteroid visibility'
): Promise<{ x: number; y: number }> => {
    const canvas = getMiningCanvas(page)
    await expectMmoommCanvasPainted(page, canvas)
    const candidates = await findAsteroidScreenCandidates(page, code)
    for (const candidate of candidates) {
        const exposedToPointer = await page.evaluate(({ x, y }) => {
            const canvas = document.querySelector(
                '[data-testid="playcanvas-canvas"], [data-playcanvas-runtime] canvas'
            ) as HTMLCanvasElement | null
            const target = document.elementFromPoint(x, y)
            return Boolean(canvas && (target === canvas || (target && canvas.contains(target))))
        }, candidate)
        if (exposedToPointer) return candidate
    }
    throw new Error(`${label}: ${code} has no unobstructed pickable pixels in the current camera view`)
}

/** Selects an asteroid with the first visible user click and proves it did not submit a flight intent. */
export const selectAsteroidAtVisiblePoint = async (
    page: Page,
    code: string,
    point: Readonly<{ x: number; y: number }>,
    label = 'MMOOMM first asteroid selection'
): Promise<void> => {
    const canvas = getMiningCanvas(page)
    await expect(canvas, `${label}: asteroid must not already be selected`).not.toHaveAttribute('data-mining-target-code', code)
    const inputSequenceBefore = Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0)
    const intentKindBefore = await canvas.getAttribute('data-last-intent-kind')

    await page.mouse.click(point.x, point.y)
    await expect(canvas, `${label}: the clicked asteroid must become the fire target`).toHaveAttribute('data-mining-target-code', code, {
        timeout: 3_000
    })
    expect(Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0)).toBe(inputSequenceBefore)
    expect(await canvas.getAttribute('data-last-intent-kind')).toBe(intentKindBefore)
}

const waitForMiningFrame = (page: Page) =>
    page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            })
    )

/**
 * Proves that an asteroid has projected, pickable screen geometry. The dataset
 * count alone cannot distinguish a rendered belt from five invisible entities.
 */
export const expectMiningAsteroidVisible = async (
    page: Page,
    code: string,
    label = 'MMOOMM mining asteroid visibility'
): Promise<{ x: number; y: number }> => {
    const canvas = getMiningCanvas(page)
    const widget = getMiningRuntimeControls(page)
    const rotateButton = widget.getByRole('button', { name: MMOOMM_ROTATE_RIGHT_BUTTON_NAME })
    await expectMmoommCanvasPainted(page, canvas)
    for (let attempt = 0; attempt < MAX_CAMERA_SWEEP_STEPS; attempt += 1) {
        const candidates = await findAsteroidScreenCandidates(page, code)
        if (candidates.length > 0) return candidates[0]
        await expect(rotateButton, `${label}: camera control must remain available`).toBeVisible()
        await rotateButton.click()
        await waitForMiningFrame(page)
    }
    throw new Error(`${label}: ${code} never acquired visible pickable screen geometry`)
}

/**
 * Selects the fire target by clicking the canvas where the runtime's own ray
 * sees the asteroid (TZ §11.2: the click selects the target and must NOT emit
 * `move_to_object`). Falls back to orbit-camera rotation buttons when the
 * asteroid is outside the current view.
 */
export const selectAsteroidViaClick = async (page: Page, code: string, label = 'MMOOMM mining target'): Promise<void> => {
    const canvas = getMiningCanvas(page)
    const canvasWidget = getMiningRuntimeControls(page)
    const rotateButton = canvasWidget.getByRole('button', { name: MMOOMM_ROTATE_RIGHT_BUTTON_NAME })
    for (let attempt = 0; attempt < MAX_CAMERA_SWEEP_STEPS; attempt += 1) {
        const candidates = await findAsteroidScreenCandidates(page, code)
        let targeted = false
        for (const point of candidates) {
            await page.mouse.click(point.x, point.y)
            try {
                await expect(canvas, `${label} ${code} must become the fire target`).toHaveAttribute('data-mining-target-code', code, {
                    timeout: 3_000
                })
                targeted = true
                break
            } catch {
                // The click may have landed on a partially occluding neighbour —
                // retry with the next candidate pixel.
            }
        }
        if (targeted) {
            // The frame loop publishes the projected screen coords + live range
            // only while a target is selected — both must appear for later legs.
            await expect(canvas, `${label} ${code} projected screen coords must render`).toHaveAttribute(
                'data-mining-target-screen-x',
                /-?[\d.]+/,
                { timeout: MMOOMM_MINING_EXPECT_TIMEOUT }
            )
            await expect(canvas, `${label} ${code} live distance must render`).toHaveAttribute(
                'data-mining-target-distance-meters',
                /[\d.]+/,
                { timeout: MMOOMM_MINING_EXPECT_TIMEOUT }
            )
            return
        }
        // Asteroid not under the current camera view: orbit a quarter-turn and
        // sweep again. The sweep re-runs from scratch every attempt.
        await expect(rotateButton, `${label} camera rotate button must render for the sweep fallback`).toBeVisible({
            timeout: MMOOMM_MINING_EXPECT_TIMEOUT
        })
        await rotateButton.click()
        await delay(400)
    }
    throw new Error(`${label}: asteroid ${code} was not found on the canvas after ${MAX_CAMERA_SWEEP_STEPS} sweep/rotate attempts`)
}

/** Reads the live belt target oracles published on the canvas dataset. */
export const readMiningTargetOracles = async (
    page: Page
): Promise<{ targetCode: string | null; distanceMeters: number | null; screenX: number | null; screenY: number | null }> => {
    const dataset = await readMiningCanvasDataset(page)
    const toNumber = (value: string | undefined): number | null => {
        if (value === undefined) return null
        const parsed = Number.parseFloat(value)
        return Number.isFinite(parsed) ? parsed : null
    }
    return {
        targetCode: dataset.miningTargetCode ?? null,
        distanceMeters: toNumber(dataset.miningTargetDistanceMeters),
        screenX: toNumber(dataset.miningTargetScreenX),
        screenY: toNumber(dataset.miningTargetScreenY)
    }
}

/**
 * Waits until the targeted asteroid is beyond the mining radius per the canvas
 * range oracle (TZ §9.2 — the server re-checks with the authoritative room
 * position, and the ship keeps flying away, so the local margin is safe).
 */
export const expectMiningTargetOutOfRange = async (
    page: Page,
    label = 'MMOOMM mining range',
    thresholdMeters = MINING_OUT_OF_RANGE_DISTANCE_METERS
): Promise<number> => {
    let lastDistance: number | null = null
    await expect
        .poll(
            async () => {
                const oracles = await readMiningTargetOracles(page)
                lastDistance = oracles.distanceMeters
                return lastDistance !== null && lastDistance > thresholdMeters
            },
            {
                timeout: 120_000,
                message: `${label} ship must fly beyond ${thresholdMeters} m from the target (last ${lastDistance} m)`
            }
        )
        .toBe(true)
    return lastDistance as number
}

/**
 * Waits until the flight room reports the ship inside `maxMeters` of `point`.
 * Reads the live authoritative position from the flight-control dataset
 * markers (`shipX/Y/Z`) — a fly intent alone proves acceptance, not arrival
 * (UX round 2026-11-23: fires issued mid-flight 409 with MINING_OUT_OF_RANGE
 * instead of the expected code).
 */
type MiningWorldPoint = { x: number; y: number; z: number }

const distanceBetweenMiningPoints = (left: MiningWorldPoint, right: MiningWorldPoint): number =>
    Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z)

const readMiningShipPosition = async (page: Page): Promise<MiningWorldPoint | null> =>
    page.evaluate(() => {
        const canvas = document.querySelector(
            '[data-testid="playcanvas-canvas"], [data-playcanvas-runtime] canvas'
        ) as HTMLCanvasElement | null
        if (!canvas) return null
        const read = (prefix: 'authoritativeShip' | 'ship'): MiningWorldPoint | null => {
            const point = {
                x: Number(canvas.dataset[`${prefix}X` as 'shipX']),
                y: Number(canvas.dataset[`${prefix}Y` as 'shipY']),
                z: Number(canvas.dataset[`${prefix}Z` as 'shipZ'])
            }
            return Object.values(point).every(Number.isFinite) ? point : null
        }
        return read('authoritativeShip') ?? read('ship')
    })

/**
 * Proves the first ordinary canvas double-click can move the controlled ship.
 * A single unobstructed ground point is selected from the current camera view;
 * unlike `flyMiningShipToPoint`, this helper never retries a click or rotates
 * the camera, so an initial interaction failure cannot be hidden by recovery.
 */
export const flyMiningShipBySingleCanvasDoubleClick = async (page: Page, label = 'MMOOMM first canvas flight'): Promise<void> => {
    const canvas = getMiningCanvas(page)
    const controls = getMiningRuntimeControls(page)
    await ensureMmoommShipControlLease(page, controls, label)
    const stopButton = controls.getByRole('button', { name: MMOOMM_STOP_BUTTON_NAME })
    const sequenceBeforeInitialStop = Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0)
    await stopButton.click()
    await expect(canvas, `${label}: initial Stop intent`).toHaveAttribute('data-last-intent-kind', 'stop')
    await expect
        .poll(async () => Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0), {
            timeout: 15_000,
            message: `${label}: the room must acknowledge the initial Stop intent`
        })
        .toBeGreaterThan(sequenceBeforeInitialStop)
    await waitUntilMiningShipStopped(page, label)

    const origin = await readMiningShipPosition(page)
    if (!origin) throw new Error(`${label}: authoritative ship position is unavailable before the first click`)
    const clickTarget = await page.evaluate((shipPosition) => {
        const canvas = document.querySelector(
            '[data-testid="playcanvas-canvas"], [data-playcanvas-runtime] canvas'
        ) as MiningControlCanvas | null
        const diagnostics = {
            samples: 0,
            blocked: 0,
            asteroid: 0,
            noPoint: 0,
            selectableObject: 0,
            invalidDistance: 0,
            accepted: 0
        }
        if (!canvas || typeof canvas.__playcanvasPickAt !== 'function') return { target: null, diagnostics }
        const rect = canvas.getBoundingClientRect()
        if (rect.width <= 96 || rect.height <= 96) return { target: null, diagnostics }

        const step = 18
        for (let y = rect.top + 48; y < rect.bottom - 48; y += step) {
            for (let x = rect.left + 48; x < rect.right - 48; x += step) {
                diagnostics.samples += 1
                const pointerTarget = document.elementFromPoint(x, y)
                if (pointerTarget !== canvas && (!pointerTarget || !canvas.contains(pointerTarget))) {
                    diagnostics.blocked += 1
                    continue
                }
                if (canvas.__playcanvasPickAsteroid?.(x, y)) {
                    diagnostics.asteroid += 1
                    continue
                }
                const picked = canvas.__playcanvasPickAt?.(x, y, true)
                if (!picked?.point) {
                    diagnostics.noPoint += 1
                    continue
                }
                if (picked.objectId) {
                    diagnostics.selectableObject += 1
                    continue
                }
                const distance = Math.hypot(
                    picked.point.x - shipPosition.x,
                    picked.point.y - shipPosition.y,
                    picked.point.z - shipPosition.z
                )
                if (!Number.isFinite(distance) || distance < 1) {
                    diagnostics.invalidDistance += 1
                    continue
                }
                diagnostics.accepted += 1
                return { target: { x, y, distance }, diagnostics }
            }
        }
        return { target: null, diagnostics }
    }, origin)
    if (!clickTarget.target) {
        throw new Error(
            `${label}: no unobstructed visible canvas point is available for the first double-click (${JSON.stringify(
                clickTarget.diagnostics
            )})`
        )
    }

    const sequenceBeforeMove = Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0)
    await page.mouse.dblclick(clickTarget.target.x, clickTarget.target.y)
    await expect(canvas, `${label}: one normal canvas double-click must issue a point-flight intent`).toHaveAttribute(
        'data-last-intent-kind',
        'move_to_point',
        { timeout: 5_000 }
    )
    await expect
        .poll(async () => Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0), {
            timeout: 15_000,
            message: `${label}: the room must acknowledge the first double-click flight intent`
        })
        .toBeGreaterThan(sequenceBeforeMove)
    await expect
        .poll(
            async () => {
                const current = await readMiningShipPosition(page)
                return current ? distanceBetweenMiningPoints(origin, current) : 0
            },
            { timeout: 30_000, intervals: [250], message: `${label}: the authoritative ship must move after the first double-click` }
        )
        .toBeGreaterThan(1)
    await expect
        .poll(async () => Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0), {
            timeout: 5_000,
            message: `${label}: one canvas double-click must produce exactly one acknowledged movement intent`
        })
        .toBe(sequenceBeforeMove + 1)

    const sequenceBeforeFinalStop = Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0)
    await stopButton.click()
    await expect(canvas, `${label}: Stop must replace the first flight intent`).toHaveAttribute('data-last-intent-kind', 'stop')
    await expect
        .poll(async () => Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0), {
            timeout: 15_000,
            message: `${label}: the room must acknowledge Stop after the first double-click`
        })
        .toBeGreaterThan(sequenceBeforeFinalStop)
    await waitUntilMiningShipStopped(page, label)
}

const waitUntilMiningShipStopped = async (page: Page, label: string): Promise<void> => {
    let previous: MiningWorldPoint | null = null
    let stableSamples = 0
    await expect
        .poll(
            async () => {
                const current = await readMiningShipPosition(page)
                if (!current) {
                    previous = null
                    stableSamples = 0
                    return false
                }
                stableSamples = previous && distanceBetweenMiningPoints(previous, current) < 0.35 ? stableSamples + 1 : 0
                previous = current
                return stableSamples >= 3
            },
            { timeout: 30_000, intervals: [200], message: `${label}: authoritative ship position must settle after Stop` }
        )
        .toBe(true)
}

export const waitUntilMiningShipNear = async (
    page: Page,
    point: { x: number; y: number; z: number },
    label = 'MMOOMM mining ship arrival',
    maxMeters = MINING_FLIGHT_ARRIVAL_TOLERANCE_METERS
): Promise<void> => {
    await expect
        .poll(
            async () => {
                // Authoritative room position first: local prediction may be
                // ahead of the server that validates mining range.
                const ship = await readMiningShipPosition(page)
                if (!ship) return Number.POSITIVE_INFINITY
                return distanceBetweenMiningPoints(ship, point)
            },
            { timeout: 180_000, intervals: [500], message: `${label}: ship must arrive within ${maxMeters}m of the target` }
        )
        .toBeLessThan(maxMeters)
}

const MAX_FLIGHT_AIM_ERROR_RADIANS = 0.035

const findWorldPointScreenCandidates = async (
    page: Page,
    target: MiningWorldPoint
): Promise<Array<{ x: number; y: number; angularError: number; distance: number; origin: MiningWorldPoint }>> =>
    page.evaluate(
        ({ targetPoint, maxCrossTrackErrorMeters }) => {
            const canvas = document.querySelector(
                '[data-testid="playcanvas-canvas"], [data-playcanvas-runtime] canvas'
            ) as MiningControlCanvas | null
            if (!canvas || typeof canvas.__playcanvasPickAt !== 'function') return []
            const rect = canvas.getBoundingClientRect()
            if (rect.width <= 96 || rect.height <= 96) return []
            const read = (prefix: 'authoritativeShip' | 'ship'): MiningWorldPoint | null => {
                const point = {
                    x: Number(canvas.dataset[`${prefix}X` as 'shipX']),
                    y: Number(canvas.dataset[`${prefix}Y` as 'shipY']),
                    z: Number(canvas.dataset[`${prefix}Z` as 'shipZ'])
                }
                return Object.values(point).every(Number.isFinite) ? point : null
            }
            const origin = read('authoritativeShip') ?? read('ship')
            if (!origin) return []
            const desired = {
                x: targetPoint.x - origin.x,
                y: targetPoint.y - origin.y,
                z: targetPoint.z - origin.z
            }
            const desiredLength = Math.hypot(desired.x, desired.y, desired.z)
            if (desiredLength < 1) return []
            const desiredDirection = {
                x: desired.x / desiredLength,
                y: desired.y / desiredLength,
                z: desired.z / desiredLength
            }
            const samples = new Map<string, { x: number; y: number; angularError: number; distance: number; origin: MiningWorldPoint }>()
            const sample = (rawX: number, rawY: number): void => {
                const x = Math.round(rawX)
                const y = Math.round(rawY)
                if (x < rect.left + 48 || x > rect.right - 48 || y < rect.top + 48 || y > rect.bottom - 48) return
                const pointerTarget = document.elementFromPoint(x, y)
                if (pointerTarget !== canvas && (!pointerTarget || !canvas.contains(pointerTarget))) return
                const key = `${x}:${y}`
                if (samples.has(key)) return
                const asteroidHit = canvas.__playcanvasPickAsteroid?.(x, y)
                if (asteroidHit) return
                const picked = canvas.__playcanvasPickAt?.(x, y, true)
                if (!picked || picked.objectId || !picked.point) return
                const direction = {
                    x: picked.point.x - origin.x,
                    y: picked.point.y - origin.y,
                    z: picked.point.z - origin.z
                }
                const directionLength = Math.hypot(direction.x, direction.y, direction.z)
                if (directionLength < 1) return
                const cosine =
                    (direction.x * desiredDirection.x + direction.y * desiredDirection.y + direction.z * desiredDirection.z) /
                    directionLength
                const angularError = Math.acos(Math.max(-1, Math.min(1, cosine)))
                const crossTrackError = Math.sin(angularError) * desiredLength
                if (crossTrackError > maxCrossTrackErrorMeters) return
                samples.set(key, { x, y, angularError, distance: directionLength, origin })
            }

            const step = 18
            for (let y = rect.top + 48; y < rect.bottom - 48; y += step) {
                for (let x = rect.left + 48; x < rect.right - 48; x += step) sample(x, y)
            }
            const coarseBest = [...samples.values()].sort((left, right) => left.angularError - right.angularError).slice(0, 4)
            for (const center of coarseBest) {
                for (let offsetY = -18; offsetY <= 18; offsetY += 3) {
                    for (let offsetX = -18; offsetX <= 18; offsetX += 3) sample(center.x + offsetX, center.y + offsetY)
                }
            }
            return (
                [...samples.values()]
                    // A ray can hit a visible surface before the requested waypoint.
                    // Such a point has the right bearing but cannot prove arrival at
                    // the requested world position, so rotate and search another view.
                    .filter(({ distance }) => distance > desiredLength + 1)
                    .sort((left, right) => left.angularError - right.angularError)
                    .slice(0, 8)
            )
        },
        { targetPoint: target, maxCrossTrackErrorMeters: MAX_FLIGHT_CROSS_TRACK_ERROR_METERS }
    )

const waitForMiningShipArrival = async (page: Page, target: MiningWorldPoint, label: string): Promise<void> => {
    const canvas = getMiningCanvas(page)
    const widget = getMiningRuntimeControls(page)
    const stopButton = widget.getByRole('button', { name: MMOOMM_STOP_BUTTON_NAME })

    // Empty-space double-clicks intentionally project a fixed-distance
    // waypoint along the selected ray. The requested gameplay point can sit
    // before that waypoint, so stop through the visible control while the
    // authoritative ship crosses a small braking envelope around the point.
    await expect
        .poll(
            async () => {
                const ship = await readMiningShipPosition(page)
                if (!ship) return Number.POSITIVE_INFINITY
                return distanceBetweenMiningPoints(ship, target)
            },
            {
                timeout: 180_000,
                intervals: [MINING_FLIGHT_STOP_TRIGGER_POLL_MS],
                message: `${label}: ship must enter the braking envelope around the target`
            }
        )
        .toBeLessThan(MINING_FLIGHT_STOP_TRIGGER_METERS)

    const processedSeqBeforeStop = Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0)
    await stopButton.click()
    await expect(canvas, `${label}: Stop must replace the transit intent`).toHaveAttribute('data-last-intent-kind', 'stop')
    await expect
        .poll(async () => Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0), {
            timeout: 15_000,
            message: `${label}: realtime room must consume the braking Stop input`
        })
        .toBeGreaterThan(processedSeqBeforeStop)
    await waitUntilMiningShipStopped(page, label)
    const stoppedPosition = await readMiningShipPosition(page)
    if (!stoppedPosition) throw new Error(`${label}: authoritative position disappeared after arrival`)
    const finalDistance = distanceBetweenMiningPoints(stoppedPosition, target)
    expect(
        finalDistance,
        `${label}: authoritative ship must finish within ${MINING_FLIGHT_ARRIVAL_TOLERANCE_METERS}m of the waypoint`
    ).toBeLessThanOrEqual(MINING_FLIGHT_ARRIVAL_TOLERANCE_METERS)
}

/**
 * User-path flight contract: Stop through the visible toolbar, then double-click
 * empty canvas geometry. The runtime raycast is used only to locate a visible
 * screen point; movement is dispatched by the real pointer handler.
 */
export const flyMiningShipToPoint = async (page: Page, target: MiningWorldPoint, label = 'MMOOMM mining flight'): Promise<void> => {
    const canvas = getMiningCanvas(page)
    const widget = getMiningRuntimeControls(page)
    await ensureMmoommShipControlLease(page, widget, label)
    const stopButton = widget.getByRole('button', { name: MMOOMM_STOP_BUTTON_NAME })
    const processedSeqBeforeStop = Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0)
    await stopButton.click()
    await expect(canvas, `${label}: Stop must replace any stale intent oracle`).toHaveAttribute('data-last-intent-kind', 'stop')
    await expect
        .poll(async () => Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0), {
            timeout: 15_000,
            message: `${label}: realtime room must consume the initial Stop input`
        })
        .toBeGreaterThan(processedSeqBeforeStop)
    await waitUntilMiningShipStopped(page, label)
    const rotateButton = widget.getByRole('button', { name: MMOOMM_ROTATE_RIGHT_BUTTON_NAME })
    let closestCandidateError = Number.POSITIVE_INFINITY
    let closestCandidate: Awaited<ReturnType<typeof findWorldPointScreenCandidates>>[number] | null = null
    let yawChangeCount = 0
    const initialCameraYaw = Number(await canvas.getAttribute('data-camera-yaw'))

    for (let attempt = 0; attempt < MAX_CAMERA_SWEEP_STEPS; attempt += 1) {
        const candidates = await findWorldPointScreenCandidates(page, target)
        for (const point of candidates) {
            if (point.angularError < closestCandidateError) {
                closestCandidateError = point.angularError
                closestCandidate = point
            }
            if (point.angularError > MAX_FLIGHT_AIM_ERROR_RADIANS) continue
            const processedSeqBeforeMove = Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0)
            await page.mouse.dblclick(point.x, point.y)
            const dispatched = await expect(canvas, `${label}: double-click must dispatch move_to_point`)
                .toHaveAttribute('data-last-intent-kind', 'move_to_point', { timeout: 2_000 })
                .then(() => true)
                .catch(() => false)
            if (!dispatched) {
                // A candidate can be occluded or swallowed by a drag threshold;
                // try another empty-space pixel, then orbit through user controls.
                continue
            }
            // `data-last-intent-target-*` is the product runtime's local
            // collision-clamped prediction target. It is intentionally allowed
            // to differ from the raw point sent to the authoritative room, so
            // it cannot be used as evidence for the dispatched command. The
            // same `pickAt` path used by the double-click handler was already
            // validated above for bearing and depth. From here on, prove the
            // actual room command by sequence acknowledgement and authoritative
            // arrival instead.
            await expect
                .poll(async () => Number((await canvas.getAttribute('data-last-processed-input-seq')) ?? 0), {
                    timeout: 15_000,
                    message: `${label}: realtime room must consume the pointer flight intent`
                })
                .toBeGreaterThan(processedSeqBeforeMove)
            await waitForMiningShipArrival(page, target, label)
            return
        }
        await expect(rotateButton, `${label}: camera rotate control must remain available`).toBeVisible()
        const yawBeforeRotate = Number(await canvas.getAttribute('data-camera-yaw'))
        await rotateButton.click()
        await waitForMiningFrame(page)
        const yawAfterRotate = Number(await canvas.getAttribute('data-camera-yaw'))
        if (Number.isFinite(yawBeforeRotate) && Number.isFinite(yawAfterRotate) && yawAfterRotate !== yawBeforeRotate) yawChangeCount += 1
    }
    const finalCameraYaw = Number(await canvas.getAttribute('data-camera-yaw'))
    const candidateSummary = closestCandidate
        ? `screen=(${closestCandidate.x},${closestCandidate.y}), distance=${closestCandidate.distance.toFixed(1)}m`
        : 'no candidate'
    throw new Error(
        `${label}: no empty-canvas double-click bearing resolved within ${MAX_FLIGHT_AIM_ERROR_RADIANS} radians after ${MAX_CAMERA_SWEEP_STEPS} camera steps; closest clear bearing was ${
            Number.isFinite(closestCandidateError) ? closestCandidateError.toFixed(3) + ' radians' : 'unavailable'
        } (${candidateSummary}); target=(${target.x.toFixed(1)},${target.y.toFixed(1)},${target.z.toFixed(1)}); cameraYaw=${
            Number.isFinite(initialCameraYaw) && Number.isFinite(finalCameraYaw)
                ? `${initialCameraYaw.toFixed(3)}->${finalCameraYaw.toFixed(3)} (${yawChangeCount} changes)`
                : 'unavailable'
        }`
    )
}

// ---------------------------------------------------------------------------
// Mining fire / belt REST helpers
// ---------------------------------------------------------------------------

/**
 * Fires through the widget (toolbar fire button) and returns the raw REST
 * outcome. Pass `expectedStatus` to drive a rejection through the UI — the
 * localized error must then surface in `mining-error`.
 */
export const fireViaUi = async (page: Page, options: { label?: string; expectedStatus?: number } = {}): Promise<MiningFireResult> => {
    const label = options.label ?? 'MMOOMM mining fire'
    const expectedStatus = options.expectedStatus ?? 200
    const fireButton = getMiningFireButton(page)
    await expect(fireButton, `${label} toolbar button must render`).toBeVisible({ timeout: MMOOMM_MINING_EXPECT_TIMEOUT })
    await expect(fireButton, `${label} toolbar button must be enabled with a target`).toBeEnabled({
        timeout: MMOOMM_MINING_EXPECT_TIMEOUT
    })
    const [response] = await Promise.all([
        page.waitForResponse((res) => res.request().method() === 'POST' && MINING_FIRE_PATH_PATTERN.test(res.url()), {
            timeout: MMOOMM_MINING_EXPECT_TIMEOUT
        }),
        fireButton.click()
    ])
    const payload = await readJsonBody(response)
    expect(response.status(), `${label} must respond with HTTP ${expectedStatus}: ${JSON.stringify(payload)}`).toBe(expectedStatus)
    if (expectedStatus === 200) {
        await expect(getMiningError(page), `${label} must not render an error after a successful fire`).toHaveCount(0)
    } else {
        await expectMiningError(page, undefined, label)
    }
    return { status: response.status(), payload }
}

/** POST /:applicationId/runtime/economy/mining/fire — `{ asteroidCode }` body ONLY (TZ §8.2). */
export const fireViaApi = async (
    api: MiningApiSession,
    applicationId: string,
    body: Record<string, unknown>,
    idempotencyKey?: string,
    csrfToken?: string
): Promise<MiningFireResult> => {
    const response = await postWithCsrf(
        api,
        `/api/v1/applications/${applicationId}/runtime/economy/mining/fire`,
        body,
        { ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
        csrfToken
    )
    return { status: response.status, payload: await readJsonBody(response) }
}

/** GET /:applicationId/runtime/economy/mining/state — belt snapshot + constants (TZ §8.1). */
export const fetchMiningStateViaApi = async (api: MiningApiSession, applicationId: string): Promise<MiningStateResult> => {
    const response = await requestApi(api, `/api/v1/applications/${applicationId}/runtime/economy/mining/state`, { method: 'GET' })
    const payload = (await readJsonBody(response)) as MiningStatePayload | null
    return { status: response.status, payload }
}

/** Waits for the next periodic belt poll so the canvas reflects the shared belt state. */
export const waitForBeltPoll = async (page: Page, applicationId: string, label = 'MMOOMM mining belt'): Promise<void> => {
    await page.waitForResponse(
        (res) => res.request().method() === 'GET' && MINING_STATE_PATH_PATTERN.test(res.url()) && res.url().includes(applicationId),
        { timeout: 30_000 }
    )
    await expectMiningBeltVisible(page, label)
}

// ---------------------------------------------------------------------------
// Localized mining errors (mining-error Alert)
// ---------------------------------------------------------------------------

export const expectMiningError = async (page: Page, messageSubstring?: string, label = 'MMOOMM mining error'): Promise<void> => {
    const error = getMiningError(page)
    await expect(error, `${label} must render the localized mining error`).toBeVisible({ timeout: MMOOMM_MINING_EXPECT_TIMEOUT })
    if (messageSubstring) {
        await expect(error, `${label} mining error message`).toContainText(messageSubstring, { ignoreCase: true })
    }
}

/** The capacity rejection renders the "Sell ore" hint action inside the error alert (TZ §11.4). */
export const expectMiningCapacityHint = async (page: Page, label = 'MMOOMM mining capacity hint'): Promise<void> => {
    const hintButton = getMiningError(page).getByRole('button', { name: /^(Sell ore|Продать руду)$/i })
    await expect(hintButton, `${label} must offer the Sell ore shortcut`).toBeVisible({ timeout: MMOOMM_MINING_EXPECT_TIMEOUT })
}

// ---------------------------------------------------------------------------
// Database (read-only SQL against the application schema)
// ---------------------------------------------------------------------------

export type MiningDbStateSnapshot = {
    /** Posted Operation rows stamped `OperationKind = 'Mine'`. */
    mineOperations: number
    /** Sum of the server-stamped Quantity (= chunk sums) over the Mine rows. */
    mineQuantitySum: number
    /** Mine quantity per server-stamped AsteroidCode. */
    mineQuantityByAsteroid: Record<string, number>
    inventoryFacts: number
    inventoryQuantityByCode: Record<string, number>
    /** `obj_asteroid` remaining quantity per Code (raw store of record). */
    asteroidRemainingByCode: Record<string, number>
    /** `obj_asteroid` status LABEL per Code — resolved through `_app_values`, never hardcoded. */
    asteroidStatusByCode: Record<string, string>
}

export type MiningDbStateExpectation = Partial<{
    mineOperations: number
    mineQuantitySum: number
    mineQuantityByAsteroid: Record<string, number>
    inventoryFacts: number
    inventoryQuantityByCode: Record<string, number>
    asteroidRemainingByCode: Record<string, number>
    asteroidStatusByCode: Record<string, string>
}>

export type MiningDbStateOptions = {
    schemaName: string
    /** Scopes operation/fact counts to one user (`_upl_created_by` / OwnerKey dimension). */
    userId?: string
    label?: string
}

const ACTIVE_ROW_CONDITION = '_upl_deleted = false AND _app_deleted = false'
const SAFE_IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]*$/i

const assertSafeIdentifier = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || !SAFE_IDENTIFIER_PATTERN.test(value)) {
        throw new Error(`E2E could not safely resolve the ${label} database identifier`)
    }
    return value
}

const quoteDatabaseIdentifier = (value: unknown, label: string): string => `"${assertSafeIdentifier(value, label)}"`

type MiningObjectRef = { id: string; tableSql: string }

/**
 * Reads the mining store of record through `_app_objects`/`_app_components`
 * metadata (mirrors `readEconomyDbState`): Operation rows stamped
 * `OperationKind = 'Mine'`, InventoryLedger facts and the asteroid
 * remainders. Asteroid status is mapped to its LABEL through `_app_values`
 * (the column stores the enumeration value id, exactly like the backend
 * service resolves it). Parameterized SQL only; identifiers are quoted after
 * strict validation.
 */
export const readMiningDbState = async (dbClient: MiningDatabaseClient, options: MiningDbStateOptions): Promise<MiningDbStateSnapshot> => {
    const { schemaName, userId } = options
    const schemaSql = quoteDatabaseIdentifier(schemaName, 'application schema')

    const objectsResult = await dbClient.query(
        `SELECT id, table_name AS "tableName", codename
         FROM ${schemaSql}."_app_objects"
         WHERE ${ACTIVE_ROW_CONDITION}`,
        []
    )
    const objectByCodename = (codename: string, label: string): MiningObjectRef => {
        const object = objectsResult.rows
            .map((row) => row as { id: unknown; tableName: unknown; codename: unknown })
            .find((row) => readCodenameText(row.codename) === codename)
        if (!object) {
            throw new Error(`E2E could not resolve the ${label} ("${codename}") object in schema ${schemaName}`)
        }
        return { id: String(object.id), tableSql: quoteDatabaseIdentifier(object.tableName, `${label} table`) }
    }

    const operationObject = objectByCodename(MMOOMM_ECONOMY_OPERATION_CODENAME, 'Operation entity')
    const inventoryLedgerObject = objectByCodename(MMOOMM_ECONOMY_INVENTORY_LEDGER_CODENAME, 'InventoryLedger register')
    const asteroidObject = objectByCodename(MMOOMM_MINING_ASTEROID_CODENAME, 'Asteroid entity')

    const columnsByObject = async (
        object: MiningObjectRef,
        label: string
    ): Promise<Map<string, { columnName: string; targetObjectId: string | null }>> => {
        const result = await dbClient.query(
            `SELECT codename, column_name AS "columnName", target_object_id AS "targetObjectId"
             FROM ${schemaSql}."_app_components"
             WHERE object_id = $1 AND parent_component_id IS NULL AND ${ACTIVE_ROW_CONDITION}`,
            [object.id]
        )
        const columns = new Map<string, { columnName: string; targetObjectId: string | null }>()
        for (const row of result.rows as Array<{ codename: unknown; columnName: unknown; targetObjectId: unknown }>) {
            const codenameText = readCodenameText(row.codename)
            if (codenameText.length > 0 && typeof row.columnName === 'string' && SAFE_IDENTIFIER_PATTERN.test(row.columnName)) {
                columns.set(codenameText, {
                    columnName: row.columnName,
                    targetObjectId: typeof row.targetObjectId === 'string' ? row.targetObjectId : null
                })
            }
        }
        if (columns.size === 0) {
            throw new Error(`E2E could not resolve any columns for the ${label} in schema ${schemaName}`)
        }
        return columns
    }

    const requireColumn = (
        columns: Map<string, { columnName: string; targetObjectId: string | null }>,
        codename: string,
        label: string
    ): string =>
        quoteDatabaseIdentifier(
            columns.get(codename)?.columnName ??
                (() => {
                    throw new Error(`E2E could not resolve the ${label} "${codename}" column`)
                })(),
            `${label} ${codename} column`
        )

    const ownerClause = (ownerColumnSql: string, params: unknown[]): string => {
        if (!userId) return ''
        params.push(userId)
        return ` AND ${ownerColumnSql}::text = $${params.length}::text`
    }

    // Mine Operations only: the mining flow posts immediately like trades, and
    // the OperationKind STRING component is stamped server-side ('Mine').
    const operationColumns = await columnsByObject(operationObject, 'Operation entity')
    const operationKindColumnSql = requireColumn(operationColumns, 'OperationKind', 'Operation entity')
    const operationQuantityColumnSql = requireColumn(operationColumns, 'Quantity', 'Operation entity')
    const asteroidCodeColumnSql = requireColumn(operationColumns, 'AsteroidCode', 'Operation entity')
    const mineParams: unknown[] = []
    const mineOwnerClause = ownerClause('_upl_created_by', mineParams)
    const mineSummaryResult = await dbClient.query(
        `SELECT COUNT(*)::int AS count, COALESCE(SUM(${operationQuantityColumnSql}::float8), 0) AS total
         FROM ${schemaSql}.${operationObject.tableSql}
         WHERE ${ACTIVE_ROW_CONDITION} AND _app_record_state = 'posted'
           AND ${operationKindColumnSql}::text = 'Mine'${mineOwnerClause}`,
        mineParams
    )
    const mineByAsteroidResult = await dbClient.query(
        `SELECT ${asteroidCodeColumnSql}::text AS code, COALESCE(SUM(${operationQuantityColumnSql}::float8), 0) AS quantity
         FROM ${schemaSql}.${operationObject.tableSql}
         WHERE ${ACTIVE_ROW_CONDITION} AND _app_record_state = 'posted'
           AND ${operationKindColumnSql}::text = 'Mine'${mineOwnerClause}
         GROUP BY 1`,
        mineParams
    )

    // InventoryLedger facts (the Mine movement group is inventory-ONLY — the
    // wallet has no Mine movement, TZ FR-012; wallet coverage stays in
    // readEconomyDbState/assertEconomyDbState).
    const inventoryColumns = await columnsByObject(inventoryLedgerObject, 'InventoryLedger register')
    const inventoryOwnerColumnSql = requireColumn(inventoryColumns, 'OwnerKey', 'InventoryLedger register')
    const nomenclatureCodeColumnSql = requireColumn(inventoryColumns, 'NomenclatureCode', 'InventoryLedger register')
    const inventoryQuantityColumnSql = requireColumn(inventoryColumns, 'Quantity', 'InventoryLedger register')
    const inventoryParams: unknown[] = []
    const inventoryOwnerClause = ownerClause(inventoryOwnerColumnSql, inventoryParams)
    const inventoryFactsResult = await dbClient.query(
        `SELECT COUNT(*)::int AS count
         FROM ${schemaSql}.${inventoryLedgerObject.tableSql}
         WHERE ${ACTIVE_ROW_CONDITION}${inventoryOwnerClause}`,
        inventoryParams
    )
    const inventoryQuantityResult = await dbClient.query(
        `SELECT ${nomenclatureCodeColumnSql}::text AS code, COALESCE(SUM(${inventoryQuantityColumnSql}::float8), 0) AS quantity
         FROM ${schemaSql}.${inventoryLedgerObject.tableSql}
         WHERE ${ACTIVE_ROW_CONDITION}${inventoryOwnerClause}
         GROUP BY 1`,
        inventoryParams
    )

    // Asteroid remainders (store of record for the shared belt). The Status
    // column stores an AsteroidStatus enumeration value id — resolve the id →
    // codename label mapping through _app_values exactly like
    // `resolveEnumValueLabels` in the backend service.
    const asteroidColumns = await columnsByObject(asteroidObject, 'Asteroid entity')
    const asteroidCodeSql = requireColumn(asteroidColumns, 'Code', 'Asteroid entity')
    const asteroidRemainingSql = requireColumn(asteroidColumns, 'RemainingQuantityKg', 'Asteroid entity')
    const asteroidStatusSql = requireColumn(asteroidColumns, 'Status', 'Asteroid entity')
    const asteroidRowsResult = await dbClient.query(
        `SELECT ${asteroidCodeSql}::text AS code,
                COALESCE(${asteroidRemainingSql}::float8, 0) AS remaining,
                ${asteroidStatusSql}::text AS status
         FROM ${schemaSql}.${asteroidObject.tableSql}
         WHERE ${ACTIVE_ROW_CONDITION}`,
        []
    )
    const statusValueIds = (asteroidRowsResult.rows as Array<{ status?: unknown }>)
        .map((row) => row.status)
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
    const statusLabels = new Map<string, string>()
    if (statusValueIds.length > 0) {
        const valuesResult = await dbClient.query(
            `SELECT id, codename
             FROM ${schemaSql}."_app_values"
             WHERE id = ANY($1::uuid[]) AND ${ACTIVE_ROW_CONDITION}`,
            [statusValueIds]
        )
        for (const row of valuesResult.rows as Array<{ id: unknown; codename: unknown }>) {
            if (typeof row.id === 'string') {
                const label = readCodenameText(row.codename)
                if (label) statusLabels.set(row.id, label)
            }
        }
    }

    const asteroidRemainingByCode: Record<string, number> = {}
    const asteroidStatusByCode: Record<string, string> = {}
    for (const row of asteroidRowsResult.rows as Array<{ code: unknown; remaining: unknown; status: unknown }>) {
        if (typeof row.code === 'string' && row.code.length > 0) {
            asteroidRemainingByCode[row.code] = Number(row.remaining)
            asteroidStatusByCode[row.code] = (typeof row.status === 'string' && statusLabels.get(row.status)) || ''
        }
    }

    const mineQuantityByAsteroid: Record<string, number> = {}
    for (const row of mineByAsteroidResult.rows as Array<{ code: unknown; quantity: unknown }>) {
        if (typeof row.code === 'string' && row.code.length > 0) {
            mineQuantityByAsteroid[row.code] = Number(row.quantity)
        }
    }
    const inventoryQuantityByCode: Record<string, number> = {}
    for (const row of inventoryQuantityResult.rows as Array<{ code: unknown; quantity: unknown }>) {
        if (typeof row.code === 'string' && row.code.length > 0) {
            inventoryQuantityByCode[row.code] = Number(row.quantity)
        }
    }

    const readCount = (row: unknown): number => Number((row as { count?: unknown } | undefined)?.count ?? 0)
    return {
        mineOperations: readCount(mineSummaryResult.rows[0]),
        mineQuantitySum: Number((mineSummaryResult.rows[0] as { total?: unknown } | undefined)?.total ?? 0),
        mineQuantityByAsteroid,
        inventoryFacts: readCount(inventoryFactsResult.rows[0]),
        inventoryQuantityByCode,
        asteroidRemainingByCode,
        asteroidStatusByCode
    }
}

/** `readMiningDbState` + expectation assertions (counts exact, sums close to 1e-6). */
export const assertMiningDbState = async (
    dbClient: MiningDatabaseClient,
    options: MiningDbStateOptions & { expected: MiningDbStateExpectation }
): Promise<MiningDbStateSnapshot> => {
    const label = options.label ?? 'MMOOMM mining database state'
    const snapshot = await readMiningDbState(dbClient, options)
    const { expected } = options
    if (expected.mineOperations !== undefined) {
        expect(snapshot.mineOperations, `${label} posted Mine Operation rows`).toBe(expected.mineOperations)
    }
    if (expected.mineQuantitySum !== undefined) {
        expect(snapshot.mineQuantitySum, `${label} Mine quantity sum`).toBeCloseTo(expected.mineQuantitySum, 6)
    }
    for (const [code, quantity] of Object.entries(expected.mineQuantityByAsteroid ?? {})) {
        expect(snapshot.mineQuantityByAsteroid[code], `${label} Mine quantity for "${code}"`).toBeCloseTo(quantity, 6)
    }
    if (expected.inventoryFacts !== undefined) {
        expect(snapshot.inventoryFacts, `${label} InventoryLedger facts`).toBe(expected.inventoryFacts)
    }
    for (const [code, quantity] of Object.entries(expected.inventoryQuantityByCode ?? {})) {
        expect(snapshot.inventoryQuantityByCode[code], `${label} InventoryLedger quantity for "${code}"`).toBeCloseTo(quantity, 6)
    }
    for (const [code, remaining] of Object.entries(expected.asteroidRemainingByCode ?? {})) {
        expect(snapshot.asteroidRemainingByCode[code], `${label} asteroid "${code}" remaining kg`).toBeCloseTo(remaining, 6)
    }
    for (const [code, status] of Object.entries(expected.asteroidStatusByCode ?? {})) {
        expect(snapshot.asteroidStatusByCode[code], `${label} asteroid "${code}" status label`).toBe(status)
    }
    return snapshot
}

// Re-exported for spec convenience: the mining journey asserts the untouched
// wallet through the same economy store-of-record helpers.
export { assertEconomyDbState, readEconomyDbState } from './mmoommEconomyProof'

// ---------------------------------------------------------------------------
// Screenshots (Phase E docs artifacts)
// ---------------------------------------------------------------------------

export type MiningScreenshotStage = 'belt' | 'fire' | 'hud' | 'depleted'

export type MiningScreenshotOptions = {
    stage: MiningScreenshotStage
    viewportName: string
    locale: string
}

/**
 * Captures the flight page (canvas + mining HUD + toolbar) and, when mounted,
 * the mining HUD element for one named stage. PNG content is auto-verified to
 * be real, non-blank output (QA M8 oracle, shared with the economy proof).
 */
export const collectMiningScreenshots = async (
    page: Page,
    testInfo: TestInfo,
    options: MiningScreenshotOptions
): Promise<{ pagePath: string; hudPath: string | null }> => {
    const suffix = `${options.viewportName}-${options.locale}`
    await expect(
        page.locator('[data-playcanvas-runtime]'),
        'Mining screenshots must capture the full-window PlayCanvas template'
    ).toBeVisible()
    await expect(
        page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui'),
        'Mining screenshots must capture the pinned MMOOMM PCUI artifact'
    ).toBeVisible()
    await expect(page.getByTestId('playcanvas-canvas-widget'), 'Mining screenshots must not capture the obsolete MUI widget').toHaveCount(0)

    const pagePath = testInfo.outputPath(`mmoomm-mining-${options.stage}-${suffix}.png`)
    await page.screenshot({ path: pagePath, fullPage: true })
    // The flight page is dominated by the near-uniform canvas gradient, so it
    // uses the same lowered floor as the economy full-page capture.
    assertPngHasVisibleContent(pagePath, { minDistinctColors: 6 })
    await testInfo.attach(`mmoomm-mining-${options.stage}-${suffix}`, { path: pagePath, contentType: 'image/png' })

    const hud = getMiningHud(page)
    let hudPath: string | null = null
    if (await hud.isVisible().catch(() => false)) {
        hudPath = testInfo.outputPath(`mmoomm-mining-${options.stage}-hud-${suffix}.png`)
        await hud.screenshot({ path: hudPath })
        // The mining HUD is a small dark panel (rgba(2,6,17,0.72)) with light
        // text — its byte diversity is naturally low, so it shares the lowered
        // floor with the flight-page captures (blank HUDs sit at 2–4).
        assertPngHasVisibleContent(hudPath, { minDistinctColors: 6 })
        await testInfo.attach(`mmoomm-mining-${options.stage}-hud-${suffix}`, { path: hudPath, contentType: 'image/png' })
    }

    return { pagePath, hudPath }
}
