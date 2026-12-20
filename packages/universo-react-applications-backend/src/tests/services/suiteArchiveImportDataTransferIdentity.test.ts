import { isUuidV7 } from '@universo-react/utils'
import { createSuiteArchiveDataTransferTargetRecordId } from '../../services/suiteArchiveImportDataTransferIdentity'

const uuidV7 = (suffix: number): string => `018f12ab-1234-7abc-9abc-${suffix.toString(16).padStart(12, '0')}`

const identityInput = {
    snapshotId: uuidV7(1),
    snapshotCapturedAt: '2026-12-19T00:00:00.000Z',
    sourceApplicationId: uuidV7(2),
    targetApplicationId: uuidV7(3),
    datasetKey: 'mmoomm.pilot-preferences.v1',
    importingUserId: '123e4567-e89b-42d3-a456-426614174000',
    sourceRecordSha256: 'a'.repeat(64),
    mappingSha256: 'b'.repeat(64)
} as const

describe('suite archive import data-transfer target identity', () => {
    it('reuses the same UUID v7 for an identical source record and target mapping', () => {
        const first = createSuiteArchiveDataTransferTargetRecordId(identityInput)
        const retry = createSuiteArchiveDataTransferTargetRecordId(identityInput)

        expect(first).toBe(retry)
        expect(isUuidV7(first)).toBe(true)
    })

    it('changes identity when the target mapping changes while retaining snapshot time ordering', () => {
        const original = createSuiteArchiveDataTransferTargetRecordId(identityInput)
        const remapped = createSuiteArchiveDataTransferTargetRecordId({
            ...identityInput,
            mappingSha256: 'c'.repeat(64)
        })

        expect(remapped).not.toBe(original)
        expect(remapped.slice(0, 14)).toBe(original.slice(0, 14))
        expect(isUuidV7(remapped)).toBe(true)
    })

    it('rejects invalid snapshot identity and hash inputs', () => {
        expect(() => createSuiteArchiveDataTransferTargetRecordId({ ...identityInput, snapshotId: 'not-a-uuid' })).toThrow(
            'Suite data-transfer target identity input is invalid'
        )
        expect(() => createSuiteArchiveDataTransferTargetRecordId({ ...identityInput, mappingSha256: 'not-a-hash' })).toThrow(
            'Suite data-transfer target identity input is invalid'
        )
    })
})
