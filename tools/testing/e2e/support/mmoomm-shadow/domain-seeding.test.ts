import { beforeEach, describe, expect, it, vi } from 'vitest'

const { createRecordMock, listObjectCollectionsMock } = vi.hoisted(() => ({
    createRecordMock: vi.fn(),
    listObjectCollectionsMock: vi.fn()
}))

vi.mock('../backend/api-session.mjs', () => ({
    createRecord: createRecordMock,
    listObjectCollections: listObjectCollectionsMock
}))

import { seedDomainRowsThroughApi } from './domain-authoring'

const OBJECT_ID = '019b0000-0000-7000-8000-000000000010'
const FIRST_ROW_ID = '019b0000-0000-7000-8000-000000000011'
const SECOND_ROW_ID = '019b0000-0000-7000-8000-000000000012'

describe('MMOOMM domain row authoring', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        listObjectCollectionsMock.mockResolvedValue({ items: [{ id: OBJECT_ID, codename: 'FlightRoute' }] })
    })

    it('resolves typed object references to UUIDs returned for earlier rows', async () => {
        const api = {} as never
        const rows = [
            { objectCodename: 'FlightRoute', key: 'home', data: { Code: 'home' } },
            {
                objectCodename: 'FlightRoute',
                key: 'relay',
                data: { Code: 'relay', Destination: { $objectRef: { objectCodename: 'FlightRoute', key: 'home' } } }
            }
        ]
        createRecordMock.mockResolvedValueOnce({ id: FIRST_ROW_ID }).mockResolvedValueOnce({ data: { id: SECOND_ROW_ID } })

        await seedDomainRowsThroughApi(api, 'metahub-id', rows)

        expect(createRecordMock).toHaveBeenNthCalledWith(1, api, 'metahub-id', OBJECT_ID, { data: rows[0].data })
        expect(createRecordMock).toHaveBeenNthCalledWith(2, api, 'metahub-id', OBJECT_ID, {
            data: { Code: 'relay', Destination: FIRST_ROW_ID }
        })
    })

    it('fails closed when a reference has no earlier seeded row', async () => {
        const api = {} as never
        createRecordMock.mockResolvedValue({ id: FIRST_ROW_ID })

        await expect(
            seedDomainRowsThroughApi(api, 'metahub-id', [
                {
                    objectCodename: 'FlightRoute',
                    key: 'relay',
                    data: { Destination: { $objectRef: { objectCodename: 'FlightRoute', key: 'future' } } }
                }
            ])
        ).rejects.toThrow(/must target an earlier seeded row/)
        expect(createRecordMock).not.toHaveBeenCalled()
    })

    it('requires the created row response to include a UUID', async () => {
        createRecordMock.mockResolvedValue({ id: '018f47c1-5d9b-4a31-8b48-123456789abc' })

        await expect(
            seedDomainRowsThroughApi({} as never, 'metahub-id', [{ objectCodename: 'FlightRoute', key: 'home', data: { Code: 'home' } }])
        ).rejects.toThrow(/did not return a UUID/)
    })
})
