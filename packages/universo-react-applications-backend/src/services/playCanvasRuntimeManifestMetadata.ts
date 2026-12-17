import { z } from 'zod'
import { playCanvasProjectMetadataSchema } from '@universo-react/types'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import type { ProductRuntimeBrowserAdapterArtifact, ProductRuntimeBrowserUiArtifact } from '../realtime/productRuntimeAdapterTypes'
import { ProductRuntimeAdapterError } from '../realtime/productRuntimeAdapterRegistry'

const publicHostManifestMetadataSchema = z
    .object({
        generatedFrom: z.literal('playcanvasProjectStorageModel').optional(),
        sourceProjectChecksum: z
            .string()
            .regex(/^[a-f0-9]{64}$/iu)
            .optional()
    })
    .strip()

export type ProjectedPlayCanvasRuntimeManifestMetadata = {
    metadata?: Record<string, unknown>
    browserAdapter?: ProductRuntimeBrowserAdapterArtifact['descriptor']
    browserUi?: ProductRuntimeBrowserUiArtifact['descriptor']
}

export interface ProjectPlayCanvasRuntimeManifestMetadataOptions {
    includeBrowserUi?: boolean
}

/** Project untrusted runtime metadata through a trusted product adapter or the neutral host allowlist. */
export const projectPlayCanvasRuntimeManifestMetadata = (
    metadata: Record<string, unknown> | undefined,
    registry: ProductRuntimeAdapterRegistry | undefined,
    options: ProjectPlayCanvasRuntimeManifestMetadataOptions = {}
): ProjectedPlayCanvasRuntimeManifestMetadata => {
    if (metadata === undefined) return {}

    const browserAdapter = registry?.resolveBrowserDescriptorForManifestMetadata(metadata)
    const browserUi = options.includeBrowserUi ? registry?.resolveBrowserUiDescriptorForManifestMetadata(metadata) : undefined
    if ((browserAdapter || browserUi) && registry) {
        const adapter = browserAdapter
            ? registry.resolve(
                  browserAdapter.productId,
                  browserAdapter.productVersion,
                  browserAdapter.protocolVersion,
                  browserAdapter.schemaFingerprint
              )
            : registry.resolveVersion(browserUi!.productId, browserUi!.productVersion)
        const normalized = adapter.normalizePlayCanvasRuntimeManifestMetadata?.(metadata)
        const parsed = playCanvasProjectMetadataSchema.safeParse(normalized)
        if (!parsed.success) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_SCHEMA_MISMATCH')
        if (
            browserAdapter &&
            browserUi &&
            (browserAdapter.productId !== browserUi.productId || browserAdapter.productVersion !== browserUi.productVersion)
        ) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
        }
        return {
            metadata: parsed.data,
            ...(browserAdapter ? { browserAdapter } : {}),
            ...(browserUi ? { browserUi } : {})
        }
    }

    const parsedHostMetadata = publicHostManifestMetadataSchema.safeParse(metadata)
    return parsedHostMetadata.success && Object.keys(parsedHostMetadata.data).length > 0 ? { metadata: parsedHostMetadata.data } : {}
}
