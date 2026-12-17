import { describe, expect, it } from 'vitest'
import enMetahubs from '../locales/en/metahubs.json'
import ruMetahubs from '../locales/ru/metahubs.json'

describe('metahub source dependency translations', () => {
    it('provides the page, menu, and server-error labels in English and Russian', () => {
        expect(enMetahubs.menu.sources).toBe('Sources')
        expect(ruMetahubs.menu.sources).toBe('Источники')
        expect(enMetahubs.metahubs.sources.title).toBeTruthy()
        expect(ruMetahubs.metahubs.sources.title).toBeTruthy()
        expect(enMetahubs.metahubs.sources.errors.pinnedUpdate).toBeTruthy()
        expect(ruMetahubs.metahubs.sources.errors.pinnedUpdate).toBeTruthy()
        expect(enMetahubs.metahubs.sources.errors.versionUnavailable).toBeTruthy()
        expect(ruMetahubs.metahubs.sources.errors.versionUnavailable).toBeTruthy()
        expect(enMetahubs.metahubs.sources.impact.destructiveRuntimeData).toBeTruthy()
        expect(ruMetahubs.metahubs.sources.impact.destructiveRuntimeData).toBeTruthy()
    })
})
