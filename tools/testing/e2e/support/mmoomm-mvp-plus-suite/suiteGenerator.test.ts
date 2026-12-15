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

    it('keeps long run ids with a common prefix distinct', () => {
        const sharedPrefix = `mmoomm-${'x'.repeat(120)}`
        const codenames = [slugForRun(`${sharedPrefix}-a`, 'economy'), slugForRun(`${sharedPrefix}-b`, 'economy')]

        expect(codenames[0]).not.toBe(codenames[1])
        expect(codenames.every((codename) => codename.length <= 92)).toBe(true)
        expect(codenames.every((codename) => codename.endsWith('-economy'))).toBe(true)
    })
})
