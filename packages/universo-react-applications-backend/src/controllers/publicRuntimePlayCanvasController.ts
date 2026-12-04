import type { Request, Response } from 'express'
import { PUBLIC_APPLICATION_RUNTIME_ERROR_CODE } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import { parseAndValidatePlayCanvasRuntimeManifest, type PlayCanvasRuntimeManifestRowIdentity } from '../shared/playCanvasRuntimeManifest'
import {
    PublicApplicationUnavailableError,
    parsePublicApplicationRef,
    resolvePublicApplication
} from '../services/publicApplicationRuntime'
import { serializeBoundedPublicRuntimePayload } from './publicApplicationRuntimeController'
import { ProductRuntimeAdapterError, type ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import type { ProductRuntimeBrowserAdapterArtifact } from '../realtime/productRuntimeAdapterTypes'
import {
    parseProductRuntimeBrowserAdapterDescriptor,
    type PlayCanvasBrowserAdapterDescriptor
} from '../realtime/productRuntimeAdapterDescriptor'
import { listPublicPlayCanvasRuntimeManifests } from '../persistence/publicPlayCanvasRuntimeStore'
import { projectPlayCanvasRuntimeManifestMetadata } from '../services/playCanvasRuntimeManifestMetadata'

const DAMAGED_PUBLIC_MATERIALIZATION_SQLSTATES = new Set(['42P01', '3F000', '42703'])
const MAX_PUBLIC_BROWSER_ADAPTER_BYTES = 16 * 1024 * 1024

type PublicRuntimeManifest = ReturnType<typeof parseAndValidatePlayCanvasRuntimeManifest> & {
    sceneId: string | null
    browserAdapter?: ProductRuntimeBrowserAdapterArtifact['descriptor']
}

const getRegistry = (req: Request): ProductRuntimeAdapterRegistry | undefined =>
    req.app.locals.productRuntimeAdapterRegistry as ProductRuntimeAdapterRegistry | undefined

const matchesDescriptor = (
    actual: ProductRuntimeBrowserAdapterArtifact['descriptor'] | undefined,
    expected: PlayCanvasBrowserAdapterDescriptor
): boolean =>
    Boolean(
        actual &&
            actual.productId === expected.productId &&
            actual.productVersion === expected.productVersion &&
            actual.protocolVersion === expected.protocolVersion &&
            actual.schemaFingerprint === expected.schemaFingerprint &&
            actual.adapterAbiVersion === expected.adapterAbiVersion &&
            actual.artifactHash === expected.artifactHash
    )

const getActivePublicationId = (installedReleaseMetadata: unknown): string | null => {
    if (!installedReleaseMetadata || typeof installedReleaseMetadata !== 'object' || Array.isArray(installedReleaseMetadata)) {
        return null
    }
    const publicationId = (installedReleaseMetadata as Record<string, unknown>).publicationId
    return typeof publicationId === 'string' ? publicationId : null
}

const isDamagedPublicMaterializationError = (error: unknown): boolean =>
    Boolean(
        error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof (error as { code?: unknown }).code === 'string' &&
            DAMAGED_PUBLIC_MATERIALIZATION_SQLSTATES.has((error as { code: string }).code)
    )

export function createPublicRuntimePlayCanvasController(getDbExecutor: () => DbExecutor) {
    const loadManifests = async (req: Request): Promise<PublicRuntimeManifest[]> => {
        const applicationRef = req.params.applicationRef
        parsePublicApplicationRef(applicationRef)
        const registry = getRegistry(req)

        return getDbExecutor().transaction(async (tx) => {
            await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
            const resolved = await resolvePublicApplication(tx, applicationRef)
            const rows = await listPublicPlayCanvasRuntimeManifests(
                tx,
                resolved.application.schemaName,
                getActivePublicationId(resolved.application.installedReleaseMetadata)
            )

            return rows.map((row) => {
                const identity: PlayCanvasRuntimeManifestRowIdentity = {
                    sourceProjectId: row.source_project_id,
                    sourceSceneId: row.source_scene_id,
                    manifestChecksum: row.manifest_checksum
                }
                let manifest: ReturnType<typeof parseAndValidatePlayCanvasRuntimeManifest>
                try {
                    manifest = parseAndValidatePlayCanvasRuntimeManifest(row.runtime_manifest, identity)
                } catch {
                    throw new PublicApplicationUnavailableError('materialization_invalid')
                }
                let projected: ReturnType<typeof projectPlayCanvasRuntimeManifestMetadata>
                try {
                    projected = projectPlayCanvasRuntimeManifestMetadata(manifest.metadata, registry)
                } catch {
                    throw new PublicApplicationUnavailableError('materialization_invalid')
                }
                const { metadata: _untrustedMetadata, ...manifestWithoutMetadata } = manifest
                return {
                    // Keep the published checksum as the binding key used by
                    // runtime widgets; only the public metadata DTO is projected.
                    ...manifestWithoutMetadata,
                    ...(projected.metadata ? { metadata: projected.metadata } : {}),
                    sceneId: manifest.sceneId ?? null,
                    ...(projected.browserAdapter ? { browserAdapter: projected.browserAdapter } : {})
                }
            })
        })
    }

    const respondUnavailable = (res: Response) => res.status(404).json({ code: PUBLIC_APPLICATION_RUNTIME_ERROR_CODE })

    const handleFailure = (error: unknown, res: Response) => {
        if (
            error instanceof PublicApplicationUnavailableError ||
            error instanceof ProductRuntimeAdapterError ||
            isDamagedPublicMaterializationError(error)
        ) {
            return respondUnavailable(res)
        }
        return res.status(503).json({ code: 'PUBLIC_APPLICATION_RUNTIME_FAILED' })
    }

    const listManifests = async (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store')
        if (Object.keys(req.query).length > 0) return respondUnavailable(res)
        try {
            const manifests = await loadManifests(req)
            return res.status(200).type('application/json').send(serializeBoundedPublicRuntimePayload({ manifests }))
        } catch (error) {
            return handleFailure(error, res)
        }
    }

    const getBrowserAdapter = async (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store')
        const descriptor = parseProductRuntimeBrowserAdapterDescriptor(req.query)
        const registry = getRegistry(req)
        if (!descriptor || !registry) return respondUnavailable(res)

        try {
            const manifests = await loadManifests(req)
            if (!manifests.some((manifest) => matchesDescriptor(manifest.browserAdapter, descriptor))) {
                return respondUnavailable(res)
            }

            const artifact = registry.resolveBrowserArtifact(descriptor)
            if (artifact.bytes.byteLength === 0 || artifact.bytes.byteLength > MAX_PUBLIC_BROWSER_ADAPTER_BYTES) {
                return respondUnavailable(res)
            }
            res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
            res.setHeader('Content-Length', artifact.bytes.byteLength)
            res.setHeader('X-Content-Type-Options', 'nosniff')
            return res.status(200).send(artifact.bytes)
        } catch (error) {
            return handleFailure(error, res)
        }
    }

    return { listManifests, getBrowserAdapter }
}
