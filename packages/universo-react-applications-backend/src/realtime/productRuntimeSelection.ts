import { createHash } from 'crypto'
import { ProductRuntimeAdapterError, type ProductRuntimeAdapter, type ProductRuntimeAdapterRegistry } from './productRuntimeAdapterRegistry'
import type { FixedTickSceneRoomOptions } from './fixedTickSceneRoomTypes'

const toRoomOptionRecord = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export type ProductRuntimeDescriptor = {
    productId: string
    productVersion: string
    protocolVersion: number
    schemaFingerprint: string
}

export const parseProductRuntimeSelection = (value: unknown): { productId: string; productVersion: string } | null => {
    if (value === undefined || value === null) return null
    const record = toRoomOptionRecord(value)
    const productId = typeof record.productId === 'string' ? record.productId.trim() : ''
    const productVersion = typeof record.productVersion === 'string' ? record.productVersion.trim() : ''
    if (!productId || !productVersion || productId.length > 128 || productVersion.length > 80) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
    }
    return { productId, productVersion }
}

export const parseProductRuntimeDescriptor = (candidate: Partial<FixedTickSceneRoomOptions>): ProductRuntimeDescriptor | null => {
    const values = [candidate.productId, candidate.productVersion, candidate.protocolVersion, candidate.schemaFingerprint]
    if (values.every((value) => value === undefined || value === null)) return null
    if (
        typeof candidate.productId !== 'string' ||
        !candidate.productId.trim() ||
        candidate.productId.length > 128 ||
        typeof candidate.productVersion !== 'string' ||
        !candidate.productVersion.trim() ||
        candidate.productVersion.length > 80 ||
        !Number.isInteger(candidate.protocolVersion) ||
        Number(candidate.protocolVersion) <= 0 ||
        typeof candidate.schemaFingerprint !== 'string' ||
        !candidate.schemaFingerprint.trim() ||
        candidate.schemaFingerprint.length > 512
    ) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_SCHEMA_MISMATCH')
    }
    return {
        productId: candidate.productId.trim(),
        productVersion: candidate.productVersion.trim(),
        protocolVersion: Number(candidate.protocolVersion),
        schemaFingerprint: candidate.schemaFingerprint.trim()
    }
}

export const productRoomIdentityKey = (descriptor: ProductRuntimeDescriptor): string =>
    createHash('sha256')
        .update(`${descriptor.productId}:${descriptor.productVersion}:${descriptor.protocolVersion}:${descriptor.schemaFingerprint}`)
        .digest('hex')
        .slice(0, 16)

export const resolveProductRuntimeAdapter = (
    descriptor: ProductRuntimeDescriptor | null,
    registry: ProductRuntimeAdapterRegistry | undefined
): ProductRuntimeAdapter | null => {
    if (!descriptor) return null
    if (!registry) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
    return registry.resolve(descriptor.productId, descriptor.productVersion, descriptor.protocolVersion, descriptor.schemaFingerprint)
}
