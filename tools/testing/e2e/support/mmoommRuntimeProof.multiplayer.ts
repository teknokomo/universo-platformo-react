import type { Browser, Locator, Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { createApiContext, createLoggedInApiContext, disposeApiContext, fetchCsrfToken, requestApi } from './backend/api-session.mjs'
import { createLoggedInBrowserContext, type UserCredentials } from './browser/auth'
import { expectNoPageHorizontalOverflow } from './browser/runtimeUx'
import { loadE2eEnvironment } from './env/load-e2e-env.mjs'
import {
    captureMmoommRuntimeParityTrace,
    expectMmoommRuntimeParityTrace,
    expectMmoommTraceShowsMovement,
    type MmoommRuntimeParityTrace
} from './mmoommScriptAssetsProof'
import { completeMmoommFirstFlight } from './mmoommFirstFlight'
import { expectMmoommCanvasContained, expectMmoommRuntimeNoTechnicalLeakage, readCanvasNumberDataset } from './mmoommRuntimeProof.canvas'
import {
    ensureMmoommShipControlLease,
    expectMmoommShipControlLeaseActive,
    releaseMmoommShipControlLease
} from './mmoommRuntimeProof.runtime'
import { flyMiningShipToPoint, getMiningCanvas, getMiningRuntimeControls, waitUntilMiningShipNear } from './mmoommMiningProof'
import {
    MMOOMM_MOVE_TO_TARGET_BUTTON_NAME,
    MMOOMM_RECONNECT_TIMEOUT,
    MMOOMM_RUNTIME_EXPECT_TIMEOUT,
    MMOOMM_STOP_BUTTON_NAME,
    openMmoommSpaceSection
} from './mmoommRuntimeProof.navigation'

const readCanvasVectorDataset = async (
    canvas: Locator,
    prefix: 'remoteShip' | 'remoteRenderedShip' | 'authoritativeShip'
): Promise<{ x: number; y: number; z: number } | null> => {
    const [x, y, z] = await Promise.all([
        readCanvasNumberDataset(canvas, `${prefix}X`),
        readCanvasNumberDataset(canvas, `${prefix}Y`),
        readCanvasNumberDataset(canvas, `${prefix}Z`)
    ])
    return x === null || y === null || z === null ? null : { x, y, z }
}

const vectorDistance = (left: { x: number; y: number; z: number }, right: { x: number; y: number; z: number }): number =>
    Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z)

const horizontalDistance = (left: { x: number; z: number }, right: { x: number; z: number }): number =>
    Math.hypot(left.x - right.x, left.z - right.z)

const resolvePostReconnectRetreatPoint = (
    ship: { x: number; y: number; z: number },
    peer: { x: number; y: number; z: number }
): { x: number; y: number; z: number } => {
    const station = { x: 72, z: -48 }
    const peerAway = { x: ship.x - peer.x, z: ship.z - peer.z }
    const stationAway = { x: ship.x - station.x, z: ship.z - station.z }
    const combined = { x: peerAway.x + stationAway.x, z: peerAway.z + stationAway.z }
    const base = Math.hypot(combined.x, combined.z) > 1 ? combined : peerAway
    const baseLength = Math.hypot(base.x, base.z)
    const startAngle = baseLength > 1 ? Math.atan2(base.z, base.x) : Math.atan2(stationAway.z, stationAway.x) + Math.PI / 2

    for (let step = 0; step < 32; step += 1) {
        const angle = startAngle + (step * Math.PI) / 16
        const direction = { x: Math.cos(angle), z: Math.sin(angle) }
        const peerProgress = direction.x * peerAway.x + direction.z * peerAway.z
        const stationProgress = direction.x * stationAway.x + direction.z * stationAway.z
        if (peerProgress < -0.001 || stationProgress < -0.001) continue

        const target = { x: ship.x + direction.x * 120, y: ship.y, z: ship.z + direction.z * 120 }
        if (horizontalDistance(target, peer) < 80 || horizontalDistance(target, station) < 85) continue
        return target
    }

    throw new Error('MMOOMM post-reconnect flight could not resolve a clear retreat point')
}

const getParticipantStatus = (runtimeControls: Locator) =>
    runtimeControls
        .locator('.mmoomm-browser-ui__participant-count')
        .or(runtimeControls.getByTestId('playcanvas-participants-status'))
        .first()

const getRealtimeStatus = (runtimeControls: Locator) =>
    runtimeControls.locator('.mmoomm-browser-ui__status-message').or(runtimeControls.getByTestId('playcanvas-realtime-status')).first()

export const expectMmoommSecondClientAndReconnect = async (
    browser: Browser,
    credentials: UserCredentials,
    primaryPage: Page,
    primaryCanvas: Locator,
    primaryWidget: Locator,
    applicationId: string
): Promise<MmoommRuntimeParityTrace> => {
    const originalPrimaryViewport = primaryPage.viewportSize()
    const secondSession = await createLoggedInBrowserContext(browser, credentials)
    let secondSessionClosed = false
    try {
        const secondPage = secondSession.page
        await secondPage.goto(`/a/${applicationId}`)
        await openMmoommSpaceSection(secondPage)
        await completeMmoommFirstFlight(secondPage, 'MMOOMM second client onboarding', 'required')
        const secondWidget = getMiningRuntimeControls(secondPage)
        const secondCanvas = getMiningCanvas(secondPage)
        await expect(secondCanvas).toHaveAttribute('data-realtime-status', 'connected', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(secondCanvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        const secondNavigationWindow = secondWidget.locator('[data-mmoomm-window="navigation"]')
        const secondNavigationToggle = secondWidget.locator('[data-mmoomm-window-toggle="navigation"]')
        const secondNavigationPanel = secondWidget.locator('[data-mmoomm-navigation]')
        await expect(secondNavigationToggle, 'MMOOMM second client must expose the navigation window').toBeVisible()
        if (!(await secondNavigationWindow.isVisible())) await secondNavigationToggle.click()
        if (!(await secondNavigationPanel.isVisible())) {
            await secondNavigationWindow.locator('[data-mmoomm-window-action="maximize"]').click()
        }
        await expect(secondNavigationPanel, 'MMOOMM second client navigation panel').toBeVisible()
        await secondNavigationPanel.getByRole('button', { name: 'Refresh map', exact: true }).click()
        await expect(
            secondNavigationPanel.getByText(/^Current world: Sol System\b/u),
            'MMOOMM second client must start in the shared Sol System world'
        ).toBeVisible({ timeout: 30_000 })
        await expect(secondCanvas).toHaveAttribute('data-ship-count', '2', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(secondCanvas).toHaveAttribute('data-remote-ship-count', '1', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(primaryCanvas).toHaveAttribute('data-ship-count', '2', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(primaryCanvas).toHaveAttribute('data-remote-ship-count', '1', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(getParticipantStatus(primaryWidget)).toContainText(/ships:\s*2/i)
        await expect(getParticipantStatus(secondWidget)).toContainText(/ships:\s*2/i)
        await expectMmoommRuntimeNoTechnicalLeakage(secondWidget, 'MMOOMM second client widget')
        await expectNoPageHorizontalOverflow(secondPage, 'MMOOMM second client runtime')

        // The runtime intentionally does not render raw ship/player IDs. Match
        // each client's local authoritative position to the other client's one
        // remote peer so the test can track the same peer without exposing IDs.
        const expectPeerPositionsToMatch = async (label: string): Promise<void> => {
            await expect
                .poll(
                    async () => {
                        const [primaryLocalShip, secondRemoteShip] = await Promise.all([
                            readCanvasVectorDataset(primaryCanvas, 'authoritativeShip'),
                            readCanvasVectorDataset(secondCanvas, 'remoteShip')
                        ])
                        return primaryLocalShip && secondRemoteShip && vectorDistance(primaryLocalShip, secondRemoteShip) < 2
                    },
                    {
                        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT,
                        message: `${label}: second client must identify the primary ship by live state`
                    }
                )
                .toBe(true)
            await expect
                .poll(
                    async () => {
                        const [secondLocalShip, primaryRemoteShip] = await Promise.all([
                            readCanvasVectorDataset(secondCanvas, 'authoritativeShip'),
                            readCanvasVectorDataset(primaryCanvas, 'remoteShip')
                        ])
                        return secondLocalShip && primaryRemoteShip && vectorDistance(secondLocalShip, primaryRemoteShip) < 2
                    },
                    {
                        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT,
                        message: `${label}: primary client must identify the second ship by live state`
                    }
                )
                .toBe(true)
        }
        await expectPeerPositionsToMatch('Two-client peer identity')

        let remoteBefore: { x: number; y: number; z: number } | null = null
        let renderedRemoteBefore: { x: number; y: number; z: number } | null = null
        await expect
            .poll(
                async () => {
                    ;[remoteBefore, renderedRemoteBefore] = await Promise.all([
                        readCanvasVectorDataset(secondCanvas, 'remoteShip'),
                        readCanvasVectorDataset(secondCanvas, 'remoteRenderedShip')
                    ])
                    return remoteBefore !== null && renderedRemoteBefore !== null
                },
                {
                    timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT,
                    message: 'MMOOMM second client must expose both authoritative and rendered remote ship positions before movement'
                }
            )
            .toBe(true)
        if (!remoteBefore) {
            throw new Error('MMOOMM second client must expose the authoritative remote ship position before movement')
        }
        if (!renderedRemoteBefore) {
            throw new Error('MMOOMM second client must expose the rendered remote ship position before movement')
        }
        await ensureMmoommShipControlLease(primaryPage, primaryWidget, 'MMOOMM primary two-client movement')
        const primaryBefore = await readCanvasVectorDataset(primaryCanvas, 'authoritativeShip')
        if (!primaryBefore) {
            throw new Error('MMOOMM primary client must expose its authoritative ship position before shared movement')
        }
        // The preceding primary journey can leave the ship already parked at the
        // currently selected object, so another Move-to-target command can be a
        // valid no-op. Drive a guaranteed user-path flight relative to the live
        // authoritative position while the peer observes both shared-state and
        // rendered movement.
        const sharedMovementTarget = {
            x: primaryBefore.x + 80,
            y: primaryBefore.y + 3,
            z: primaryBefore.z - 40
        }
        const sharedMovementFlight = flyMiningShipToPoint(primaryPage, sharedMovementTarget, 'MMOOMM two-client shared movement')
        await Promise.all([
            sharedMovementFlight,
            expect
                .poll(
                    async () => {
                        const nextRemote = await readCanvasVectorDataset(secondCanvas, 'remoteShip')
                        return nextRemote !== null && vectorDistance(remoteBefore, nextRemote) > 0.5
                    },
                    {
                        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT,
                        message: 'Second client must observe authoritative movement of the primary ship'
                    }
                )
                .toBe(true),
            expect
                .poll(
                    async () => {
                        const nextRenderedRemote = await readCanvasVectorDataset(secondCanvas, 'remoteRenderedShip')
                        return nextRenderedRemote !== null && vectorDistance(renderedRemoteBefore, nextRenderedRemote) > 0.5
                    },
                    {
                        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT,
                        message: 'Second client must render the remote ship moving in response to the first client intent'
                    }
                )
                .toBe(true)
        ])
        await expectPeerPositionsToMatch('Two-client peer identity after primary movement')

        await primaryPage.context().setOffline(true)
        await expect(primaryCanvas).toHaveAttribute('data-realtime-status', 'reconnecting', { timeout: 15_000 })
        await expect(getRealtimeStatus(primaryWidget)).toContainText(/reconnecting/i)
        await primaryPage.context().setOffline(false)
        await expect
            .poll(async () => (await primaryCanvas.getAttribute('data-realtime-status')) ?? '', { timeout: MMOOMM_RECONNECT_TIMEOUT })
            .toMatch(/^(restored|connected)$/)
        await expect(primaryCanvas).toHaveAttribute('data-reconnect-restored', 'true')
        await expect(primaryCanvas).toHaveAttribute('data-ship-count', '2', { timeout: 30_000 })
        await expect(primaryCanvas).toHaveAttribute('data-remote-ship-count', '1', { timeout: 30_000 })
        await expectPeerPositionsToMatch('Two-client peer identity after primary reconnect')
        await expectNoPageHorizontalOverflow(primaryPage, 'MMOOMM runtime after reconnect')

        // Deterministically reposition the ship BEFORE the traced control
        // intent: the room keeps ticking while the client is offline, so the
        // first intent may already have parked the ship at the station, which
        // made a repeated move-to-target a no-op and left the movement trace
        // empty (flaked in CI, PR #934). Flying to a known retreat point and
        // waiting for arrival guarantees the return flight has distance to
        // cover — this also proves post-reconnect movement control itself.
        const [primaryAfterReconnect, peerAfterReconnect] = await Promise.all([
            readCanvasVectorDataset(primaryCanvas, 'authoritativeShip'),
            readCanvasVectorDataset(primaryCanvas, 'remoteShip')
        ])
        if (!primaryAfterReconnect || !peerAfterReconnect) {
            throw new Error('MMOOMM post-reconnect flight requires authoritative positions for both pilots')
        }
        const reconnectRetreatPoint = resolvePostReconnectRetreatPoint(primaryAfterReconnect, peerAfterReconnect)
        await expectMmoommShipControlLeaseActive(primaryPage, primaryWidget, 'MMOOMM primary lease after reconnect')
        await flyMiningShipToPoint(primaryPage, reconnectRetreatPoint, 'MMOOMM post-reconnect retreat')
        await waitUntilMiningShipNear(primaryPage, reconnectRetreatPoint, 'MMOOMM post-reconnect retreat arrival', 30)

        await expectMmoommShipControlLeaseActive(primaryPage, primaryWidget, 'MMOOMM primary lease after direct flight')
        await primaryWidget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME }).click()
        await expect(primaryCanvas).toHaveAttribute('data-last-intent-kind', 'move_to_object', { timeout: 15_000 })
        // Capture the movement while the second post-reconnect intent is still
        // connected. The window is generous (3 s): the reconnect bookkeeping
        // (state re-sync, intent-sequence rebind) can delay the first visible
        // step for a few hundred milliseconds. The next step deliberately
        // takes the client offline to verify the failed-reconnect state, where
        // controls are disabled and no new movement should be expected from the
        // browser oracle.
        const movementTrace = await captureMmoommRuntimeParityTrace(primaryPage, primaryCanvas, {
            samples: 20,
            intervalMs: 150
        })
        expectMmoommRuntimeParityTrace(movementTrace, 'MMOOMM published script-assets movement')
        expectMmoommTraceShowsMovement(movementTrace)

        await primaryWidget.getByRole('button', { name: MMOOMM_STOP_BUTTON_NAME }).click()
        await expect(primaryCanvas, 'The direct flight caller must stop before lease release').toHaveAttribute(
            'data-last-intent-kind',
            'stop',
            {
                timeout: 15_000
            }
        )
        await releaseMmoommShipControlLease(primaryPage, primaryWidget, 'MMOOMM post-reconnect direct flight cleanup')
        await expect(
            primaryWidget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME }),
            'The direct flight caller must be locked after releasing its lease'
        ).toBeDisabled()

        await secondSession.context.close()
        secondSessionClosed = true
        await expect(primaryCanvas).toHaveAttribute('data-ship-count', '1', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(primaryCanvas).toHaveAttribute('data-remote-ship-count', '0', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(primaryCanvas).not.toHaveAttribute('data-remote-ship-x', /.+/u)
        await expect(primaryCanvas).not.toHaveAttribute('data-remote-ship-y', /.+/u)
        await expect(primaryCanvas).not.toHaveAttribute('data-remote-ship-z', /.+/u)
        await expect(primaryCanvas).not.toHaveAttribute('data-remote-rendered-ship-x', /.+/u)
        await expect(primaryCanvas).not.toHaveAttribute('data-remote-rendered-ship-y', /.+/u)
        await expect(primaryCanvas).not.toHaveAttribute('data-remote-rendered-ship-z', /.+/u)

        await primaryPage.context().setOffline(true)
        await expect(primaryCanvas).toHaveAttribute('data-realtime-status', 'failed_reconnect', { timeout: MMOOMM_RECONNECT_TIMEOUT })
        const overviewWindow = primaryWidget.locator('[data-mmoomm-window="overview"]')
        const overviewWindowToggle = primaryWidget.locator('[data-mmoomm-window-toggle="overview"]')
        await expect(overviewWindowToggle, 'The Mission status window must remain available during reconnect failure').toBeVisible()
        if (!(await overviewWindow.isVisible())) await overviewWindowToggle.click()
        const overviewWindowBody = overviewWindow.locator('.mmoomm-browser-ui__window-body')
        if (!(await overviewWindowBody.isVisible())) {
            await overviewWindow.locator('[data-mmoomm-window-action="minimize"]').click()
        }
        await expect(overviewWindowBody, 'The Mission status window must be expanded for the user-visible error').toBeVisible()
        await expect(overviewWindow.getByRole('alert')).toHaveText(/realtime reconnect failed/i)
        await expect(primaryWidget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })).toBeDisabled()
        await expect(primaryWidget.getByRole('button', { name: MMOOMM_STOP_BUTTON_NAME })).toBeDisabled()
        await expect(primaryCanvas).toHaveAttribute('data-realtime-status', 'failed_reconnect')
        await expectNoPageHorizontalOverflow(primaryPage, 'MMOOMM failed reconnect runtime in English')
        await expectMmoommRuntimeNoTechnicalLeakage(primaryWidget, 'MMOOMM failed reconnect runtime widget')
        const primaryRuntimeSurface = primaryPage.locator('[data-playcanvas-runtime]').or(primaryWidget).first()
        await expectMmoommCanvasContained(primaryRuntimeSurface, primaryCanvas, 'MMOOMM failed reconnect runtime')
        await expectNoPageHorizontalOverflow(primaryPage, 'MMOOMM runtime after failed reconnect')
        for (const viewport of [
            { label: 'desktop', size: { width: 1920, height: 1080 } },
            { label: 'tablet', size: { width: 768, height: 1024 } },
            { label: 'mobile', size: { width: 390, height: 844 } }
        ]) {
            await primaryPage.setViewportSize(viewport.size)
            await expectNoPageHorizontalOverflow(primaryPage, `MMOOMM failed reconnect ${viewport.label} viewport`)
            await expectMmoommCanvasContained(primaryRuntimeSurface, primaryCanvas, `MMOOMM failed reconnect ${viewport.label} viewport`)
        }
        return movementTrace
    } finally {
        await primaryPage
            .context()
            .setOffline(false)
            .catch(() => undefined)
        if (!secondSessionClosed) await secondSession.context.close().catch(() => undefined)
        // The responsive reconnect checks temporarily resize the caller's page.
        if (originalPrimaryViewport) await primaryPage.setViewportSize(originalPrimaryViewport).catch(() => undefined)
    }
}

export const expectMmoommAuthenticatedNonMemberMatchmakeRejected = async (credentials: UserCredentials, applicationId: string) => {
    const api = await createLoggedInApiContext(credentials)
    try {
        const env = loadE2eEnvironment()
        const cookieHeader = Array.from((api.cookies as Map<string, string>).entries())
            .map(([name, value]) => `${name}=${value}`)
            .join('; ')
        const csrfToken = await fetchCsrfToken(api)
        const response = await fetch(new URL('/matchmake/joinOrCreate/fixed_tick_scene', env.baseURL), {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                Origin: new URL(env.baseURL).origin,
                'x-csrf-token': csrfToken,
                ...(cookieHeader ? { Cookie: cookieHeader } : {})
            },
            body: JSON.stringify({
                accessMode: 'member',
                applicationId,
                targetObjects: { station: { x: 999, y: 0, z: 999 } },
                cruiseSpeed: 999
            })
        })
        expect(response.status, 'authenticated non-member matchmaking must fail with the server authorization contract').toBe(403)
        expect(await response.json()).toEqual({ error: 'Forbidden' })
    } finally {
        await disposeApiContext(api)
    }
}

export const expectMmoommUnauthenticatedMatchmakeRejected = async (applicationId: string) => {
    const api = await createApiContext()
    try {
        const csrfToken = await fetchCsrfToken(api)
        const response = await requestApi(api, '/matchmake/joinOrCreate/fixed_tick_scene', {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                Origin: new URL(api.baseURL).origin,
                'x-csrf-token': csrfToken
            },
            body: JSON.stringify({
                accessMode: 'member',
                applicationId,
                targetObjects: { station: { x: 999, y: 0, z: 999 } },
                cruiseSpeed: 999
            })
        })
        expect(response.status, 'anonymous member matchmaking must fail with the server authentication contract').toBe(401)
        expect(await response.json()).toEqual({ error: 'Unauthorized' })
    } finally {
        await disposeApiContext(api)
    }
}
