import { createHash } from 'crypto'
import stableStringify from 'json-stable-stringify'
import {
    buildSchemaSnapshot,
    calculateSchemaDiff,
    type EntityDefinition,
    type SchemaDiff,
    type SchemaSnapshot
} from '@universo-react/schema-ddl'
import { serialization } from '@universo-react/utils'
import {
    applicationLayoutSnapshotSchema,
    type ApplicationLayoutSnapshot,
    type VersionedLocalizedContent,
    type ApplicationPublicationCompositionLock
} from '@universo-react/types'
import type { PublishedApplicationSnapshot } from './applicationSyncContracts'
import { resolveExecutablePayloadEntities } from './publishedApplicationSnapshotEntities'

export type ApplicationReleaseBundleSourceKind = 'publication' | 'application'
export type ApplicationReleaseInstallSourceKind = 'publication' | 'release_bundle'
export type ApplicationReleaseSurface = 'runtime' | 'configuration'

export interface ApplicationReleaseBundleManifest {
    engineVersion: string
    structureVersion: string
    sourceKind: ApplicationReleaseBundleSourceKind
    generatedAt: string
    applicationId: string
    applicationKey: string
    publicationId?: string | null
    publicationVersionId?: string | null
    snapshotHash: string
    sourceCompositionLock: ApplicationPublicationCompositionLock | null
}

export interface ApplicationReleaseBundleExecutablePayload {
    entities: EntityDefinition[]
    schemaSnapshot: SchemaSnapshot
}

export interface ApplicationReleaseBundleBootstrapArtifact {
    kind: 'baseline_sql'
    checksum: string
    payload: ApplicationReleaseBundleExecutablePayload
}

export interface ApplicationReleaseBundleIncrementalArtifact {
    fromVersion: string | null
    kind: 'ddl_plan'
    checksum: string
    baseSchemaSnapshot: SchemaSnapshot | null
    diff: SchemaDiff
    payload: ApplicationReleaseBundleExecutablePayload
}

export interface ApplicationReleaseBundle {
    kind: 'application_release_bundle'
    bundleVersion: 2
    applicationKey: string
    applicationDisplayName?: VersionedLocalizedContent<string>
    applicationSurface?: ApplicationReleaseSurface
    releaseVersion: string
    manifest: ApplicationReleaseBundleManifest
    snapshot: PublishedApplicationSnapshot
    applicationLayoutState?: ApplicationLayoutSnapshot
    bootstrap: ApplicationReleaseBundleBootstrapArtifact
    incrementalMigration: ApplicationReleaseBundleIncrementalArtifact
}

export interface InstalledApplicationReleaseMetadata {
    kind: 'application_release_installation'
    bundleVersion: 2
    sourceKind: ApplicationReleaseInstallSourceKind
    applicationKey: string
    releaseVersion: string
    previousReleaseVersion?: string | null
    installedAt: string
    snapshotHash: string
    bootstrapChecksum: string
    incrementalChecksum: string
    baseSchemaSnapshot: SchemaSnapshot | null
    releaseSchemaSnapshot: SchemaSnapshot
    publicationId?: string | null
    publicationVersionId?: string | null
    sourceCompositionLock?: ApplicationPublicationCompositionLock | null
}

export interface CreateApplicationReleaseBundleInput {
    applicationId: string
    applicationKey: string
    applicationDisplayName?: VersionedLocalizedContent<string>
    applicationSurface?: ApplicationReleaseSurface
    releaseVersion: string
    sourceKind: ApplicationReleaseBundleSourceKind
    snapshot: PublishedApplicationSnapshot
    applicationLayoutState?: ApplicationLayoutSnapshot
    snapshotHash?: string | null
    publicationId?: string | null
    publicationVersionId?: string | null
    sourceCompositionLock?: ApplicationPublicationCompositionLock | null
    previousReleaseVersion?: string | null
    previousSchemaSnapshot?: SchemaSnapshot | null
    generatedAt?: string
    structureVersion?: string | null
    engineVersion?: string | null
}

export interface ValidatedApplicationReleaseBundleArtifacts {
    snapshotHash: string
    bootstrapPayload: ApplicationReleaseBundleExecutablePayload
    incrementalPayload: ApplicationReleaseBundleExecutablePayload
    incrementalBaseSchemaSnapshot: SchemaSnapshot | null
    incrementalDiff: SchemaDiff
}

export const resolveApplicationReleaseSurface = (layoutState?: ApplicationLayoutSnapshot): ApplicationReleaseSurface =>
    layoutState?.layouts.some((layout) => layout.isActive && layout.isDefault) ? 'runtime' : 'configuration'

const stringifyForChecksum = (value: unknown): string => stableStringify(value) ?? JSON.stringify(value) ?? ''

const compareValues = (left: unknown, right: unknown): boolean => stringifyForChecksum(left) === stringifyForChecksum(right)

const buildExecutablePayloadFromSnapshot = (
    snapshot: PublishedApplicationSnapshot,
    generatedAt: string
): ApplicationReleaseBundleExecutablePayload => {
    const entities = resolveExecutablePayloadEntities(snapshot)
    const schemaSnapshot = buildSchemaSnapshot(entities)

    return {
        entities,
        schemaSnapshot: {
            ...schemaSnapshot,
            generatedAt
        }
    }
}

const buildBootstrapChecksumInput = (options: {
    applicationKey: string
    releaseVersion: string
    snapshotHash: string
    sourceCompositionLock: ApplicationPublicationCompositionLock | null
    payload: ApplicationReleaseBundleExecutablePayload
}): Record<string, unknown> => ({
    applicationKey: options.applicationKey,
    releaseVersion: options.releaseVersion,
    snapshotHash: options.snapshotHash,
    sourceCompositionLock: options.sourceCompositionLock,
    bootstrap: options.payload
})

const buildIncrementalChecksumInput = (options: {
    applicationKey: string
    releaseVersion: string
    snapshotHash: string
    sourceCompositionLock: ApplicationPublicationCompositionLock | null
    fromVersion: string | null
    baseSchemaSnapshot: SchemaSnapshot | null
    diff: SchemaDiff
    payload: ApplicationReleaseBundleExecutablePayload
}): Record<string, unknown> => ({
    applicationKey: options.applicationKey,
    fromVersion: options.fromVersion,
    toVersion: options.releaseVersion,
    snapshotHash: options.snapshotHash,
    sourceCompositionLock: options.sourceCompositionLock,
    baseSchemaSnapshot: options.baseSchemaSnapshot,
    diff: options.diff,
    incrementalMigration: options.payload
})

export const calculateApplicationReleaseChecksum = (value: unknown): string =>
    createHash('sha256').update(stringifyForChecksum(value)).digest('hex')

export const calculateCanonicalApplicationReleaseSnapshotHash = (
    snapshot: PublishedApplicationSnapshot,
    sourceKind: ApplicationReleaseBundleSourceKind
): string =>
    sourceKind === 'publication'
        ? calculateApplicationReleaseChecksum(serialization.normalizePublicationSnapshotForHash(snapshot))
        : calculateApplicationReleaseChecksum(snapshot)

export const resolveApplicationReleaseSnapshotHash = (
    snapshot: PublishedApplicationSnapshot,
    explicitSnapshotHash?: string | null,
    sourceKind: ApplicationReleaseBundleSourceKind = 'application'
): string => {
    const calculatedSnapshotHash = calculateCanonicalApplicationReleaseSnapshotHash(snapshot, sourceKind)

    if (typeof explicitSnapshotHash === 'string' && explicitSnapshotHash.trim().length > 0) {
        const normalizedSnapshotHash = explicitSnapshotHash.trim()
        if (normalizedSnapshotHash !== calculatedSnapshotHash) {
            throw new Error('Application release snapshot hash does not match the embedded snapshot state')
        }

        return normalizedSnapshotHash
    }

    return calculatedSnapshotHash
}

export const extractInstalledReleaseVersion = (installedReleaseMetadata?: Record<string, unknown> | null): string | null => {
    if (!installedReleaseMetadata) return null

    const releaseVersion = installedReleaseMetadata.releaseVersion
    return typeof releaseVersion === 'string' && releaseVersion.trim().length > 0 ? releaseVersion.trim() : null
}

const resolveIncrementalBundleBaseSnapshot = (
    previousReleaseVersion: string | null | undefined,
    previousSchemaSnapshot: SchemaSnapshot | null | undefined
): SchemaSnapshot | null => {
    if (!previousReleaseVersion) {
        return null
    }

    if (!previousSchemaSnapshot) {
        throw new Error('Application release bundles require previousSchemaSnapshot for incremental releases')
    }

    return previousSchemaSnapshot
}

export const createApplicationReleaseBundle = (input: CreateApplicationReleaseBundleInput): ApplicationReleaseBundle => {
    const applicationKey = input.applicationKey.trim().length > 0 ? input.applicationKey.trim() : input.applicationId
    const releaseVersion = input.releaseVersion.trim()

    if (releaseVersion.length === 0) {
        throw new Error('Application release bundles require a non-empty releaseVersion')
    }

    const snapshotHash = resolveApplicationReleaseSnapshotHash(input.snapshot, input.snapshotHash, input.sourceKind)
    const generatedAt = input.generatedAt ?? new Date().toISOString()
    const structureVersion = input.snapshot.versionEnvelope?.structureVersion ?? input.structureVersion ?? 'unknown'
    const engineVersion =
        input.engineVersion ??
        (input.snapshot.versionEnvelope ? `metahub-snapshot/v${input.snapshot.versionEnvelope.snapshotFormatVersion}` : 'unknown')
    const executablePayload = buildExecutablePayloadFromSnapshot(input.snapshot, generatedAt)
    const incrementalBaseSchemaSnapshot = resolveIncrementalBundleBaseSnapshot(
        input.previousReleaseVersion ?? null,
        input.previousSchemaSnapshot ?? null
    )
    const incrementalDiff = calculateSchemaDiff(incrementalBaseSchemaSnapshot, executablePayload.entities)

    return {
        kind: 'application_release_bundle',
        bundleVersion: 2,
        applicationKey,
        ...(input.applicationDisplayName ? { applicationDisplayName: input.applicationDisplayName } : {}),
        ...(input.applicationSurface ? { applicationSurface: input.applicationSurface } : {}),
        releaseVersion,
        manifest: {
            engineVersion,
            structureVersion,
            sourceKind: input.sourceKind,
            generatedAt,
            applicationId: input.applicationId,
            applicationKey,
            publicationId: input.publicationId ?? null,
            publicationVersionId: input.publicationVersionId ?? null,
            snapshotHash,
            sourceCompositionLock: input.sourceCompositionLock ?? null
        },
        snapshot: input.snapshot,
        ...(input.applicationLayoutState
            ? { applicationLayoutState: applicationLayoutSnapshotSchema.parse(input.applicationLayoutState) }
            : {}),
        bootstrap: {
            kind: 'baseline_sql',
            checksum: calculateApplicationReleaseChecksum(
                buildBootstrapChecksumInput({
                    applicationKey,
                    releaseVersion,
                    snapshotHash,
                    sourceCompositionLock: input.sourceCompositionLock ?? null,
                    payload: executablePayload
                })
            ),
            payload: executablePayload
        },
        incrementalMigration: {
            fromVersion: input.previousReleaseVersion ?? null,
            kind: 'ddl_plan',
            baseSchemaSnapshot: incrementalBaseSchemaSnapshot,
            diff: incrementalDiff,
            checksum: calculateApplicationReleaseChecksum(
                buildIncrementalChecksumInput({
                    applicationKey,
                    releaseVersion,
                    snapshotHash,
                    sourceCompositionLock: input.sourceCompositionLock ?? null,
                    fromVersion: input.previousReleaseVersion ?? null,
                    baseSchemaSnapshot: incrementalBaseSchemaSnapshot,
                    diff: incrementalDiff,
                    payload: executablePayload
                })
            ),
            payload: executablePayload
        }
    }
}

export const validateApplicationReleaseBundleArtifacts = (bundle: ApplicationReleaseBundle): ValidatedApplicationReleaseBundleArtifacts => {
    const snapshotHash = resolveApplicationReleaseSnapshotHash(bundle.snapshot, bundle.manifest.snapshotHash, bundle.manifest.sourceKind)
    const expectedPayload = buildExecutablePayloadFromSnapshot(bundle.snapshot, bundle.manifest.generatedAt)
    const expectedIncrementalDiff = calculateSchemaDiff(bundle.incrementalMigration.baseSchemaSnapshot ?? null, expectedPayload.entities)

    if (!compareValues(bundle.bootstrap.payload, expectedPayload)) {
        throw new Error('Release bundle bootstrap payload does not match the embedded snapshot state')
    }

    if (!compareValues(bundle.incrementalMigration.payload, expectedPayload)) {
        throw new Error('Release bundle incremental payload does not match the embedded snapshot state')
    }

    if (!compareValues(bundle.incrementalMigration.diff, expectedIncrementalDiff)) {
        throw new Error('Release bundle incremental diff does not match the embedded base snapshot and target payload')
    }

    const expectedBootstrapChecksum = calculateApplicationReleaseChecksum(
        buildBootstrapChecksumInput({
            applicationKey: bundle.applicationKey,
            releaseVersion: bundle.releaseVersion,
            snapshotHash,
            sourceCompositionLock: bundle.manifest.sourceCompositionLock ?? null,
            payload: expectedPayload
        })
    )

    if (expectedBootstrapChecksum !== bundle.bootstrap.checksum) {
        throw new Error('Release bundle bootstrap checksum does not match the embedded executable payload')
    }

    const expectedIncrementalChecksum = calculateApplicationReleaseChecksum(
        buildIncrementalChecksumInput({
            applicationKey: bundle.applicationKey,
            releaseVersion: bundle.releaseVersion,
            snapshotHash,
            sourceCompositionLock: bundle.manifest.sourceCompositionLock ?? null,
            fromVersion: bundle.incrementalMigration.fromVersion ?? null,
            baseSchemaSnapshot: bundle.incrementalMigration.baseSchemaSnapshot ?? null,
            diff: expectedIncrementalDiff,
            payload: expectedPayload
        })
    )

    if (expectedIncrementalChecksum !== bundle.incrementalMigration.checksum) {
        throw new Error('Release bundle incremental checksum does not match the embedded executable payload')
    }

    return {
        snapshotHash,
        bootstrapPayload: expectedPayload,
        incrementalPayload: expectedPayload,
        incrementalBaseSchemaSnapshot: bundle.incrementalMigration.baseSchemaSnapshot ?? null,
        incrementalDiff: expectedIncrementalDiff
    }
}

export const buildInstalledReleaseMetadataFromBundle = (
    bundle: ApplicationReleaseBundle,
    sourceKind: ApplicationReleaseInstallSourceKind,
    installedAt = new Date().toISOString()
): InstalledApplicationReleaseMetadata => ({
    kind: 'application_release_installation',
    bundleVersion: bundle.bundleVersion,
    sourceKind,
    applicationKey: bundle.applicationKey,
    releaseVersion: bundle.releaseVersion,
    previousReleaseVersion: bundle.incrementalMigration.fromVersion ?? null,
    installedAt,
    snapshotHash: resolveApplicationReleaseSnapshotHash(bundle.snapshot, bundle.manifest.snapshotHash, bundle.manifest.sourceKind),
    bootstrapChecksum: bundle.bootstrap.checksum,
    incrementalChecksum: bundle.incrementalMigration.checksum,
    baseSchemaSnapshot: bundle.incrementalMigration.baseSchemaSnapshot ?? null,
    releaseSchemaSnapshot: bundle.incrementalMigration.payload.schemaSnapshot,
    publicationId: bundle.manifest.publicationId ?? null,
    publicationVersionId: bundle.manifest.publicationVersionId ?? null,
    sourceCompositionLock: bundle.manifest.sourceCompositionLock ?? null
})
