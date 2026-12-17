export interface VerifiedProductRuntimeArtifactAttestation {
    readonly sourceKind: 'git' | 'file'
    readonly sourceRevision: string | null
    readonly sourceRepositoryUrl: string | null
    readonly packageName: string
    readonly packageVersion: string
    /** SHA-256 over the verified package file inventory and immutable snapshot. */
    readonly packageIntegritySha256: string
}

export interface ProductRuntimeAdapterProvenanceAttestation extends VerifiedProductRuntimeArtifactAttestation {
    readonly productId: string
    readonly productVersion: string
    readonly protocolVersion: number
    readonly schemaFingerprint: string
    /** SHA-256 of the browser adapter artifact, separate from package integrity. */
    readonly adapterArtifactSha256: string | null
}

interface LoadedAdapterIdentity {
    manifest: {
        productId: string
        productVersion: string
        protocolVersion: number
        schemaFingerprint: string
        browserAdapter?: unknown
        artifactHash?: string
    }
}

const verifiedArtifactAttestations = new WeakMap<object, VerifiedProductRuntimeArtifactAttestation>()
const verifiedAdapterAttestations = new WeakMap<object, ProductRuntimeAdapterProvenanceAttestation>()

/** Called only after source provenance and both package digests have been verified. */
export const recordVerifiedProductRuntimeArtifactAttestation = (
    artifact: object,
    attestation: VerifiedProductRuntimeArtifactAttestation
): void => {
    if (verifiedArtifactAttestations.has(artifact)) throw new Error('Product artifact was already attested')
    verifiedArtifactAttestations.set(artifact, Object.freeze({ ...attestation }))
}

export const resolveVerifiedProductRuntimeArtifactAttestation = (
    artifact: unknown
): VerifiedProductRuntimeArtifactAttestation | undefined => {
    if ((typeof artifact !== 'object' && typeof artifact !== 'function') || artifact === null) return undefined
    return verifiedArtifactAttestations.get(artifact)
}

export const bindVerifiedProductRuntimeAdapterAttestation = (
    artifact: object,
    adapter: LoadedAdapterIdentity,
    adapterArtifactSha256: string | null
): boolean => {
    const sourceAttestation = verifiedArtifactAttestations.get(artifact)
    if (
        !sourceAttestation ||
        !adapter?.manifest ||
        typeof adapter.manifest.productId !== 'string' ||
        !adapter.manifest.productId ||
        adapter.manifest.productVersion !== sourceAttestation.packageVersion ||
        !Number.isSafeInteger(adapter.manifest.protocolVersion) ||
        adapter.manifest.protocolVersion <= 0 ||
        typeof adapter.manifest.schemaFingerprint !== 'string' ||
        !adapter.manifest.schemaFingerprint ||
        verifiedAdapterAttestations.has(adapter as object)
    ) {
        return false
    }

    const hasBrowserAdapter = adapter.manifest.browserAdapter !== undefined
    if (
        (hasBrowserAdapter &&
            (!/^[a-f0-9]{64}$/u.test(adapterArtifactSha256 ?? '') || adapter.manifest.artifactHash !== adapterArtifactSha256)) ||
        (!hasBrowserAdapter && adapterArtifactSha256 !== null)
    ) {
        return false
    }

    verifiedAdapterAttestations.set(
        adapter as object,
        Object.freeze({
            ...sourceAttestation,
            productId: adapter.manifest.productId,
            productVersion: adapter.manifest.productVersion,
            protocolVersion: adapter.manifest.protocolVersion,
            schemaFingerprint: adapter.manifest.schemaFingerprint,
            adapterArtifactSha256
        })
    )
    return true
}

export const consumeVerifiedProductRuntimeAdapterAttestation = (
    adapter: unknown
): ProductRuntimeAdapterProvenanceAttestation | undefined => {
    if ((typeof adapter !== 'object' && typeof adapter !== 'function') || adapter === null) return undefined
    const attestation = verifiedAdapterAttestations.get(adapter)
    if (attestation) verifiedAdapterAttestations.delete(adapter)
    return attestation
}
