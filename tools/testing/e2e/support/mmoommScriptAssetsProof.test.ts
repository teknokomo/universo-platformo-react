import { describe, expect, it } from 'vitest'
import { assertMmoommRuntimeTraceCadence, type MmoommRuntimeParityTrace } from './mmoommScriptAssetsProof'

const traceWithIntervals = (intervals: number[]): MmoommRuntimeParityTrace => {
    let elapsedMs = 0
    const samples = [elapsedMs]
    for (const interval of intervals) {
        elapsedMs += interval
        samples.push(elapsedMs)
    }
    return {
        version: 1,
        source: 'published-script-assets',
        capturedAt: '2026-12-02T00:00:00.000Z',
        samples: samples.map((sampleElapsedMs) => ({
            elapsedMs: sampleElapsedMs,
            scriptsLoaded: 'true',
            ship: null,
            shipScreen: null,
            camera: null,
            guardClearance: null
        }))
    }
}

describe('MMOOMM runtime trace cadence', () => {
    it('accepts an isolated early timer callback when the adjacent window compensates', () => {
        const trace = traceWithIntervals([100, 100, 100, 151, 49, 100, 100])

        expect(() => assertMmoommRuntimeTraceCadence(trace, 100, 'candidate')).not.toThrow()
    })

    it('rejects an uncompensated short interval', () => {
        const trace = traceWithIntervals([100, 100, 49, 100, 100])

        expect(() => assertMmoommRuntimeTraceCadence(trace, 100, 'candidate')).toThrow()
    })

    it('rejects adjacent short intervals even when they could hide inside a larger window', () => {
        const trace = traceWithIntervals([100, 151, 49, 49, 151, 100])

        expect(() => assertMmoommRuntimeTraceCadence(trace, 100, 'candidate')).toThrow()
    })

    it('rejects skipped cadence windows', () => {
        const trace = traceWithIntervals([100, 201, 100])

        expect(() => assertMmoommRuntimeTraceCadence(trace, 100, 'candidate')).toThrow()
    })
})
