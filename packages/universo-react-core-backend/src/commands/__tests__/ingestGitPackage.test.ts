const mockComputeIntegrity = jest.fn()
const mockLoadProductRuntimeAdapter = jest.fn()
const mockIngestGitPackage = jest.fn()
const mockValidateGitPackageRepositoryUrl = jest.fn()
const mockInitKnex = jest.fn()
const mockDestroyKnex = jest.fn().mockResolvedValue(undefined)
const mockGetPoolExecutor = jest.fn(() => ({ tag: 'pool' }))
const mockLoggerError = jest.fn()

jest.mock('@universo-react/applications-backend', () => ({
    computeProductRuntimeArtifactIntegrity: mockComputeIntegrity,
    loadProductRuntimeAdapter: mockLoadProductRuntimeAdapter,
    ProductRuntimeAdapterRegistry: class {}
}))

jest.mock('@universo-react/database', () => ({
    initKnex: mockInitKnex,
    destroyKnex: mockDestroyKnex,
    getPoolExecutor: mockGetPoolExecutor
}))

jest.mock('@universo-react/metahubs-backend', () => ({
    ingestGitPackage: mockIngestGitPackage,
    validateGitPackageRepositoryUrl: mockValidateGitPackageRepositoryUrl
}))

jest.mock('../../utils/logger', () => ({
    __esModule: true,
    default: { error: mockLoggerError }
}))

import IngestGitPackage from '../ingest-git-package'

const flags = {
    repositoryUrl: 'https://github.com/teknokomo/universo-mmoomm-playcanvas',
    revision: 'a'.repeat(40),
    artifactPath: '/opt/universo/products/mmoomm-playcanvas',
    packageName: '@teknokomo/mmoomm-playcanvas',
    version: '0.1.0',
    productId: 'universo-mmoomm',
    protocolVersion: '1',
    schemaFingerprint: 'mmoomm:schema-v1',
    runtimeTargets: 'server',
    userId: '019e8afa-0000-7000-8000-000000000009',
    approvedSha256: 'b'.repeat(64)
}

describe('ingest-git-package command', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockValidateGitPackageRepositoryUrl.mockImplementation(() => undefined)
        mockComputeIntegrity.mockResolvedValue('b'.repeat(64))
        mockLoadProductRuntimeAdapter.mockResolvedValue({ manifest: { productId: flags.productId } })
        mockIngestGitPackage.mockResolvedValue({ packageName: flags.packageName, version: flags.version })
    })

    it('verifies the durable Git artifact before catalog registration', async () => {
        const events: string[] = []
        mockValidateGitPackageRepositoryUrl.mockImplementation(() => events.push('repository-validation'))
        mockComputeIntegrity.mockImplementation(async () => {
            events.push('digest')
            return 'b'.repeat(64)
        })
        mockLoadProductRuntimeAdapter.mockImplementation(async () => {
            events.push('artifact-import')
            return { manifest: { productId: flags.productId } }
        })
        mockInitKnex.mockImplementation(() => events.push('database-init'))
        mockIngestGitPackage.mockImplementation(async () => {
            events.push('database-write')
            return { packageName: flags.packageName, version: flags.version }
        })
        const command = new IngestGitPackage([], {} as never)
        jest.spyOn(command, 'parse').mockResolvedValue({ flags })
        const log = jest.spyOn(command, 'log').mockImplementation(() => undefined)
        await command.run()
        expect(mockComputeIntegrity).toHaveBeenCalledWith(flags.artifactPath)
        expect(mockLoadProductRuntimeAdapter).toHaveBeenCalledWith(expect.anything(), {
            packageName: flags.packageName,
            expectedProductId: flags.productId,
            expectedProductVersion: flags.version,
            expectedProtocolVersion: 1,
            expectedSchemaFingerprint: flags.schemaFingerprint,
            source: {
                kind: 'git',
                repositoryUrl: flags.repositoryUrl,
                revision: flags.revision,
                artifactPath: flags.artifactPath,
                integrity: 'b'.repeat(64)
            }
        })
        expect(mockIngestGitPackage).toHaveBeenCalledWith(
            { tag: 'pool' },
            {
                packageName: flags.packageName,
                version: flags.version,
                repositoryUrl: flags.repositoryUrl,
                revision: flags.revision,
                integrity: 'b'.repeat(64),
                artifactPath: flags.artifactPath,
                productId: flags.productId,
                protocolVersion: 1,
                schemaFingerprint: flags.schemaFingerprint,
                runtimeTargets: ['server'],
                userId: flags.userId
            }
        )
        expect(log).toHaveBeenCalledWith(expect.stringContaining('evidenceDigest'))
        expect(events).toEqual(['repository-validation', 'digest', 'artifact-import', 'database-init', 'database-write'])
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
    })

    it('rejects an unapproved artifact digest before module import or database access', async () => {
        const command = new IngestGitPackage([], {} as never)
        jest.spyOn(command, 'parse').mockResolvedValue({ flags: { ...flags, approvedSha256: 'c'.repeat(64) } })

        await expect(command.run()).rejects.toThrow('does not match the independently approved digest')
        expect(mockComputeIntegrity).toHaveBeenCalledWith(flags.artifactPath)
        expect(mockLoadProductRuntimeAdapter).not.toHaveBeenCalled()
        expect(mockInitKnex).not.toHaveBeenCalled()
        expect(mockIngestGitPackage).not.toHaveBeenCalled()
        expect(mockDestroyKnex).not.toHaveBeenCalled()
    })

    it('rejects a malformed independent digest before reading or importing the artifact', async () => {
        const command = new IngestGitPackage([], {} as never)
        jest.spyOn(command, 'parse').mockResolvedValue({ flags: { ...flags, approvedSha256: `sha256:${'b'.repeat(63)}` } })

        await expect(command.run()).rejects.toThrow('approvedSha256 must be a 64-character SHA-256 hex digest')
        expect(mockComputeIntegrity).not.toHaveBeenCalled()
        expect(mockLoadProductRuntimeAdapter).not.toHaveBeenCalled()
        expect(mockInitKnex).not.toHaveBeenCalled()
        expect(mockIngestGitPackage).not.toHaveBeenCalled()
    })

    it('rejects a disallowed Git source before computing its digest or importing it', async () => {
        mockValidateGitPackageRepositoryUrl.mockImplementationOnce(() => {
            throw new Error('Only credential-free approved HTTPS GitHub package sources are allowed')
        })
        const command = new IngestGitPackage([], {} as never)
        jest.spyOn(command, 'parse').mockResolvedValue({ flags: { ...flags, repositoryUrl: 'https://example.invalid/product.git' } })

        await expect(command.run()).rejects.toThrow('approved HTTPS GitHub package sources')
        expect(mockValidateGitPackageRepositoryUrl).toHaveBeenCalledWith('https://example.invalid/product.git')
        expect(mockComputeIntegrity).not.toHaveBeenCalled()
        expect(mockLoadProductRuntimeAdapter).not.toHaveBeenCalled()
        expect(mockInitKnex).not.toHaveBeenCalled()
        expect(mockIngestGitPackage).not.toHaveBeenCalled()
    })

    it('prints the artifact digest without importing the artifact or initializing the database when approval is omitted', async () => {
        const command = new IngestGitPackage([], {} as never)
        jest.spyOn(command, 'parse').mockResolvedValue({ flags: { ...flags, approvedSha256: undefined } })
        const log = jest.spyOn(command, 'log').mockImplementation(() => undefined)

        await command.run()

        expect(log).toHaveBeenCalledWith(expect.stringContaining('"mode": "digest-report"'))
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"artifactModuleImported": false'))
        expect(mockLoadProductRuntimeAdapter).not.toHaveBeenCalled()
        expect(mockInitKnex).not.toHaveBeenCalled()
        expect(mockIngestGitPackage).not.toHaveBeenCalled()
    })

    it('fails before database initialization when adapter compatibility validation fails', async () => {
        mockLoadProductRuntimeAdapter.mockRejectedValue(new Error('PRODUCT_ADAPTER_SCHEMA_MISMATCH'))
        const command = new IngestGitPackage([], {} as never)
        jest.spyOn(command, 'parse').mockResolvedValue({ flags })
        await expect(command.run()).rejects.toThrow('PRODUCT_ADAPTER_SCHEMA_MISMATCH')
        expect(mockInitKnex).not.toHaveBeenCalled()
        expect(mockIngestGitPackage).not.toHaveBeenCalled()
    })

    it('rejects moving refs and non-durable artifact paths before verification', async () => {
        const command = new IngestGitPackage([], {} as never)
        jest.spyOn(command, 'parse').mockResolvedValue({ flags: { ...flags, revision: 'main' } })
        await expect(command.run()).rejects.toThrow('full commit SHA')
        jest.spyOn(command, 'parse').mockResolvedValue({ flags: { ...flags, artifactPath: 'relative/path' } })
        await expect(command.run()).rejects.toThrow('must be absolute')
        expect(mockComputeIntegrity).not.toHaveBeenCalled()
    })
})
