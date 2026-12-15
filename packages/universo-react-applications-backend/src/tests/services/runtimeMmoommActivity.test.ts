import {
    MMOOMM_ACTIVITY_EVENT_TYPES,
    mmoommActivityCommandNames,
    mmoommActivityEventForCommand
} from '../../services/runtimeMmoommActivity'

describe('runtime MMOOMM activity event catalog', () => {
    it('maps completed gameplay commands into localized user-safe categories', () => {
        expect(mmoommActivityEventForCommand('mmoomm.control.acquire')).toEqual({
            type: 'shipControlAcquired',
            filter: 'shipOperations',
            navigationHint: 'shipOperations'
        })
        expect(mmoommActivityEventForCommand('mmoomm.gate.commit')?.type).toBe('gateTravelStarted')
        expect(mmoommActivityEventForCommand('mmoomm.production.reserve')?.type).toBe('productionResourcesReserved')
        expect(mmoommActivityEventForCommand('mmoomm.mission.refresh')?.type).toBe('missionProgressRefreshed')
    })

    it('includes only allowlisted event commands and omits polling or transport-renewal operations', () => {
        expect(mmoommActivityCommandNames('all')).toContain('mmoomm.control.acquire')
        expect(mmoommActivityCommandNames('all')).toContain('mmoomm.gate.arrive')
        expect(mmoommActivityCommandNames('all')).not.toContain('mmoomm.control.renew')
        expect(mmoommActivityCommandNames('all')).not.toContain('mmoomm.mission.list')
        expect(mmoommActivityCommandNames('navigation')).toContain('mmoomm.gate.cancel')
        expect(new Set(MMOOMM_ACTIVITY_EVENT_TYPES).size).toBe(MMOOMM_ACTIVITY_EVENT_TYPES.length)
        expect(mmoommActivityEventForCommand('mmoomm.untrusted.command')).toBeNull()
    })
})
