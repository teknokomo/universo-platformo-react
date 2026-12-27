import type { Button } from '@playcanvas/pcui'

type PcuiButtonInstance = Pick<Button, 'dom' | 'destroy'>
type PcuiButtonLoader = (label: string) => Promise<PcuiButtonInstance>

export interface FullscreenControlOptions {
    readonly label: string
    readonly isPressed: () => boolean
    readonly onActivate: () => void | Promise<void>
    readonly loadPcuiButton?: PcuiButtonLoader
}

export interface FullscreenControlHandle {
    dispose: () => void
    refresh: () => void
}

async function loadPcuiButton(_label: string): Promise<PcuiButtonInstance> {
    const [{ Button }] = await Promise.all([import('@playcanvas/pcui'), import('@playcanvas/pcui/styles')])
    return new Button({ text: '⛶' })
}

export function mountFullscreenControl(host: HTMLElement, options: FullscreenControlOptions): FullscreenControlHandle {
    const fallbackButton = host.ownerDocument.createElement('button')
    fallbackButton.type = 'button'
    fallbackButton.className = 'playcanvasApplicationRuntime__fullscreenFallback'
    fallbackButton.textContent = '⛶'
    fallbackButton.setAttribute('aria-label', options.label)
    fallbackButton.setAttribute('title', options.label)
    fallbackButton.setAttribute('data-tooltip', options.label)
    fallbackButton.setAttribute('data-playcanvas-fullscreen-control', '')
    host.replaceChildren(fallbackButton)

    let disposed = false
    let pcuiButton: PcuiButtonInstance | undefined
    let pcuiDom: HTMLElement | undefined
    let pcuiKeydown: ((event: KeyboardEvent) => void) | undefined

    const invoke = () => {
        void Promise.resolve(options.onActivate()).then(refresh, refresh)
    }
    const refresh = () => {
        const pressed = String(options.isPressed())
        fallbackButton.setAttribute('aria-pressed', pressed)
        pcuiDom?.setAttribute('aria-pressed', pressed)
    }
    const handleClick = () => invoke()

    fallbackButton.addEventListener('click', handleClick)
    refresh()

    const loader = options.loadPcuiButton ?? loadPcuiButton
    void loader(options.label)
        .then((candidate) => {
            if (disposed) {
                candidate.destroy()
                return
            }

            try {
                const dom = candidate.dom
                const view = host.ownerDocument.defaultView
                if (!view || !(dom instanceof view.HTMLElement)) throw new TypeError('PCUI returned an invalid button element')

                dom.setAttribute('aria-label', options.label)
                dom.setAttribute('title', options.label)
                dom.setAttribute('data-tooltip', options.label)
                dom.setAttribute('aria-pressed', String(options.isPressed()))
                dom.setAttribute('data-playcanvas-fullscreen-control', '')
                if (dom instanceof view.HTMLButtonElement) {
                    dom.type = 'button'
                } else {
                    dom.setAttribute('role', 'button')
                    dom.tabIndex = 0
                    pcuiKeydown = (event: KeyboardEvent) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        invoke()
                    }
                    dom.addEventListener('keydown', pcuiKeydown)
                }
                dom.addEventListener('click', handleClick)

                const preserveFocus = host.ownerDocument.activeElement === fallbackButton
                host.replaceChildren(dom)
                pcuiButton = candidate
                pcuiDom = dom
                fallbackButton.removeEventListener('click', handleClick)
                if (preserveFocus) dom.focus({ preventScroll: true })
                refresh()
            } catch {
                candidate.destroy()
                if (!host.contains(fallbackButton)) host.replaceChildren(fallbackButton)
            }
        })
        .catch(() => {
            // Keep the native button when PCUI or its styles cannot be loaded.
        })

    let didDispose = false
    const dispose = () => {
        if (didDispose) return
        didDispose = true
        disposed = true
        fallbackButton.removeEventListener('click', handleClick)

        if (pcuiDom) {
            pcuiDom.removeEventListener('click', handleClick)
            if (pcuiKeydown) pcuiDom.removeEventListener('keydown', pcuiKeydown)
        }
        pcuiButton?.destroy()
        host.replaceChildren()
    }

    return { dispose, refresh }
}
