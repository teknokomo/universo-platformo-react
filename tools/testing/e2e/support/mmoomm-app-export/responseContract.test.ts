import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { responseIsOk, responseStatus, responseStatusText } from './responseContract.ts'

describe('browser and fetch response contracts', () => {
    it('reads fetch Response properties', () => {
        const response = { ok: true, status: 200, statusText: 'OK' }
        assert.equal(responseIsOk(response), true)
        assert.equal(responseStatus(response), 200)
        assert.equal(responseStatusText(response), 'OK')
    })

    it('reads Playwright Response methods', () => {
        const response = { ok: () => false, status: () => 400, statusText: () => 'Bad Request' }
        assert.equal(responseIsOk(response), false)
        assert.equal(responseStatus(response), 400)
        assert.equal(responseStatusText(response), 'Bad Request')
    })
})
