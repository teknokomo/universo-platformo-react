import { describe, expect, it } from 'vitest'
import { createGlobalQueryClient } from '../queryClient'

describe('global query retry policy', () => {
    const getRetryPolicy = () => {
        const retry = createGlobalQueryClient().getDefaultOptions().queries?.retry
        if (typeof retry !== 'function') throw new Error('Expected a query retry function.')
        return retry as (failureCount: number, error: { status?: number; response?: { status?: number } }) => boolean
    }

    it('does not retry non-retryable HTTP errors stored directly on AppsApiError', () => {
        const retry = getRetryPolicy()

        expect(retry(0, { status: 409 })).toBe(false)
        expect(retry(0, { status: 401 })).toBe(false)
    })

    it('keeps the existing single retry for network errors', () => {
        const retry = getRetryPolicy()

        expect(retry(0, {})).toBe(true)
        expect(retry(1, {})).toBe(false)
    })
})
