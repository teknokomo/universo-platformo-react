import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fixedValueApiDataType } from './fixedValueContract.ts'

describe('fixed value API data types', () => {
    it('maps product display types to the fixed-values API enum', () => {
        assert.equal(fixedValueApiDataType('Number'), 'NUMBER')
        assert.equal(fixedValueApiDataType('String'), 'STRING')
    })
})
