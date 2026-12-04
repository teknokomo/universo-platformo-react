import {
    playCanvasBrowserAdapterDescriptorSchema,
    type PlayCanvasBrowserAdapterDescriptor,
    type PlayCanvasBrowserProductRuntimeAdapter as SharedPlayCanvasBrowserProductRuntimeAdapter
} from '@teknokomo/platformo-react-contracts/playcanvas/host'
import { computeScriptArtifactDigest } from './scriptAssets'
import type { PlayCanvasHostAdapter } from './types'

export type PlayCanvasBrowserProductAdapter = SharedPlayCanvasBrowserProductRuntimeAdapter<HTMLCanvasElement, HTMLDivElement>

export type PlayCanvasBrowserAdapterImport = (source: string) => Promise<Record<string, unknown>>

export type PlayCanvasBrowserAdapterFailureCode =
    | 'descriptorInvalid'
    | 'artifactHashMismatch'
    | 'artifactImportFailed'
    | 'factoryMissing'
    | 'manifestMismatch'

export class PlayCanvasBrowserAdapterError extends Error {
    constructor(readonly code: PlayCanvasBrowserAdapterFailureCode) {
        super(`PlayCanvas product adapter failed: ${code}`)
        this.name = 'PlayCanvasBrowserAdapterError'
    }
}

export interface LoadPlayCanvasBrowserAdapterOptions {
    descriptor: unknown
    bytes: ArrayBuffer
    capabilities?: unknown
    importModule?: PlayCanvasBrowserAdapterImport
}

const importVerifiedModule: PlayCanvasBrowserAdapterImport = async (source) => {
    let moduleUrl: string
    try {
        moduleUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    } catch {
        throw new PlayCanvasBrowserAdapterError('artifactImportFailed')
    }
    try {
        return (await import(/* @vite-ignore */ moduleUrl)) as Record<string, unknown>
    } catch {
        throw new PlayCanvasBrowserAdapterError('artifactImportFailed')
    } finally {
        URL.revokeObjectURL(moduleUrl)
    }
}

const isBrowserAdapter = (value: unknown): value is PlayCanvasBrowserProductAdapter => {
    if (!value || typeof value !== 'object') return false
    const candidate = value as Partial<PlayCanvasBrowserProductAdapter>
    return (
        typeof candidate.createHostAdapter === 'function' &&
        typeof candidate.projectRuntimeConfiguration === 'function' &&
        Boolean(candidate.descriptor && typeof candidate.descriptor === 'object')
    )
}

/** Verifies a trusted descriptor and exact browser bytes before executing the product adapter. */
export const loadPlayCanvasBrowserProductAdapter = async (
    options: LoadPlayCanvasBrowserAdapterOptions
): Promise<PlayCanvasBrowserProductAdapter> => {
    const parsedDescriptor = playCanvasBrowserAdapterDescriptorSchema.safeParse(options.descriptor)
    if (!parsedDescriptor.success) throw new PlayCanvasBrowserAdapterError('descriptorInvalid')
    const { descriptor, bytes } = { descriptor: parsedDescriptor.data, bytes: options.bytes }
    const artifactHash = await computeScriptArtifactDigest(bytes)
    if (artifactHash !== descriptor.artifactHash) throw new PlayCanvasBrowserAdapterError('artifactHashMismatch')

    let module: Record<string, unknown>
    try {
        const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        module = await (options.importModule ?? importVerifiedModule)(source)
    } catch (error) {
        if (error instanceof PlayCanvasBrowserAdapterError) throw error
        throw new PlayCanvasBrowserAdapterError('artifactImportFailed')
    }
    const createAdapter = module.createBrowserProductRuntimeAdapter
    if (typeof createAdapter !== 'function') throw new PlayCanvasBrowserAdapterError('factoryMissing')

    let adapter: unknown
    try {
        adapter = (createAdapter as (capabilities?: unknown) => unknown)(options.capabilities)
    } catch {
        throw new PlayCanvasBrowserAdapterError('factoryMissing')
    }
    if (!isBrowserAdapter(adapter)) throw new PlayCanvasBrowserAdapterError('factoryMissing')

    const adapterDescriptor = adapter.descriptor
    if (
        adapterDescriptor.productId !== descriptor.productId ||
        adapterDescriptor.productVersion !== descriptor.productVersion ||
        adapterDescriptor.protocolVersion !== descriptor.protocolVersion ||
        adapterDescriptor.schemaFingerprint !== descriptor.schemaFingerprint ||
        adapterDescriptor.adapterAbiVersion !== descriptor.adapterAbiVersion
    ) {
        throw new PlayCanvasBrowserAdapterError('manifestMismatch')
    }

    return adapter
}

export type { PlayCanvasBrowserAdapterDescriptor }
