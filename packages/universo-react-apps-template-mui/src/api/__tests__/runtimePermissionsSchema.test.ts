import { describe, expect, it } from 'vitest'
import { runtimePermissionsSchema } from '../api'

describe('runtime permissions schema defaults', () => {
    it('materializes every permission as false when the response omits permissions', () => {
        expect(runtimePermissionsSchema.parse(undefined)).toEqual({
            manageMembers: false,
            manageApplication: false,
            createContent: false,
            editContent: false,
            deleteContent: false,
            readReports: false
        })
    })

    it('preserves supplied permissions while defaulting omitted ones', () => {
        expect(runtimePermissionsSchema.parse({ editContent: true })).toEqual({
            manageMembers: false,
            manageApplication: false,
            createContent: false,
            editContent: true,
            deleteContent: false,
            readReports: false
        })
    })
})
