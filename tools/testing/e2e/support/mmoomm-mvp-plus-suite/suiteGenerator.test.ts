import { describe, expect, it } from 'vitest'
import { slugForRun } from './suiteGenerator'

describe('MMOOMM suite source identity', () => {
    it('preserves source keys when a maximum-length run id is normalized', () => {
        const runId = `r${'x'.repeat(127)}`
        const keys = ['economy', 'ringo']
        const codenames = keys.map((key) => slugForRun(runId, key))

        expect(codenames.every((codename) => codename.length <= 92)).toBe(true)
        expect(codenames.map((codename, index) => codename.endsWith(`-${keys[index]}`))).toEqual([true, true])
        expect(new Set(codenames).size).toBe(codenames.length)
    })
})
