import type { Request } from 'express'
import {
    playCanvasBrowserAdapterDescriptorSchema,
    type PlayCanvasBrowserAdapterDescriptor
} from '@teknokomo/platformo-react-contracts/playcanvas/host'

export type { PlayCanvasBrowserAdapterDescriptor }

const readSingleQueryString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

const readPositiveSafeInteger = (value: unknown): number | undefined => {
    if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value)) return undefined
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : undefined
}

/** Parse one complete browser-adapter descriptor; repeated and unknown query keys fail closed. */
export const parseProductRuntimeBrowserAdapterDescriptor = (query: Request['query']): PlayCanvasBrowserAdapterDescriptor | undefined => {
    const allowedKeys = new Set([
        'productId',
        'productVersion',
        'protocolVersion',
        'schemaFingerprint',
        'adapterAbiVersion',
        'artifactHash'
    ])
    if (Object.keys(query).some((key) => !allowedKeys.has(key))) return undefined

    const parsed = playCanvasBrowserAdapterDescriptorSchema.safeParse({
        productId: readSingleQueryString(query.productId),
        productVersion: readSingleQueryString(query.productVersion),
        protocolVersion: readPositiveSafeInteger(query.protocolVersion),
        schemaFingerprint: readSingleQueryString(query.schemaFingerprint),
        adapterAbiVersion: readPositiveSafeInteger(query.adapterAbiVersion),
        artifactHash: readSingleQueryString(query.artifactHash)
    })
    return parsed.success ? parsed.data : undefined
}
