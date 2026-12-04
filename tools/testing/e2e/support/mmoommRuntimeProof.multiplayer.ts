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
import { expectMmoommCanvasContained, expectMmoommRuntimeNoTechnicalLeakage, readCanvasNumberDataset } from './mmoommRuntimeProof.canvas'
import { flyMiningShipToPoint, waitUntilMiningShipNear } from './mmoommMiningProof'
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

export const expectMmoommSecondClientAndReconnect = async (
    browser: Browser,
    credentials: UserCredentials,
    primaryPage: Page,
    primaryCanvas: Locator,
    primaryWidget: Locator,
    applicationId: string
): Promise<MmoommRuntimeParityTrace> => {
    const secondSession = await createLoggedInBrowserContext(browser, credentials)
    let secondSessionClosed = false
    try {
        const secondPage = secondSession.page
        await secondPage.goto(`/a/${applicationId}`)
        await openMmoommSpaceSection(secondPage)
        const secondWidget = secondPage.getByTestId('playcanvas-canvas-widget')
        const secondCanvas = secondPage.getByTestId('playcanvas-canvas')
        await expect(secondCanvas).toHaveAttribute('data-realtime-status', 'connected', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(secondCanvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(secondCanvas).toHaveAttribute('data-ship-count', '2', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(secondCanvas).toHaveAttribute('data-remote-ship-count', '1', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(primaryCanvas).toHaveAttribute('data-ship-count', '2', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(primaryCanvas).toHaveAttribute('data-remote-ship-count', '1', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
        await expect(primaryWidget.getByTestId('playcanvas-participants-status')).toContainText(/ships:\s*2/i)
        await expect(secondWidget.getByTestId('playcanvas-participants-status')).toContainText(/ships:\s*2/i)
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
        await primaryWidget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME }).click()
        await expect(primaryCanvas).toHaveAttribute('data-last-intent-kind', 'move_to_object', { timeout: 15_000 })
        await expect
            .poll(
                async () => {
                    const nextRemote = await readCanvasVectorDataset(secondCanvas, 'remoteShip')
                    return nextRemote !== null && vectorDistance(remoteBefore, nextRemote) > 0.5
                },
                { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT }
            )
            .toBe(true)
        await expect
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

        await primaryPage.context().setOffline(true)
        await expect(primaryCanvas).toHaveAttribute('data-realtime-status', 'reconnecting', { timeout: 15_000 })
        await expect(primaryWidget.getByTestId('playcanvas-realtime-status')).toContainText(/reconnecting/i)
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
        const reconnectRetreatPoint = { x: 18, y: 3, z: -9 }
        await flyMiningShipToPoint(primaryPage, reconnectRetreatPoint, 'MMOOMM post-reconnect retreat')
        await waitUntilMiningShipNear(primaryPage, reconnectRetreatPoint, 'MMOOMM post-reconnect retreat arrival', 30)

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
        await expect(primaryWidget.getByText(/realtime control could not reconnect/i)).toBeVisible()
        await expect(primaryWidget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })).toBeDisabled()
        await expect(primaryWidget.getByRole('button', { name: MMOOMM_STOP_BUTTON_NAME })).toBeDisabled()
        await primaryPage.getByTestId('runtime-language-switcher').click()
        await primaryPage.getByRole('menu').getByRole('menuitem', { name: 'Russian', exact: true }).click()
        await expect(primaryPage.locator('html')).toHaveAttribute('lang', 'ru')
        await expect(primaryWidget.getByText('Не удалось восстановить подключение к управлению движением.', { exact: true })).toBeVisible()
        await expect(primaryCanvas).toHaveAttribute('data-realtime-status', 'failed_reconnect')
        await expect(primaryWidget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })).toBeDisabled()
        await expectNoPageHorizontalOverflow(primaryPage, 'MMOOMM failed reconnect runtime in Russian')
        await expectMmoommRuntimeNoTechnicalLeakage(primaryWidget, 'MMOOMM failed reconnect runtime widget')
        await expectMmoommCanvasContained(primaryWidget, primaryCanvas, 'MMOOMM failed reconnect runtime')
        await expectNoPageHorizontalOverflow(primaryPage, 'MMOOMM runtime after failed reconnect')
        for (const viewport of [
            { label: 'desktop', size: { width: 1920, height: 1080 } },
            { label: 'tablet', size: { width: 768, height: 1024 } },
            { label: 'mobile', size: { width: 390, height: 844 } }
        ]) {
            await primaryPage.setViewportSize(viewport.size)
            await expectNoPageHorizontalOverflow(primaryPage, `MMOOMM failed reconnect ${viewport.label} viewport`)
            await expectMmoommCanvasContained(primaryWidget, primaryCanvas, `MMOOMM failed reconnect ${viewport.label} viewport`)
        }
        return movementTrace
    } finally {
        await primaryPage
            .context()
            .setOffline(false)
            .catch(() => undefined)
        if (!secondSessionClosed) await secondSession.context.close().catch(() => undefined)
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
