const readMember = (response: unknown, member: 'ok' | 'status' | 'statusText'): unknown => {
    if (!response || typeof response !== 'object') return undefined
    const value = (response as Record<string, unknown>)[member]
    return typeof value === 'function' ? value.call(response) : value
}

export const responseIsOk = (response: unknown): boolean => readMember(response, 'ok') === true

export const responseStatus = (response: unknown): number | undefined => {
    const value = readMember(response, 'status')
    return typeof value === 'number' ? value : undefined
}

export const responseStatusText = (response: unknown): string | undefined => {
    const value = readMember(response, 'statusText')
    return typeof value === 'string' ? value : undefined
}
