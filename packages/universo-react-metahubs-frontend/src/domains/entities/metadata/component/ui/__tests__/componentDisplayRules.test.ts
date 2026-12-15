import { describe, expect, it } from 'vitest'
import {
    shouldForceFirstComponentDefaults,
    shouldForceSoleComponentDefaults,
    shouldLockDisplayComponentToggle
} from '../componentDisplayRules'

describe('componentDisplayRules', () => {
    it('forces create defaults only when a local objectCollection has no components yet', () => {
        expect(shouldForceFirstComponentDefaults(0)).toBe(true)
        expect(shouldForceFirstComponentDefaults(1)).toBe(false)
        expect(shouldForceFirstComponentDefaults(1, true)).toBe(false)
        expect(shouldForceFirstComponentDefaults(2)).toBe(false)
    })

    it('keeps an existing sole local component pinned to display-component defaults', () => {
        expect(shouldForceSoleComponentDefaults(0)).toBe(true)
        expect(shouldForceSoleComponentDefaults(1)).toBe(true)
        expect(shouldForceSoleComponentDefaults(1, true)).toBe(false)
        expect(shouldForceSoleComponentDefaults(2)).toBe(false)
    })

    it('keeps shared display-component toggles editable while preserving local fail-closed locks', () => {
        expect(
            shouldLockDisplayComponentToggle({
                componentCount: 1,
                sharedEntityMode: false,
                isCurrentDisplayComponent: false
            })
        ).toBe(true)

        expect(
            shouldLockDisplayComponentToggle({
                componentCount: 2,
                sharedEntityMode: false,
                isCurrentDisplayComponent: true
            })
        ).toBe(true)

        expect(
            shouldLockDisplayComponentToggle({
                componentCount: 1,
                sharedEntityMode: true,
                isCurrentDisplayComponent: true
            })
        ).toBe(false)
    })
})
