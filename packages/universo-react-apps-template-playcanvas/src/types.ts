export type PlayCanvasApplicationDisposer = () => void

export interface PlayCanvasApplicationSlots {
    readonly root: HTMLDivElement
    readonly toolbar: HTMLDivElement
    readonly navigation: HTMLElement
    readonly panel: HTMLElement
    readonly overlay: HTMLDivElement
    readonly status: HTMLDivElement
    readonly viewport: HTMLDivElement
    readonly canvas: HTMLCanvasElement
}

export interface PlayCanvasRuntimeLabels {
    readonly toolbar: string
    readonly navigation: string
    readonly panel: string
    readonly overlay: string
    readonly status: string
    readonly viewport: string
    readonly canvas: string
    readonly fullscreen: string
}

export interface PlayCanvasApplicationRuntimeProps {
    readonly labels: PlayCanvasRuntimeLabels
    readonly onMount: (slots: PlayCanvasApplicationSlots) => PlayCanvasApplicationDisposer
}
