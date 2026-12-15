import { generateUuidV7 } from '@universo-react/utils'
import { fetchCsrfToken, requestApi } from './backend/api-session.mjs'

export type MmoommRuntimeCommandApiSession = {
    baseURL: string
    cookies: Map<string, string>
}

export type MmoommRuntimeCommandResult = {
    operationId: string
    status: number
    payload: Record<string, unknown> | null
}

const parseResponseBody = async (response: Response): Promise<Record<string, unknown> | null> => {
    const text = await response.text()
    if (!text) return null
    try {
        const value = JSON.parse(text) as unknown
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { value }
    } catch {
        return { raw: text }
    }
}

export const executeMmoommRuntimeCommand = async (
    api: MmoommRuntimeCommandApiSession,
    input: {
        applicationId: string
        widgetId: string
        commandName: string
        payload?: Record<string, unknown>
        operationId?: string
    }
): Promise<MmoommRuntimeCommandResult> => {
    const operationId = input.operationId ?? generateUuidV7()
    const csrfToken = await fetchCsrfToken(api)
    const response = await requestApi(
        api,
        `/api/v1/applications/${input.applicationId}/runtime/mmoomm/commands?widgetId=${encodeURIComponent(input.widgetId)}`,
        {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'Idempotency-Key': operationId,
                'x-csrf-token': csrfToken
            },
            body: JSON.stringify({
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: input.commandName,
                payload: input.payload ?? {}
            })
        }
    )

    return {
        operationId,
        status: response.status,
        payload: await parseResponseBody(response)
    }
}
