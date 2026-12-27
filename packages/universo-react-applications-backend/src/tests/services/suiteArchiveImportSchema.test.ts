import { suiteArchiveImportQuerySchema } from '../../services/suiteArchiveImportSchema'

const sourceApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'

describe('suite archive import request schema', () => {
    it('accepts archive inspection without a source application so the UI can discover the inventory', () => {
        expect(suiteArchiveImportQuerySchema.safeParse({ mode: 'inspect' }).success).toBe(true)
    })

    it.each(['inspect', 'preview', 'dry-run'] as const)('accepts read-only %s requests without apply tokens', (mode) => {
        expect(suiteArchiveImportQuerySchema.safeParse({ mode, sourceApplicationId }).success).toBe(true)
    })

    it('rejects apply requests without a server-issued preview fingerprint and explicit confirmation', () => {
        expect(suiteArchiveImportQuerySchema.safeParse({ mode: 'apply', sourceApplicationId }).success).toBe(false)
        expect(
            suiteArchiveImportQuerySchema.safeParse({
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: 'a'.repeat(64)
            }).success
        ).toBe(false)
    })

    it('requires the explicit apply confirmation parameter', () => {
        expect(
            suiteArchiveImportQuerySchema.safeParse({
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: 'a'.repeat(64),
                confirmImport: 'true'
            }).success
        ).toBe(true)
        expect(
            suiteArchiveImportQuerySchema.safeParse({
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: 'a'.repeat(64),
                confirmImport: 'false'
            }).success
        ).toBe(false)
    })

    it('rejects unknown query parameters rather than silently ignoring import policy', () => {
        expect(suiteArchiveImportQuerySchema.safeParse({ mode: 'inspect', sourceApplicationId, includeUsers: 'true' }).success).toBe(false)
    })
})
