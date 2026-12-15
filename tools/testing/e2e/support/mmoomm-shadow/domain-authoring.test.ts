import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DomainObjectDefinition } from './types'

const { createComponentsMock, createStandardEntityMock } = vi.hoisted(() => ({
    createComponentsMock: vi.fn(),
    createStandardEntityMock: vi.fn()
}))

vi.mock('../backend/api-session.mjs', () => ({ createRecord: vi.fn() }))

vi.mock('../mmoomm-app-export/metahub-authoring', () => ({
    createObjectComponentsThroughBrowser: createComponentsMock,
    createStandardEntityThroughBrowser: createStandardEntityMock,
    resolveObjectIdByCodename: vi.fn(),
    resolveSeedEnumerationReferences: vi.fn()
}))

import { createDomainObjectsThroughBrowser } from './domain-authoring'

const objects: DomainObjectDefinition[] = [
    {
        codename: 'FlightRoute',
        name: { en: 'Flight Route', ru: 'Маршрут полёта' },
        components: [{ codename: 'Waypoint', dataType: 'REF', ref: { kind: 'object', codename: 'FlightWaypoint' } }]
    },
    {
        codename: 'FlightWaypoint',
        name: { en: 'Flight Waypoint', ru: 'Путевая точка' },
        components: [{ codename: 'Route', dataType: 'REF', ref: { kind: 'object', codename: 'FlightRoute' } }]
    }
]

describe('MMOOMM domain object authoring', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        createStandardEntityMock.mockResolvedValueOnce('flight-route-id').mockResolvedValueOnce('flight-waypoint-id')
    })

    it('creates all objects before authoring cross-object components', async () => {
        const page = {} as never
        const api = {} as never

        const result = await createDomainObjectsThroughBrowser(page, api, 'metahub-id', objects)

        expect(createStandardEntityMock).toHaveBeenNthCalledWith(1, page, 'metahub-id', 'object', {
            name: 'Flight Route',
            codename: 'FlightRoute',
            localizedName: objects[0].name
        })
        expect(createComponentsMock).toHaveBeenNthCalledWith(1, page, api, 'metahub-id', 'flight-route-id', objects[0].components)
        expect(createComponentsMock).toHaveBeenNthCalledWith(2, page, api, 'metahub-id', 'flight-waypoint-id', objects[1].components)
        expect(Math.max(...createStandardEntityMock.mock.invocationCallOrder)).toBeLessThan(
            Math.min(...createComponentsMock.mock.invocationCallOrder)
        )
        expect(result).toEqual({ objectIds: { FlightRoute: 'flight-route-id', FlightWaypoint: 'flight-waypoint-id' } })
    })

    it('rejects duplicate object codenames before creating entities', async () => {
        const duplicateObjects = [objects[0], { ...objects[1], codename: objects[0].codename }]

        await expect(createDomainObjectsThroughBrowser({} as never, {} as never, 'metahub-id', duplicateObjects)).rejects.toThrow(
            /was planned twice/
        )
        expect(createStandardEntityMock).not.toHaveBeenCalled()
    })
})
