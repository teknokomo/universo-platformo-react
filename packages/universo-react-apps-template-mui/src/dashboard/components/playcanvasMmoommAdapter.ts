import * as pc from '@universo-react/playcanvas-engine'
import { createMoveToObjectIntent, createMoveToPointIntent, createStopIntent, type MovementIntent } from '@universo-react/colyseus-client'
import type { MmoommVisualLabScene } from '@universo-react/types'
import { createBoxEntity, createStandardMaterial, type Vector3Like } from '@universo-react/playcanvas-engine'
import {
    PLAYCANVAS_HOST_CONTRACT_VERSION,
    resolvePlayCanvasCanvasApplicationId,
    type PlayCanvasHostAdapter,
    type PlayCanvasHostBridge,
    type PlayCanvasHostIntent
} from '@universo-react/playcanvas-host'
import {
    addVector,
    crossVector,
    dotVector,
    DEFAULT_INTENT_DISTANCE,
    FLIGHT_CONTROL_SCRIPT_NAME,
    FOLLOW_CAMERA_SCRIPT_NAME,
    type FlightControlRuntimeApi,
    type FollowCameraRuntimeApi,
    normalizeForward,
    normalizeVector,
    type CanvasPickResult,
    REMOTE_SHIPS_SCRIPT_NAME,
    type RemoteShipsRuntimeApi,
    scaleVector,
    getEntityScriptInstance
} from './playcanvasRuntimeMath'
import { mountVisualLinkupLabRuntime } from './visualLinkupLabRuntime'
import { connectMmoommRealtime } from './playcanvasMmoommRealtime'
import { createMmoommMiningLayer } from './playcanvasMmoommMining'

export {
    isFiniteVector3,
    isRealtimeMovementEnabled,
    type FixedTickSceneState,
    type FixedTickShipState,
    type PlayCanvasControlCanvas,
    type PlayCanvasMmoommRuntimeOptions,
    type PlayCanvasRuntimeSceneConfig,
    type RealtimeStatus,
    type SceneObjectConfig
} from './playcanvasMmoommRuntimeContract'
import type { PlayCanvasControlCanvas, PlayCanvasMmoommRuntimeOptions, RealtimeStatus } from './playcanvasMmoommRuntimeContract'
import { isFiniteVector3, isRealtimeMovementEnabled } from './playcanvasMmoommRuntimeContract'

export const createMmoommPlayCanvasAdapter = (options: PlayCanvasMmoommRuntimeOptions): PlayCanvasHostAdapter => ({
    contractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
    mount({ app, canvas }) {
        let disposed = false
        const entities = new Map<string, pc.Entity>()
        const localShipIdRef = { current: null as string | null }
        const intentSeqRef = { current: 0 }
        const predictionQueueRef = { current: [] as Array<{ seq: number; target: Vector3Like | null }> }
        const authoritativeUpdateCountRef = { current: 0 }
        const { sceneObjects, controlledObjectId, targetObjectId, canControlScene, sceneConfig } = options
        const controlledSceneObject = sceneObjects.find((object) => object.id === controlledObjectId)
        const controlledHalfExtents = controlledSceneObject
            ? {
                  x: Math.abs(controlledSceneObject.scale.x) / 2,
                  y: Math.abs(controlledSceneObject.scale.y) / 2,
                  z: Math.abs(controlledSceneObject.scale.z) / 2
              }
            : { x: 0, y: 0, z: 0 }
        app.scene.ambientLight = new pc.Color(0.25, 0.25, 0.25)
        const light = new pc.Entity('main-light')
        light.addComponent('light', { type: 'directional', intensity: 1.5 })
        light.setEulerAngles(45, 45, 0)
        app.root.addChild(light)

        const cameraObject = sceneObjects.find((object) => object.role === 'camera')
        const camera = new pc.Entity(cameraObject?.id ?? 'follow-camera')
        camera.addComponent('camera', { clearColor: new pc.Color(0.02, 0.025, 0.035) })
        if (cameraObject) {
            camera.setPosition(cameraObject.position.x, cameraObject.position.y, cameraObject.position.z)
            entities.set(cameraObject.id, camera)
        }
        app.root.addChild(camera)

        const material = createStandardMaterial(new pc.Color(1, 1, 1))
        for (const object of sceneObjects) {
            if (object.role === 'camera') continue
            const entity = createBoxEntity({
                name: object.id,
                position: object.position,
                scale: object.scale,
                material
            })
            entities.set(object.id, entity)
            app.root.addChild(entity)
        }

        const controlled = entities.get(controlledObjectId)
        if (!controlled) {
            throw new Error('Controlled scene object is missing')
        }

        const resolveFlightControl = (): FlightControlRuntimeApi | null =>
            getEntityScriptInstance<FlightControlRuntimeApi>(controlled, FLIGHT_CONTROL_SCRIPT_NAME)
        const resolveFollowCameraApi = (): FollowCameraRuntimeApi | null =>
            getEntityScriptInstance<FollowCameraRuntimeApi>(camera, FOLLOW_CAMERA_SCRIPT_NAME)
        const resolveRemoteShips = (): RemoteShipsRuntimeApi | null =>
            getEntityScriptInstance<RemoteShipsRuntimeApi>(controlled, REMOTE_SHIPS_SCRIPT_NAME)

        const resolveCanvasRay = (clientX: number, clientY: number) => {
            const cameraComponent = camera.camera
            if (!cameraComponent) {
                return null
            }
            const rect = canvas.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) {
                return null
            }
            const screenX = ((clientX - rect.left) / rect.width) * canvas.width
            const screenY = ((clientY - rect.top) / rect.height) * canvas.height
            const near = cameraComponent.screenToWorld(screenX, screenY, cameraComponent.nearClip)
            const far = cameraComponent.screenToWorld(screenX, screenY, cameraComponent.farClip)
            const direction = far.clone().sub(near).normalize()
            return { origin: near, direction }
        }

        const intersectAabb = (origin: pc.Vec3, direction: pc.Vec3, center: Vector3Like, halfExtents: Vector3Like): number | null => {
            let nearT = -Infinity
            let farT = Infinity
            const axes: Array<'x' | 'y' | 'z'> = ['x', 'y', 'z']

            for (const axis of axes) {
                const originValue = origin[axis]
                const directionValue = direction[axis]
                const min = center[axis] - halfExtents[axis]
                const max = center[axis] + halfExtents[axis]

                if (Math.abs(directionValue) < 0.000001) {
                    if (originValue < min || originValue > max) {
                        return null
                    }
                    continue
                }

                const first = (min - originValue) / directionValue
                const second = (max - originValue) / directionValue
                const axisNear = Math.min(first, second)
                const axisFar = Math.max(first, second)
                nearT = Math.max(nearT, axisNear)
                farT = Math.min(farT, axisFar)

                if (nearT > farT) {
                    return null
                }
            }

            return farT >= 0 ? Math.max(0, nearT) : null
        }

        const pickAt = (clientX: number, clientY: number, includeFlightPlane: boolean): CanvasPickResult | null => {
            const ray = resolveCanvasRay(clientX, clientY)
            if (!ray) {
                return null
            }
            const rect = canvas.getBoundingClientRect()

            let selected: { objectId: string; distance: number } | null = null
            for (const object of sceneObjects) {
                if (!object.selectable || object.id === controlledObjectId) {
                    continue
                }
                const hit = intersectAabb(ray.origin, ray.direction, object.position, {
                    x: Math.abs(object.scale.x) / 2,
                    y: Math.abs(object.scale.y) / 2,
                    z: Math.abs(object.scale.z) / 2
                })
                if (hit !== null && (!selected || hit < selected.distance)) {
                    selected = { objectId: object.id, distance: hit }
                }
            }

            if (selected) {
                const object = sceneObjects.find((item) => item.id === selected?.objectId)
                return object ? { objectId: object.id, point: object.position } : null
            }

            if (!includeFlightPlane) {
                return null
            }

            const controlledPosition = entities.get(controlledObjectId)?.getPosition()
            if (!controlledPosition) {
                return null
            }
            const distance = sceneConfig?.intentDistance ?? DEFAULT_INTENT_DISTANCE
            const centerRay = resolveCanvasRay(rect.left + rect.width / 2, rect.top + rect.height / 2)
            const centerForward = normalizeVector(
                centerRay
                    ? { x: centerRay.direction.x, y: centerRay.direction.y, z: centerRay.direction.z }
                    : resolveFlightControl()?.getForward() ?? { x: 1, y: 0, z: 0 }
            )
            const worldUp = { x: 0, y: 1, z: 0 }
            const right = normalizeForward(crossVector(centerForward, worldUp), { x: 1, y: 0, z: 0 })
            const up = normalizeForward(crossVector(right, centerForward), worldUp)
            const horizontalOffset = rect.width > 0 ? ((clientX - rect.left) / rect.width - 0.5) * 1.5 : 0
            const verticalOffset = rect.height > 0 ? (0.5 - (clientY - rect.top) / rect.height) * 1.5 : 0
            const farFromShip = {
                x: ray.origin.x + ray.direction.x * distance - controlledPosition.x,
                y: ray.origin.y + ray.direction.y * distance - controlledPosition.y,
                z: ray.origin.z + ray.direction.z * distance - controlledPosition.z
            }
            const farDirection = normalizeVector(farFromShip)
            const isBehindCameraForward = dotVector(farDirection, centerForward) < 0.05
            const direction = normalizeVector(
                isBehindCameraForward
                    ? addVector(addVector(centerForward, scaleVector(right, horizontalOffset)), scaleVector(up, verticalOffset))
                    : farDirection
            )
            return {
                point: {
                    x: controlledPosition.x + direction.x * distance,
                    y: controlledPosition.y + direction.y * distance,
                    z: controlledPosition.z + direction.z * distance
                }
            }
        }

        const mining = createMmoommMiningLayer({
            app,
            canvas,
            camera,
            controlledObjectId,
            entities,
            resolveFlightControl,
            resolveCanvasRay
        })

        // PlayCanvas invokes update/postUpdate on manifest-attached scripts;
        // the widget only projects room/camera state into HUD markers and
        // animates the mining effects here.
        const handleUpdate = (updateDt: number): void => {
            const controlledEntity = entities.get(controlledObjectId)
            if (!controlledEntity) return

            const nextPosition = controlledEntity.getPosition()
            const nextPositionValue = { x: nextPosition.x, y: nextPosition.y, z: nextPosition.z }
            canvas.dataset.authoritativeUpdates = String(authoritativeUpdateCountRef.current)

            const flightControl = resolveFlightControl()
            const shipForward = flightControl?.getForward() ?? { x: 1, y: 0, z: 0 }
            if (!flightControl) {
                canvas.dataset.shipX = nextPosition.x.toFixed(2)
                canvas.dataset.shipY = nextPosition.y.toFixed(2)
                canvas.dataset.shipZ = nextPosition.z.toFixed(2)
                canvas.dataset.shipForwardX = shipForward.x.toFixed(4)
                canvas.dataset.shipForwardY = shipForward.y.toFixed(4)
                canvas.dataset.shipForwardZ = shipForward.z.toFixed(4)
            }
            const cameraComponent = camera.camera
            const stationEntity = targetObjectId ? entities.get(targetObjectId) : null
            if (cameraComponent && stationEntity) {
                const shipScreen = cameraComponent.worldToScreen(new pc.Vec3(nextPosition.x, nextPosition.y, nextPosition.z))
                const nosePosition = {
                    x: nextPositionValue.x + shipForward.x * controlledHalfExtents.x,
                    y: nextPositionValue.y + shipForward.y * controlledHalfExtents.x,
                    z: nextPositionValue.z + shipForward.z * controlledHalfExtents.x
                }
                const noseScreen = cameraComponent.worldToScreen(new pc.Vec3(nosePosition.x, nosePosition.y, nosePosition.z))
                const stationScreen = cameraComponent.worldToScreen(stationEntity.getPosition())
                canvas.dataset.shipScreenX = shipScreen.x.toFixed(1)
                canvas.dataset.shipScreenY = shipScreen.y.toFixed(1)
                canvas.dataset.shipNoseScreenX = noseScreen.x.toFixed(1)
                canvas.dataset.shipNoseScreenY = noseScreen.y.toFixed(1)
                canvas.dataset.stationScreenX = stationScreen.x.toFixed(1)
                canvas.dataset.stationScreenY = stationScreen.y.toFixed(1)
            }

            mining.update(updateDt)
        }

        const dispatchHostIntent = (intent: PlayCanvasHostIntent): number | null => {
            const room = realtime.getRoom()
            const currentRealtimeStatus = (canvas.dataset.realtimeStatus as RealtimeStatus | undefined) ?? 'connecting'
            if (!room || !localShipIdRef.current || !isRealtimeMovementEnabled(currentRealtimeStatus, canControlScene)) {
                return null
            }

            const sequence = intentSeqRef.current + 1
            if (!Number.isInteger(sequence) || sequence <= 0 || sequence > 2147483647) {
                return null
            }

            const controlledEntity = entities.get(controlledObjectId)
            const currentPosition = controlledEntity?.getPosition()
            const currentPositionValue = currentPosition ? { x: currentPosition.x, y: currentPosition.y, z: currentPosition.z } : null
            let predictionTarget: Vector3Like | null = null
            let sentIntent: MovementIntent
            if (intent.type === 'stop') {
                sentIntent = createStopIntent(sequence)
            } else if (intent.type === 'move_to_object') {
                const objectId = intent.objectId.trim()
                if (!objectId || objectId.length > 128) {
                    return null
                }
                sentIntent = createMoveToObjectIntent(objectId, sequence)
                const object = sceneObjects.find((item) => item.id === objectId)
                predictionTarget = object?.position ?? null
            } else {
                if (!isFiniteVector3(intent.target)) {
                    return null
                }
                const target = { x: intent.target.x, y: intent.target.y, z: intent.target.z }
                sentIntent = createMoveToPointIntent(target, sequence)
                predictionTarget = target
            }

            try {
                room.send('intent', sentIntent)
            } catch {
                return null
            }
            intentSeqRef.current = sequence

            if (intent.type === 'stop') {
                predictionQueueRef.current = [{ seq: sequence, target: null }]
                resolveFlightControl()?.setPredictionTarget(null)
                canvas.dataset.lastIntentKind = 'stop'
                canvas.dataset.predictionActive = 'false'
                delete canvas.dataset.lastIntentObjectId
                delete canvas.dataset.lastIntentTargetX
                delete canvas.dataset.lastIntentTargetY
                delete canvas.dataset.lastIntentTargetZ
            } else {
                const remoteShipCount = Number(canvas.dataset.remoteShipCount)
                const shouldPredictMovement = !Number.isFinite(remoteShipCount) || remoteShipCount <= 0
                const flightControl = resolveFlightControl()
                const safeTarget =
                    currentPositionValue && predictionTarget
                        ? flightControl?.resolveTarget?.(predictionTarget) ?? predictionTarget
                        : predictionTarget
                const canPredictMovement = Boolean(flightControl)
                const predictedTarget = canPredictMovement && shouldPredictMovement ? safeTarget : null
                predictionQueueRef.current.push({ seq: sequence, target: predictedTarget })
                flightControl?.setPredictionTarget(predictedTarget)
                if (currentPositionValue && predictedTarget) {
                    flightControl?.updateDesiredOrientation(currentPositionValue, predictedTarget)
                }
                canvas.dataset.lastIntentKind = intent.type
                canvas.dataset.predictionActive = predictedTarget ? 'true' : 'false'
                if (intent.type === 'move_to_object') {
                    canvas.dataset.lastIntentObjectId = intent.objectId.trim()
                } else {
                    delete canvas.dataset.lastIntentObjectId
                }
                if (safeTarget) {
                    canvas.dataset.lastIntentTargetX = safeTarget.x.toFixed(2)
                    canvas.dataset.lastIntentTargetY = safeTarget.y.toFixed(2)
                    canvas.dataset.lastIntentTargetZ = safeTarget.z.toFixed(2)
                } else {
                    delete canvas.dataset.lastIntentTargetX
                    delete canvas.dataset.lastIntentTargetY
                    delete canvas.dataset.lastIntentTargetZ
                }
            }
            resolveFlightControl()?.setPendingPredictionCount(predictionQueueRef.current.length)
            return sequence
        }

        ;(canvas as PlayCanvasControlCanvas).__playcanvasMoveToTarget = (target, objectId) => {
            const intent: PlayCanvasHostIntent = !target
                ? { type: 'stop' }
                : typeof objectId === 'string' && objectId.trim()
                ? { type: 'move_to_object', objectId: objectId.trim() }
                : { type: 'move_to_point', target }
            void dispatchHostIntent(intent)
        }
        ;(canvas as PlayCanvasControlCanvas).__playcanvasPickAt = pickAt

        const getParticipants = (): { total: number; remote: number } => {
            const total = Number(canvas.dataset.shipCount)
            const remote = Number(canvas.dataset.remoteShipCount)
            return {
                total: Number.isInteger(total) && total >= 0 ? total : 0,
                remote: Number.isInteger(remote) && remote >= 0 ? remote : 0
            }
        }
        const sendIntent = (intent: PlayCanvasHostIntent): boolean => dispatchHostIntent(intent) !== null
        const handleCameraControl = (detail: string): void => {
            const cameraApi = resolveFollowCameraApi()
            if (!cameraApi) return
            if (detail === 'zoomIn') cameraApi.zoomBy(-12)
            else if (detail === 'zoomOut') cameraApi.zoomBy(12)
            else if (detail === 'rotateLeft') cameraApi.rotateBy(-0.25)
            else if (detail === 'rotateRight') cameraApi.rotateBy(0.25)
            else if (detail === 'reset') cameraApi.resetView()
        }
        const handleCameraDrag = (deltaX: number, deltaY: number): void => {
            resolveFollowCameraApi()?.setDragDelta(deltaX, deltaY)
        }
        const realtime = connectMmoommRealtime({
            applicationId: options.applicationId,
            apiBaseUrl: options.apiBaseUrl,
            runtimeAccessMode: options.runtimeAccessMode,
            widgetId: options.widgetId,
            currentWorkspaceId: options.currentWorkspaceId,
            objectCollectionId: options.objectCollectionId,
            moduleCodename: options.moduleCodename,
            canvas,
            canControlScene,
            controlledObjectId,
            entities,
            isDisposed: () => disposed,
            resolveFlightControl,
            resolveRemoteShips,
            localShipIdRef,
            intentSeqRef,
            predictionQueueRef,
            authoritativeUpdateCountRef,
            setRealtimeStatus: options.setRealtimeStatus,
            setParticipantSummary: options.setParticipantSummary,
            setLocalShipAssigned: options.setLocalShipAssigned
        })

        const hostBridge: PlayCanvasHostBridge = {
            sendIntent,
            pickAt,
            getParticipants
        }

        return {
            entities,
            hostBridge,
            ready: realtime.ready,
            onCameraControl: handleCameraControl,
            onCameraDrag: handleCameraDrag,
            onWheelZoom: (direction) => resolveFollowCameraApi()?.zoomBy(direction === 'in' ? -12 : 12),
            onUpdate: handleUpdate,
            dispose: () => {
                disposed = true
                realtime.dispose()
                mining.dispose()
                delete (canvas as PlayCanvasControlCanvas).__playcanvasMoveToTarget
                delete (canvas as PlayCanvasControlCanvas).__playcanvasPickAt
                delete canvas.dataset.remoteShipCount
                delete canvas.dataset.remoteShipX
                delete canvas.dataset.remoteShipY
                delete canvas.dataset.remoteShipZ
                delete canvas.dataset.remoteShipForwardX
                delete canvas.dataset.remoteShipForwardY
                delete canvas.dataset.remoteShipForwardZ
                predictionQueueRef.current = []
            }
        }
    }
})

export const mountMmoommVisualLabRuntime = (options: {
    canvas: HTMLCanvasElement
    container: HTMLDivElement
    visualLabScene: MmoommVisualLabScene
    requiresRuntimeModule: boolean
    widgetId?: string
}): (() => void) =>
    mountVisualLinkupLabRuntime({
        ...options,
        applicationId: resolvePlayCanvasCanvasApplicationId(options.widgetId)
    })
