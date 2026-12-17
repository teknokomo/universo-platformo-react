import {
    createSuiteArchiveManifestDraft,
    SuiteArchiveManifestError,
    type SuiteArchiveManifestDraftInput
} from '../../services/suiteArchiveManifest'

const APPLICATION_ID = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const FILE_SOURCE_ID = '019ccefc-2f7b-7b36-82f4-85cdb1312279'
const OWNER_ID = '019ccefc-2f7b-7b36-82f4-85cdb1312281'
const REFERENCE_ID = '019ccefc-2f7b-7b36-82f4-85cdb1312282'
const EMPTY_COMPOSITION_LOCK: SuiteArchiveManifestDraftInput['applications'][number]['sourceCompositionLock'] = {
    schemaVersion: 1,
    orderPolicy: 'connector-publication-topological-order-v1',
    sources: [],
    defaultLayoutSourceLinkId: null
}

const categoryStates = [
    { category: 'metahub-publications', state: 'not-selected', itemCount: 0 },
    { category: 'applications', state: 'not-selected', itemCount: 0 },
    { category: 'application-records', state: 'not-selected', itemCount: 0 },
    { category: 'workspace-records', state: 'not-selected', itemCount: 0 },
    { category: 'assets', state: 'not-selected', itemCount: 0 },
    { category: 'authored-content', state: 'not-selected', itemCount: 0 },
    { category: 'identity-and-permissions', state: 'not-selected', itemCount: 0 },
    { category: 'credentials-and-secrets', state: 'not-exported', itemCount: 0 }
] as const

const inputForFiles = (files: Parameters<typeof createSuiteArchiveManifestDraft>[0]['files']) => ({
    archiveVersion: 1 as const,
    platformContractAbiVersion: 3,
    productArtifacts: [],
    packages: [],
    sourceLocks: [],
    applications: [
        {
            sourceApplicationId: APPLICATION_ID,
            applicationKey: 'demo-app',
            sourceKind: 'application',
            sourceCompositionLock: EMPTY_COMPOSITION_LOCK
        }
    ],
    metahubs: [],
    metahubRootSourceIds: [],
    dataCategories: [...categoryStates],
    files,
    generatedAt: '2026-12-06T10:00:00.000Z'
})

describe('createSuiteArchiveManifestDraft', () => {
    it('builds stable file declarations with content hashes and explicit data categories', () => {
        const text = new TextEncoder().encode('{"kind":"application-release"}')
        const bytes = new Uint8Array([0, 1, 2, 3])
        const draft = createSuiteArchiveManifestDraft(
            inputForFiles([
                {
                    path: 'applications/zulu/release.json',
                    kind: 'application-release',
                    mediaType: 'application/json',
                    sourceId: FILE_SOURCE_ID,
                    revision: 'release-v1',
                    ownerId: OWNER_ID,
                    references: [REFERENCE_ID],
                    bytes: text
                },
                {
                    path: 'assets/scene.bin',
                    kind: 'asset',
                    mediaType: 'application/octet-stream',
                    sourceId: FILE_SOURCE_ID,
                    revision: 'asset-rev-1',
                    ownerId: OWNER_ID,
                    references: [],
                    bytes
                }
            ])
        )

        expect(draft.manifest.files.map((file) => file.path)).toEqual(['applications/zulu/release.json', 'assets/scene.bin'])
        expect(draft.files.map((file) => file.path)).toEqual(['applications/zulu/release.json', 'assets/scene.bin'])
        expect(draft.manifest.files[0]).toEqual(
            expect.objectContaining({
                size: text.byteLength,
                compressedSize: text.byteLength,
                sha256: expect.stringMatching(/^[a-f0-9]{64}$/u)
            })
        )
        expect(draft.manifest.dataCategories.find((entry) => entry.category === 'credentials-and-secrets')).toEqual({
            category: 'credentials-and-secrets',
            state: 'not-exported',
            itemCount: 0
        })
        expect(draft.manifest.totalUncompressedBytes).toBe(text.byteLength + bytes.byteLength)
    })

    it('rejects normalized path collisions and a caller-supplied root manifest', () => {
        const bytes = new Uint8Array([1])
        const baseFile = {
            kind: 'asset' as const,
            mediaType: 'application/octet-stream',
            sourceId: FILE_SOURCE_ID,
            revision: 'asset-rev-1',
            ownerId: OWNER_ID,
            references: [],
            bytes
        }

        expect(() =>
            createSuiteArchiveManifestDraft(
                inputForFiles([
                    { ...baseFile, path: 'assets/café.bin' },
                    { ...baseFile, path: 'assets/cafe\u0301.bin' }
                ])
            )
        ).toThrow(SuiteArchiveManifestError)
        expect(() => createSuiteArchiveManifestDraft(inputForFiles([{ ...baseFile, path: 'manifest.json' }]))).toThrow(
            SuiteArchiveManifestError
        )
    })

    it('rejects archives that do not explicitly exclude credentials', () => {
        const input = {
            ...inputForFiles([]),
            dataCategories: [
                ...categoryStates.slice(0, 7),
                { category: 'credentials-and-secrets', state: 'present-empty' as const, itemCount: 0 }
            ]
        }

        expect(() => createSuiteArchiveManifestDraft(input)).toThrow(SuiteArchiveManifestError)
    })
})
