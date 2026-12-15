import { describe, expect, it } from 'vitest'
import { isSuiteArchivePreviewReadyToApply, type SuiteArchivePreview } from '../suiteArchiveImport'

const createPreview = (status: SuiteArchivePreview['status']): SuiteArchivePreview => ({
    status,
    previewFingerprint: 'a'.repeat(64),
    applications: 1,
    metahubs: 1,
    files: 1,
    ringoProviderLinks: 0,
    destructiveChanges: 0,
    requiresDestructiveConfirmation: false,
    blockerCodes: []
})

describe('suite archive preview apply eligibility', () => {
    it('allows applying only a ready preview without blockers', () => {
        expect(isSuiteArchivePreviewReadyToApply(createPreview('ready'), [])).toBe(true)
        expect(isSuiteArchivePreviewReadyToApply(createPreview('ready'), ['METAHUB_SNAPSHOT_INVALID'])).toBe(false)
        expect(isSuiteArchivePreviewReadyToApply(createPreview('blocked'), [])).toBe(false)
        expect(isSuiteArchivePreviewReadyToApply(createPreview('already-installed'), [])).toBe(false)
        expect(isSuiteArchivePreviewReadyToApply(null, [])).toBe(false)
    })
})
