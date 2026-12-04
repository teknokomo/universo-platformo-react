import type { TFunction } from 'i18next'
import type { PlayCanvasWidgetText } from '@universo-react/playcanvas-host'

export const resolvePlayCanvasWidgetText = (message: PlayCanvasWidgetText, t: TFunction<'apps'>): string => {
    if (!message.key) return message.defaultValue
    const values: Record<string, string | number> = {}
    for (const [key, value] of Object.entries(message.values ?? {})) {
        values[key] = typeof value === 'object' ? resolvePlayCanvasWidgetText(value, t) : value
    }
    return t(message.key, { defaultValue: message.defaultValue, ...values })
}
