import { describe, expect, it } from '@jest/globals'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { getApiBaseURL } from '@universo-react/utils'
import {
    api,
    AttachmentsApi,
    attachmentsQueryKeys,
    ConfigApi,
    configQueryKeys,
    createUniversoApiClient,
    FeedbackApi,
    feedbackQueryKeys
} from '../index'

describe('@universo-react/api-client', () => {
    it('exposes the documented API groups, query keys, and default client', () => {
        expect(api.$client.defaults.baseURL).toBe(`${getApiBaseURL()}/api/v1`)
        expect(api.$client.defaults.headers.common['x-request-from']).toBe('internal')
        expect(api.attachments).toBeInstanceOf(AttachmentsApi)
        expect(api.config).toBeInstanceOf(ConfigApi)
        expect(api.feedback).toBeInstanceOf(FeedbackApi)
        expect(attachmentsQueryKeys.all).toEqual(['attachments'])
        expect(configQueryKeys.all).toEqual(['config'])
        expect(feedbackQueryKeys.all).toEqual(['feedback'])
    })

    it('creates an authenticated client with the requested base URL and internal request marker', () => {
        const client = createUniversoApiClient({ baseURL: '/custom-api', redirectOn401: false })

        expect(client.$client.defaults.baseURL).toBe('/custom-api')
        expect(client.$client.defaults.withCredentials).toBe(true)
        expect(client.$client.defaults.headers.common['x-request-from']).toBe('internal')
        expect(client.validation.checkValidation).toEqual(expect.any(Function))
    })

    it('requests canvas validation and returns only the validation issues', async () => {
        const client = createUniversoApiClient({ baseURL: '/api/v1' })
        const issues = [{ id: 'node-1', label: 'Node', name: 'Component', issues: ['Invalid value'] }]
        const requests: string[] = []
        const adapter: AxiosAdapter = async (config) => {
            requests.push(`${config.method?.toUpperCase()} ${config.baseURL}${config.url}`)
            return {
                data: { canvasId: 'canvas-1', isValid: false, issues },
                status: 200,
                statusText: 'OK',
                headers: {},
                config
            } as AxiosResponse
        }
        client.$client.defaults.adapter = adapter

        await expect(client.validation.checkValidation('unik-1', 'canvas-1')).resolves.toEqual({ data: issues })
        expect(requests).toEqual(['GET /api/v1/unik/unik-1/validation/canvas-1'])
    })
})
