import {
    PLAYCANVAS_HOST_CONTRACT_VERSION,
    type PlayCanvasHostAdapter,
    type PlayCanvasSceneObjectConfig,
    type PlayCanvasWidgetController,
    type PlayCanvasWidgetViewModel
} from './types'
import { createBoxEntity, createStandardMaterial, Color, Entity } from '@universo-react/playcanvas-engine'

const CAMERA_ACTIONS = [
    {
        id: 'camera-reset',
        label: { key: 'playcanvasCanvas.resetCamera', defaultValue: 'Reset camera' },
        icon: 'reset-view',
        disabled: false
    },
    {
        id: 'camera-zoom-in',
        label: { key: 'playcanvasCanvas.zoomIn', defaultValue: 'Zoom in' },
        icon: 'zoom-in',
        disabled: false,
        shortcut: '+'
    },
    {
        id: 'camera-zoom-out',
        label: { key: 'playcanvasCanvas.zoomOut', defaultValue: 'Zoom out' },
        icon: 'zoom-out',
        disabled: false,
        shortcut: '-'
    },
    {
        id: 'camera-rotate-left',
        label: { key: 'playcanvasCanvas.rotateLeft', defaultValue: 'Rotate left' },
        icon: 'rotate-left',
        disabled: false,
        shortcut: 'ArrowLeft'
    },
    {
        id: 'camera-rotate-right',
        label: { key: 'playcanvasCanvas.rotateRight', defaultValue: 'Rotate right' },
        icon: 'rotate-right',
        disabled: false,
        shortcut: 'ArrowRight'
    }
] as const

const BASIC_SCENE_VIEW_MODEL: PlayCanvasWidgetViewModel = {
    status: {
        id: 'static',
        message: { key: 'playcanvasCanvas.staticMode', defaultValue: 'Static scene' },
        tone: 'default',
        testId: 'playcanvas-widget-status'
    },
    participants: { total: 0, remote: 0 },
    showViewOnly: false,
    actions: CAMERA_ACTIONS,
    hud: { visible: false, items: [] },
    panels: [],
    dialogs: [],
    alerts: []
}

const createBasicSceneWidgetController = (
    controlCamera: (action: string) => void,
    dragCamera: (deltaX: number, deltaY: number) => void
): PlayCanvasWidgetController => ({
    getSnapshot: () => BASIC_SCENE_VIEW_MODEL,
    subscribe: () => () => undefined,
    dispatch(input) {
        if (input.type === 'activate') {
            const controls: Record<string, string> = {
                'camera-reset': 'reset',
                'camera-zoom-in': 'zoomIn',
                'camera-zoom-out': 'zoomOut',
                'camera-rotate-left': 'rotateLeft',
                'camera-rotate-right': 'rotateRight'
            }
            const action = controls[input.actionId]
            if (action) controlCamera(action)
            return
        }
        if (input.type === 'keyboard') {
            const shortcuts: Record<string, string> = {
                '+': 'zoomIn',
                '=': 'zoomIn',
                '-': 'zoomOut',
                _: 'zoomOut',
                ArrowLeft: 'rotateLeft',
                ArrowRight: 'rotateRight'
            }
            const action = shortcuts[input.key]
            if (action) controlCamera(action)
            return
        }
        if (input.type === 'camera-drag') dragCamera(input.deltaX, input.deltaY)
    }
})

/** Generic render-only scene fallback for manifests without a product adapter. */
export const createBasicPlayCanvasSceneAdapter = (sceneObjects: readonly PlayCanvasSceneObjectConfig[]): PlayCanvasHostAdapter => ({
    contractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
    mount({ app }) {
        const playCanvasApp = app as import('@universo-react/playcanvas-engine').Application
        const entities = new Map<string, import('@universo-react/playcanvas-engine').Entity>()
        playCanvasApp.scene.ambientLight = new Color(0.28, 0.3, 0.34)

        const light = new Entity('host-main-light')
        light.addComponent('light', { type: 'directional', intensity: 1.4 })
        light.setEulerAngles(45, 45, 0)
        playCanvasApp.root.addChild(light)

        const cameraObject = sceneObjects.find((object) => object.role === 'camera')
        const camera = new Entity(cameraObject?.id ?? 'host-camera')
        camera.addComponent('camera', { clearColor: new Color(0.02, 0.025, 0.035) })
        if (cameraObject) {
            camera.setPosition(cameraObject.position.x, cameraObject.position.y, cameraObject.position.z)
            entities.set(cameraObject.id, camera)
        }
        playCanvasApp.root.addChild(camera)

        let yaw = Math.PI / 4
        let pitch = Math.PI / 7
        let distance = 200
        if (cameraObject) {
            distance = Math.max(8, Math.hypot(cameraObject.position.x, cameraObject.position.y, cameraObject.position.z))
            yaw = Math.atan2(cameraObject.position.x, cameraObject.position.z)
            pitch = Math.asin(Math.min(1, Math.max(-1, cameraObject.position.y / distance)))
        }
        const updateCamera = (): void => {
            const horizontal = Math.cos(pitch) * distance
            camera.setPosition(Math.sin(yaw) * horizontal, Math.sin(pitch) * distance, Math.cos(yaw) * horizontal)
            camera.lookAt(0, 0, 0)
        }
        const controlCamera = (action: string): void => {
            if (action === 'reset') {
                yaw = Math.PI / 4
                pitch = Math.PI / 7
                distance = 200
            } else if (action === 'zoomIn') {
                distance = Math.max(8, distance * 0.85)
            } else if (action === 'zoomOut') {
                distance = Math.min(800, distance / 0.85)
            } else if (action === 'rotateLeft') {
                yaw -= 0.2
            } else if (action === 'rotateRight') {
                yaw += 0.2
            }
            updateCamera()
        }
        updateCamera()

        const material = createStandardMaterial(new Color(1, 1, 1))
        for (const object of sceneObjects) {
            if (object.role === 'camera') continue
            const entity = createBoxEntity({
                name: object.id,
                position: object.position,
                scale: object.scale,
                material
            })
            entities.set(object.id, entity)
            playCanvasApp.root.addChild(entity)
        }
        const dragCamera = (deltaX: number, deltaY: number): void => {
            yaw -= deltaX * 0.005
            pitch = Math.min(Math.PI / 2 - 0.05, Math.max(-Math.PI / 2 + 0.05, pitch - deltaY * 0.005))
            updateCamera()
        }
        const widgetController = createBasicSceneWidgetController(controlCamera, dragCamera)
        return {
            entities,
            widgetController,
            onCameraControl: controlCamera,
            onCameraDrag: dragCamera,
            onWheelZoom: (direction) => controlCamera(direction === 'in' ? 'zoomIn' : 'zoomOut')
        }
    }
})
