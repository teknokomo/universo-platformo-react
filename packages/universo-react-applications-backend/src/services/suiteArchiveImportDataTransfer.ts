import { createHash } from 'node:crypto'
import {
    validateSuiteDataTransferManifestAllowlist,
    validateSuiteDataTransferPackageBindings,
    validateSuiteDataTransferRecords,
    type SuiteDataTransferManifest,
    type SuiteDataTransferPackage
} from '@teknokomo/platformo-react-contracts/archive'
import type { ProductRuntimeAdapter, ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { asRecord, stableJson } from './suiteArchiveImportValidationUtils'
import type { SuiteArchiveImportAnalysis, SuiteArchiveImportApplicationAnalysis } from './suiteArchiveImportContracts'
import type { SuiteArchiveImportBlocker } from './suiteArchiveImportSchema'

export interface SuiteArchiveDataTransferBindingInput {
    readonly manifest: SuiteDataTransferPackage
    readonly dataManifests: ReadonlyMap<string, SuiteDataTransferManifest>
    readonly dataFiles: ReadonlyMap<string, Uint8Array>
}

export interface SuiteArchiveDataTransferPreviewSummary {
    readonly applications: number
    readonly datasets: number
    readonly files: number
    readonly records: number
    readonly recordCategories: readonly { readonly category: string; readonly datasets: number; readonly records: number }[]
    readonly targetScopes: readonly string[]
    readonly ownerRoles: readonly { readonly role: string; readonly datasets: number }[]
}

export interface SuiteArchiveDataTransferPolicyAssessment {
    readonly fingerprint: string
    readonly verifiedDatasets: number
    readonly blockedDatasets: number
    readonly pendingTargetMappings: number
    readonly blockers: readonly SuiteArchiveImportBlocker[]
}

export const bindSuiteDataTransferAssessmentToPreviewFingerprint = (input: {
    readonly basePreviewFingerprint: string
    readonly assessment: SuiteArchiveDataTransferPolicyAssessment
    readonly importingUserId: string
    readonly targetApplicationId: string
}): string =>
    createHash('sha256')
        .update(
            stableJson({
                basePreviewFingerprint: input.basePreviewFingerprint,
                dataTransferPolicyFingerprint: input.assessment.fingerprint,
                importingUserId: input.importingUserId,
                targetApplicationId: input.targetApplicationId,
                targetMappingStatus: input.assessment.pendingTargetMappings > 0 ? 'pending' : 'not-required'
            })
        )
        .digest('hex')

export type TrustedDatasetAdapter = {
    readonly adapter: ProductRuntimeAdapter
    readonly productLock: SuiteArchiveImportAnalysis['manifest']['productArtifacts'][number]
    readonly namespaces: ReadonlySet<string>
}

const sourceGraphForApplication = (application: SuiteArchiveImportApplicationAnalysis): readonly Record<string, unknown>[] => {
    const manifest = asRecord(application.bundle.manifest)
    const compositionLock = asRecord(manifest?.sourceCompositionLock)
    const sourceGraphLock = asRecord(compositionLock?.sourceGraphLock)
    return Array.isArray(sourceGraphLock?.sources)
        ? sourceGraphLock.sources.map(asRecord).filter((source): source is Record<string, unknown> => source !== null)
        : []
}

export const resolveTrustedDatasetAdapter = (
    application: SuiteArchiveImportApplicationAnalysis,
    analysis: SuiteArchiveImportAnalysis,
    adapters: readonly ProductRuntimeAdapter[],
    registry: Pick<ProductRuntimeAdapterRegistry, 'resolveVerifiedArtifactProvenance'> | undefined
): TrustedDatasetAdapter | null => {
    const graphSources = sourceGraphForApplication(application)
    const trustedProductIds = new Set(analysis.trustedProductIds)
    const candidates: TrustedDatasetAdapter[] = []

    for (const adapter of adapters) {
        const productId = adapter?.manifest?.productId
        if (typeof productId !== 'string' || !trustedProductIds.has(productId)) continue

        const matchingProductLocks = analysis.manifest.productArtifacts.filter((lock) => lock.productId === productId)
        const productLock = matchingProductLocks[0]
        let provenance
        try {
            provenance = registry?.resolveVerifiedArtifactProvenance(adapter)
        } catch {
            provenance = undefined
        }
        if (
            matchingProductLocks.length !== 1 ||
            !productLock ||
            !provenance ||
            provenance.sourceKind !== 'git' ||
            provenance.sourceRevision !== productLock.revision ||
            provenance.packageIntegritySha256 !== productLock.adapterSha256 ||
            provenance.productId !== productId ||
            provenance.productVersion !== adapter.manifest.productVersion ||
            provenance.protocolVersion !== adapter.manifest.protocolVersion ||
            provenance.schemaFingerprint !== adapter.manifest.schemaFingerprint
        ) {
            continue
        }

        const declaredNamespaces = adapter.manifest.suiteArchiveSources
        if (
            !Array.isArray(declaredNamespaces) ||
            declaredNamespaces.length === 0 ||
            !Array.isArray(adapter.manifest.suiteDataTransferAllowlist)
        ) {
            continue
        }

        const namespaces = new Set(
            declaredNamespaces
                .map((source) => source?.namespace)
                .filter((namespace): namespace is string => typeof namespace === 'string' && namespace.length > 0)
        )
        if (
            namespaces.size === 0 ||
            !graphSources.some((source) => typeof source.namespace === 'string' && namespaces.has(source.namespace))
        ) {
            continue
        }

        candidates.push({ adapter, productLock, namespaces })
    }

    return candidates.length === 1 ? candidates[0]! : null
}

const sourceScopeIsBoundToTrustedSource = (
    dataset: SuiteDataTransferManifest['datasets'][number],
    sourceApplicationId: string,
    application: SuiteArchiveImportApplicationAnalysis,
    namespaces: ReadonlySet<string>
): boolean => {
    const sourceScope = dataset.scopeMapping.sourceScope
    if (sourceScope.kind === 'application') return sourceScope.id === sourceApplicationId

    return sourceGraphForApplication(application).some((source) => {
        if (typeof source.namespace !== 'string' || !namespaces.has(source.namespace)) return false
        if (sourceScope.kind === 'metahub') return source.sourceMetahubId === sourceScope.id
        const owner = asRecord(source.owner)
        return owner?.kind === 'workspace' && owner.id === sourceScope.id
    })
}

const parseJsonlRecords = (bytes: Uint8Array): readonly Record<string, unknown>[] | null => {
    let text: string
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
        return null
    }
    if (text.length === 0) return null

    const lines = text.split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    const records: Record<string, unknown>[] = []
    for (const rawLine of lines) {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
        if (line.length === 0) return null
        let value: unknown
        try {
            value = JSON.parse(line) as unknown
        } catch {
            return null
        }
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
        records.push(value as Record<string, unknown>)
    }
    return records
}

const datasetRecordsMatchTrustedSchema = (input: {
    readonly dataTransfer: SuiteArchiveDataTransferBindingInput
    readonly sourceApplicationId: string
    readonly manifest: SuiteDataTransferManifest
    readonly dataset: SuiteDataTransferManifest['datasets'][number]
    readonly recordSchema: unknown
}): boolean => {
    if (input.dataset.recordCount === 0) return input.dataset.byteCount === 0

    const dataFiles = input.manifest.files.filter((file) => file.datasetKey === input.dataset.datasetKey)
    if (dataFiles.length === 0) return false

    let totalRecords = 0
    let totalBytes = 0
    for (const dataFile of dataFiles) {
        const packageFile = input.dataTransfer.manifest.files.find(
            (file) =>
                file.kind === 'jsonl-dataset' &&
                file.sourceApplicationId === input.sourceApplicationId &&
                file.sourceDataFileId === dataFile.sourceDataFileId &&
                file.datasetKey === input.dataset.datasetKey &&
                file.sourceDatasetId === input.dataset.sourceDatasetId
        )
        if (!packageFile || packageFile.path !== `applications/${input.sourceApplicationId}/${dataFile.path}`) return false

        const bytes = input.dataTransfer.dataFiles.get(packageFile.path)
        if (!bytes || bytes.byteLength !== dataFile.size || createHash('sha256').update(bytes).digest('hex') !== dataFile.sha256)
            return false

        const records = parseJsonlRecords(bytes)
        if (!records || records.length !== dataFile.recordCount) return false
        const validation = validateSuiteDataTransferRecords(records, input.recordSchema)
        if (!validation.valid) return false

        totalRecords += records.length
        totalBytes += bytes.byteLength
    }

    return totalRecords === input.dataset.recordCount && totalBytes === input.dataset.byteCount
}

/** Validates each dataset against the exact trusted product revision bound to its source application. */
export const assessSuiteArchiveDataTransferPolicy = (
    dataTransfer: SuiteArchiveDataTransferBindingInput,
    analysis: SuiteArchiveImportAnalysis,
    productRuntimeAdapterRegistry: Pick<ProductRuntimeAdapterRegistry, 'list' | 'resolveVerifiedArtifactProvenance'> | undefined
): SuiteArchiveDataTransferPolicyAssessment => {
    const decisions: Record<string, unknown>[] = []
    let verifiedDatasets = 0
    let blockedDatasets = 0
    let pendingTargetMappings = 0
    let adapters: readonly ProductRuntimeAdapter[] = []
    try {
        adapters = productRuntimeAdapterRegistry?.list() ?? []
    } catch {
        adapters = []
    }

    for (const [sourceApplicationId, manifest] of [...dataTransfer.dataManifests].sort(([left], [right]) => left.localeCompare(right))) {
        const application = analysis.applications.find((candidate) => candidate.sourceApplicationId === sourceApplicationId)
        const trustedAdapter = application
            ? resolveTrustedDatasetAdapter(application, analysis, adapters, productRuntimeAdapterRegistry)
            : null
        const allowlistCheck = trustedAdapter
            ? validateSuiteDataTransferManifestAllowlist(manifest, trustedAdapter.adapter.manifest.suiteDataTransferAllowlist)
            : { allowed: false, violations: [] }
        const globalViolations = allowlistCheck.violations.some((violation) => violation.datasetKey === undefined)

        for (const dataset of manifest.datasets) {
            const datasetViolations = allowlistCheck.violations
                .filter((violation) => violation.datasetKey === dataset.datasetKey)
                .map(({ code }) => code)
            const scopeBound = Boolean(
                trustedAdapter &&
                    application &&
                    sourceScopeIsBoundToTrustedSource(dataset, sourceApplicationId, application, trustedAdapter.namespaces)
            )
            const allowlistEntry = trustedAdapter?.adapter.manifest.suiteDataTransferAllowlist?.find(
                (entry) => entry.datasetKey === dataset.datasetKey
            )
            const codec = trustedAdapter?.adapter.suiteDataTransferCodecs?.[dataset.datasetKey]
            const codecAvailable =
                Boolean(codec?.storageBinding) &&
                typeof codec?.projectSourceRecord === 'function' &&
                typeof codec.mergeTargetRecord === 'function'
            const payloadValid = Boolean(
                allowlistEntry &&
                    datasetRecordsMatchTrustedSchema({
                        dataTransfer,
                        sourceApplicationId,
                        manifest,
                        dataset,
                        recordSchema: allowlistEntry.recordSchema
                    })
            )
            const allowed = Boolean(
                trustedAdapter && !globalViolations && datasetViolations.length === 0 && scopeBound && codecAvailable && payloadValid
            )
            const needsExplicitTargetMapping =
                dataset.recordCount > 0 &&
                (dataset.scopeMapping.targetScope !== 'mapped-application' ||
                    dataset.recordOwnerFieldMapping?.targetOwnerRole !== 'importing-principal')
            const targetMappingStatus = needsExplicitTargetMapping ? 'pending' : 'not-required'

            if (allowed) verifiedDatasets += 1
            else blockedDatasets += 1
            if (needsExplicitTargetMapping) pendingTargetMappings += 1

            decisions.push({
                sourceApplicationId,
                productId: trustedAdapter?.adapter.manifest.productId ?? null,
                productLock: trustedAdapter?.productLock ?? null,
                policySha256: trustedAdapter
                    ? createHash('sha256').update(stableJson(trustedAdapter.adapter.manifest.suiteDataTransferAllowlist)).digest('hex')
                    : null,
                datasetKey: dataset.datasetKey,
                category: dataset.category,
                schema: dataset.schema,
                sourceScope: dataset.scopeMapping.sourceScope,
                targetScope: dataset.scopeMapping.targetScope,
                targetOwnerRole: dataset.recordOwnerFieldMapping?.targetOwnerRole ?? null,
                recordCount: dataset.recordCount,
                allowed,
                violations: [
                    ...datasetViolations,
                    ...(!scopeBound ? ['source-scope-not-bound'] : []),
                    ...(!codecAvailable ? ['trusted-codec-unavailable'] : []),
                    ...(!payloadValid ? ['record-payload-invalid'] : [])
                ].sort(),
                payloadValid,
                targetMappingStatus
            })
        }
    }

    const blockers: SuiteArchiveImportBlocker[] =
        blockedDatasets > 0
            ? [
                  {
                      code: 'PRODUCT_DATA_TRANSFER_DATASET_POLICY_BLOCKED',
                      message: 'One or more data-transfer datasets are not covered by the exact trusted product adapter policy.'
                  }
              ]
            : []
    const fingerprint = createHash('sha256')
        .update(
            stableJson({
                archiveSha256: analysis.archiveSha256,
                productLocks: [...analysis.manifest.productArtifacts].sort(
                    (left, right) => left.productId.localeCompare(right.productId) || left.revision.localeCompare(right.revision)
                ),
                trustedProductIds: [...analysis.trustedProductIds].sort(),
                decisions: decisions.sort(
                    (left, right) =>
                        String(left.sourceApplicationId).localeCompare(String(right.sourceApplicationId)) ||
                        String(left.datasetKey).localeCompare(String(right.datasetKey))
                )
            })
        )
        .digest('hex')

    return { fingerprint, verifiedDatasets, blockedDatasets, pendingTargetMappings, blockers }
}

/** Binds wrapper manifests to the exact releases parsed from the nested configuration archive. */
export const validateSuiteDataTransferPackageForImport = (
    dataTransfer: SuiteArchiveDataTransferBindingInput,
    configuration: SuiteArchiveImportAnalysis
): readonly SuiteArchiveImportBlocker[] => {
    const configurationReleases = new Map(
        configuration.applications.map(({ sourceApplicationId, sourceKind, bundle, syncSource }) => [
            sourceApplicationId,
            {
                releaseVersion: bundle.releaseVersion,
                sourceKind,
                snapshotHash: syncSource.snapshotHash
            }
        ])
    )
    const binding = validateSuiteDataTransferPackageBindings({
        packageManifest: dataTransfer.manifest,
        dataManifests: dataTransfer.dataManifests,
        configurationReleases
    })

    if (binding.valid) return []
    return [
        {
            code: 'DATA_TRANSFER_CONFIGURATION_BINDING_MISMATCH',
            message: 'A data manifest does not match the application release contained in the configuration archive.'
        }
    ]
}

/** Builds identifier-free, authenticated-scope metadata for archive inspect and preview responses. */
export const createSuiteArchiveDataTransferPreviewSummary = (
    dataTransfer: SuiteArchiveDataTransferBindingInput
): SuiteArchiveDataTransferPreviewSummary => {
    const datasets = [...dataTransfer.dataManifests.values()].flatMap((manifest) => manifest.datasets)
    const categoryTotals = new Map<string, { datasets: number; records: number }>()
    const targetScopes = new Set<string>()
    const ownerRoles = new Map<string, number>()

    for (const dataset of datasets) {
        const category = categoryTotals.get(dataset.category) ?? { datasets: 0, records: 0 }
        category.datasets += 1
        category.records += dataset.recordCount
        categoryTotals.set(dataset.category, category)
        targetScopes.add(dataset.scopeMapping.targetScope)
        if (dataset.recordOwnerFieldMapping) {
            ownerRoles.set(
                dataset.recordOwnerFieldMapping.targetOwnerRole,
                (ownerRoles.get(dataset.recordOwnerFieldMapping.targetOwnerRole) ?? 0) + 1
            )
        }
    }

    return {
        applications: dataTransfer.manifest.totals.applicationCount,
        datasets: datasets.length,
        files: dataTransfer.manifest.totals.dataFileCount,
        records: dataTransfer.manifest.totals.recordCount,
        recordCategories: [...categoryTotals]
            .map(([category, totals]) => ({ category, ...totals }))
            .sort((left, right) => left.category.localeCompare(right.category)),
        targetScopes: [...targetScopes].sort(),
        ownerRoles: [...ownerRoles]
            .map(([role, datasetCount]) => ({ role, datasets: datasetCount }))
            .sort((left, right) => left.role.localeCompare(right.role))
    }
}

/** Rejects mappings the current host writer cannot safely apply. */
export const getSuiteDataTransferApplyBlockers = (
    dataTransfer: SuiteArchiveDataTransferBindingInput
): readonly SuiteArchiveImportBlocker[] => {
    const hasUnsupportedMapping = [...dataTransfer.dataManifests.values()].some((manifest) =>
        manifest.datasets.some(
            (dataset) =>
                dataset.recordCount > 0 &&
                (dataset.scopeMapping.sourceScope.kind !== 'application' ||
                    dataset.scopeMapping.targetScope !== 'mapped-application' ||
                    dataset.recordOwnerFieldMapping?.targetOwnerRole !== 'importing-principal' ||
                    dataset.idRemapping.targetIdFormat !== 'uuidv7' ||
                    dataset.recordReferenceMappings.length > 0)
        )
    )

    return hasUnsupportedMapping
        ? [
              {
                  code: 'DATA_TRANSFER_APPLY_UNAVAILABLE',
                  message: 'This host can inspect the data package but cannot safely apply its records yet.'
              }
          ]
        : []
}
