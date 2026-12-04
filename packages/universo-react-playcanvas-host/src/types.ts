import type { Application } from '@universo-react/playcanvas-engine'
import type {
    PlayCanvasHostAdapter as SharedPlayCanvasHostAdapter,
    PlayCanvasHostAdapterContext as SharedPlayCanvasHostAdapterContext,
    PlayCanvasHostAdapterMount
} from '@teknokomo/platformo-react-contracts/playcanvas/host'

export { PLAYCANVAS_HOST_CONTRACT_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'
export type {
    CanvasPickResult,
    PlayCanvasBrowserAdapterOptions,
    PlayCanvasBrowserProductAdapterManifest,
    PlayCanvasBrowserProductRuntimeAdapter,
    PlayCanvasBrowserRuntimeProjection,
    PlayCanvasBrowserRuntimeProjectionInput,
    PlayCanvasHostBridge,
    PlayCanvasHostIntent,
    PlayCanvasParticipantSummary,
    PlayCanvasSceneObjectConfig,
    PlayCanvasScriptEntity,
    PlayCanvasVector3Like,
    PlayCanvasWidgetActionModel,
    PlayCanvasWidgetAlertModel,
    PlayCanvasWidgetChoice,
    PlayCanvasWidgetChoicePanel,
    PlayCanvasWidgetController,
    PlayCanvasWidgetControllerInput,
    PlayCanvasWidgetDialogAction,
    PlayCanvasWidgetDialogField,
    PlayCanvasWidgetDialogModel,
    PlayCanvasWidgetDialogProgress,
    PlayCanvasWidgetDialogRow,
    PlayCanvasWidgetDialogSection,
    PlayCanvasWidgetDataClient,
    PlayCanvasWidgetHostCapabilities,
    PlayCanvasWidgetHudItem,
    PlayCanvasWidgetRealtimeStatus,
    PlayCanvasWidgetStatusModel,
    PlayCanvasWidgetText,
    PlayCanvasWidgetTextValue,
    PlayCanvasWidgetTone,
    PlayCanvasWidgetViewModel
} from '@teknokomo/platformo-react-contracts/playcanvas/host'

export type PlayCanvasHostAdapter = SharedPlayCanvasHostAdapter<HTMLCanvasElement, HTMLDivElement>
export type PlayCanvasHostAdapterContext = SharedPlayCanvasHostAdapterContext<HTMLCanvasElement, HTMLDivElement> & {
    app: Application
}
export type { PlayCanvasHostAdapterMount }
