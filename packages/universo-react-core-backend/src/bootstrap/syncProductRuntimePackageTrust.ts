import {
    ProductRuntimeAdapterError,
    type LoadProductRuntimeAdapterOptions,
    type ProductRuntimeAdapter,
    type ProductRuntimeAdapterRegistry
} from '@universo-react/applications-backend'
import { ingestGitPackage } from '@universo-react/metahubs-backend'
import type { DbExecutor } from '@universo-react/utils'

export const syncProductRuntimePackageTrust = async (
    executor: DbExecutor,
    registry: ProductRuntimeAdapterRegistry,
    adapter: ProductRuntimeAdapter,
    options: LoadProductRuntimeAdapterOptions
): Promise<void> => {
    if (options.source.kind !== 'git') return

    const provenance = registry.resolveVerifiedArtifactProvenance(adapter)
    if (
        !provenance ||
        provenance.sourceKind !== 'git' ||
        provenance.sourceRepositoryUrl !== options.source.repositoryUrl ||
        provenance.sourceRevision !== options.source.revision ||
        provenance.packageIntegritySha256 !== options.source.integrity ||
        provenance.packageName !== options.packageName ||
        provenance.packageVersion !== options.expectedProductVersion ||
        provenance.productId !== options.expectedProductId ||
        provenance.productVersion !== options.expectedProductVersion ||
        provenance.protocolVersion !== options.expectedProtocolVersion ||
        provenance.schemaFingerprint !== options.expectedSchemaFingerprint
    ) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
    }

    const runtimeTargets: Array<'server' | 'client'> = ['server']
    if (adapter.manifest.browserAdapter || adapter.manifest.browserUi) runtimeTargets.push('client')

    await ingestGitPackage(executor, {
        packageName: provenance.packageName,
        version: provenance.packageVersion,
        repositoryUrl: provenance.sourceRepositoryUrl,
        revision: provenance.sourceRevision,
        integrity: provenance.packageIntegritySha256,
        artifactPath: options.source.artifactPath,
        productId: provenance.productId,
        protocolVersion: provenance.protocolVersion,
        schemaFingerprint: provenance.schemaFingerprint,
        runtimeTargets,
        userId: null
    })
}
