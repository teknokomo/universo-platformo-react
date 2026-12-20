import type {
    LoadProductRuntimeAdapterOptions,
    ProductRuntimeAdapter,
    ProductRuntimeAdapterProvenanceAttestation,
    ProductRuntimeAdapterRegistry
} from '@universo-react/applications-backend'
import type { DbExecutor } from '@universo-react/utils'
import { ingestGitPackage } from '@universo-react/metahubs-backend'
import { syncProductRuntimePackageTrust } from '../bootstrap/syncProductRuntimePackageTrust'

jest.mock('@universo-react/metahubs-backend', () => ({
    ingestGitPackage: jest.fn(async (_executor, input) => input)
}))

jest.mock('@universo-react/applications-backend', () => ({
    ProductRuntimeAdapterError: class ProductRuntimeAdapterError extends Error {
        readonly code: string

        constructor(code: string) {
            super(code)
            this.code = code
        }
    }
}))

const ingestGitPackageMock = jest.mocked(ingestGitPackage)
const revision = 'a'.repeat(40)
const integrity = 'b'.repeat(64)
const repositoryUrl = 'https://github.com/teknokomo/universo-mmoomm-playcanvas'

const options: LoadProductRuntimeAdapterOptions = {
    packageName: '@teknokomo/mmoomm-playcanvas',
    expectedProductId: 'universo-mmoomm',
    expectedProductVersion: '0.1.0',
    expectedProtocolVersion: 3,
    expectedSchemaFingerprint: 'mmoomm:schema-v1',
    source: {
        kind: 'git',
        repositoryUrl,
        revision,
        artifactPath: '/opt/universo/mmoomm',
        integrity
    }
}

const provenance: ProductRuntimeAdapterProvenanceAttestation = {
    sourceKind: 'git',
    sourceRevision: revision,
    sourceRepositoryUrl: repositoryUrl,
    packageName: options.packageName,
    packageVersion: options.expectedProductVersion,
    packageIntegritySha256: integrity,
    productId: options.expectedProductId,
    productVersion: options.expectedProductVersion,
    protocolVersion: options.expectedProtocolVersion,
    schemaFingerprint: options.expectedSchemaFingerprint,
    adapterArtifactSha256: 'c'.repeat(64)
}

const adapter = {
    manifest: {
        productId: options.expectedProductId,
        productVersion: options.expectedProductVersion,
        protocolVersion: options.expectedProtocolVersion,
        schemaFingerprint: options.expectedSchemaFingerprint,
        browserAdapter: {
            adapterAbiVersion: 3,
            artifactPath: 'dist/browser-adapter.js'
        },
        artifactHash: provenance.adapterArtifactSha256
    }
} as unknown as ProductRuntimeAdapter

const createRegistry = (value: ProductRuntimeAdapterProvenanceAttestation | undefined): ProductRuntimeAdapterRegistry =>
    ({ resolveVerifiedArtifactProvenance: jest.fn(() => value) } as unknown as ProductRuntimeAdapterRegistry)

describe('syncProductRuntimePackageTrust', () => {
    beforeEach(() => ingestGitPackageMock.mockClear())

    it('persists the verifier-bound immutable Git package identity for startup trust checks', async () => {
        const executor = {} as DbExecutor

        await syncProductRuntimePackageTrust(executor, createRegistry(provenance), adapter, options)

        expect(ingestGitPackageMock).toHaveBeenCalledWith(executor, {
            packageName: options.packageName,
            version: options.expectedProductVersion,
            repositoryUrl,
            revision,
            integrity,
            artifactPath: '/opt/universo/mmoomm',
            productId: options.expectedProductId,
            protocolVersion: options.expectedProtocolVersion,
            schemaFingerprint: options.expectedSchemaFingerprint,
            runtimeTargets: ['server', 'client'],
            userId: null
        })
    })

    it('fails closed when runtime provenance differs from the deployment allowlist', async () => {
        await expect(
            syncProductRuntimePackageTrust(
                {} as DbExecutor,
                createRegistry({ ...provenance, sourceRevision: 'd'.repeat(40) }),
                adapter,
                options
            )
        ).rejects.toMatchObject({ code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH' })

        expect(ingestGitPackageMock).not.toHaveBeenCalled()
    })

    it('does not create a host trust record for a file-only development adapter source', async () => {
        await syncProductRuntimePackageTrust({} as DbExecutor, createRegistry(undefined), adapter, {
            ...options,
            source: { kind: 'file', artifactPath: '/opt/universo/mmoomm', integrity }
        })

        expect(ingestGitPackageMock).not.toHaveBeenCalled()
    })
})
