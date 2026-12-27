import { afterEach, describe, expect, it, vi } from 'vitest'
import apiClient from '../apiClient'
import {
    applySuiteArchive,
    inspectSuiteArchive,
    isSuiteArchivePreviewReadyToApply,
    previewSuiteArchive,
    type SuiteArchiveDataTransferSummary,
    type SuiteArchivePreview
} from '../suiteArchiveImport'

const sourceApplicationId = '00000000-0000-7000-8000-000000000001'
const targetApplicationId = '00000000-0000-7000-8000-000000000002'
const dataTransferSummary: SuiteArchiveDataTransferSummary = {
    applications: 1,
    datasets: 2,
    files: 2,
    records: 3,
    recordCategories: [
        { category: 'seed', datasets: 1, records: 2 },
        { category: 'selected-runtime', datasets: 1, records: 1 }
    ],
    targetScopes: ['import-workspace', 'mapped-application'],
    ownerRoles: [{ role: 'importing-principal', datasets: 1 }]
}

const createPreview = (status: SuiteArchivePreview['status']): SuiteArchivePreview => ({
    status,
    previewFingerprint: 'a'.repeat(64),
    applications: 1,
    runtimeApplications: 1,
    configurationApplications: 0,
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

describe('suite archive apply response', () => {
    afterEach(() => vi.restoreAllMocks())

    it('treats a previously completed import as an idempotent success', async () => {
        const post = vi.spyOn(apiClient, 'post').mockResolvedValue({
            data: {
                status: 'already-imported',
                applications: [{ sourceApplicationId, targetApplicationId }]
            }
        } as never)

        const result = await applySuiteArchive(new File([], 'suite.zip'), sourceApplicationId, 'a'.repeat(64), false, 1)

        expect(result).toEqual({ status: 'already-imported', applicationsImported: 1 })
        expect(post).toHaveBeenCalledWith(
            expect.stringContaining('/applications/suite-archive/import/'),
            expect.any(File),
            expect.objectContaining({ params: expect.objectContaining({ confirmImport: 'true' }) })
        )
    })

    it('rejects an apply response whose imported application count differs from the preview', async () => {
        vi.spyOn(apiClient, 'post').mockResolvedValue({
            data: {
                status: 'imported',
                applications: [
                    { sourceApplicationId, targetApplicationId },
                    { sourceApplicationId: '00000000-0000-7000-8000-000000000003', targetApplicationId }
                ]
            }
        } as never)

        await expect(applySuiteArchive(new File([], 'suite.zip'), sourceApplicationId, 'a'.repeat(64), false, 1)).rejects.toMatchObject({
            kind: 'invalidResponse'
        })
    })
})

describe('suite archive data-transfer preview', () => {
    afterEach(() => vi.restoreAllMocks())

    it('retains the safe data inventory and blocker from inspect responses', async () => {
        vi.spyOn(apiClient, 'post').mockResolvedValue({
            data: {
                status: 'blocked',
                inventory: {
                    applications: [
                        {
                            sourceApplicationId,
                            applicationKey: 'mmoomm',
                            applicationSurface: 'runtime',
                            sourceKind: 'application'
                        }
                    ],
                    metahubs: 1,
                    files: [],
                    dataTransfer: dataTransferSummary
                },
                blockers: [{ code: 'DATA_TRANSFER_APPLY_UNAVAILABLE' }]
            }
        } as never)

        const inspection = await inspectSuiteArchive(new File([], 'suite.zip'))

        expect(inspection.runtimeApplicationCount).toBe(1)
        expect(inspection.configurationApplicationCount).toBe(0)
        expect(inspection.dataTransferSummary).toEqual(dataTransferSummary)
        expect(inspection.blockerCodes).toEqual(['DATA_TRANSFER_APPLY_UNAVAILABLE'])
    })

    it('retains data category, target-scope, and owner-role counts in preview responses', async () => {
        vi.spyOn(apiClient, 'post').mockResolvedValue({
            data: {
                status: 'blocked',
                previewFingerprint: 'b'.repeat(64),
                summary: {
                    applications: 1,
                    runtimeApplications: 1,
                    configurationApplications: 0,
                    metahubs: 1,
                    files: 4,
                    ringoProviderLinks: 0,
                    destructiveChanges: 0,
                    requiresDestructiveConfirmation: false,
                    dataTransfer: dataTransferSummary
                },
                blockers: [{ code: 'DATA_TRANSFER_APPLY_UNAVAILABLE' }]
            }
        } as never)

        const preview = await previewSuiteArchive(new File([], 'suite.zip'), sourceApplicationId)

        expect(preview.runtimeApplications).toBe(1)
        expect(preview.configurationApplications).toBe(0)
        expect(preview.dataTransferSummary).toEqual(dataTransferSummary)
        expect(preview.blockerCodes).toEqual(['DATA_TRANSFER_APPLY_UNAVAILABLE'])
    })
})
