import { z } from 'zod'
import { LocalizedStringSchema, uuidV7Schema, type VersionedLocalizedContent } from '@universo-react/types'
import apiClient from './apiClient'

const CLEAN_SUITE_TARGET_ID = '00000000-0000-7000-8000-000000000000'
const SHA256_PATTERN = /^[a-f0-9]{64}$/u
const nonNegativeCountSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

const blockerSchema = z.object({ code: z.string() })
const dataTransferSummarySchema = z.object({
    applications: nonNegativeCountSchema,
    datasets: nonNegativeCountSchema,
    files: nonNegativeCountSchema,
    records: nonNegativeCountSchema,
    recordCategories: z.array(z.object({ category: z.string().min(1), datasets: nonNegativeCountSchema, records: nonNegativeCountSchema })),
    targetScopes: z.array(z.string().min(1)),
    ownerRoles: z.array(z.object({ role: z.string().min(1), datasets: nonNegativeCountSchema }))
})

const inspectResponseSchema = z.object({
    status: z.enum(['inspectable', 'blocked']),
    inventory: z.object({
        applications: z.array(
            z.object({
                sourceApplicationId: uuidV7Schema,
                applicationKey: z.string().min(1),
                applicationDisplayName: LocalizedStringSchema.optional(),
                applicationSurface: z.enum(['runtime', 'configuration']),
                sourceKind: z.enum(['application', 'publication'])
            })
        ),
        metahubs: nonNegativeCountSchema,
        files: z.array(
            z.object({
                path: z.string(),
                kind: z.string(),
                mediaType: z.string().optional(),
                size: nonNegativeCountSchema
            })
        ),
        dataTransfer: dataTransferSummarySchema.optional()
    }),
    blockers: z.array(blockerSchema)
})

const previewResponseSchema = z.object({
    status: z.enum(['ready', 'blocked', 'already-installed']),
    previewFingerprint: z.string().regex(SHA256_PATTERN),
    summary: z.object({
        applications: nonNegativeCountSchema,
        runtimeApplications: nonNegativeCountSchema,
        configurationApplications: nonNegativeCountSchema,
        metahubs: nonNegativeCountSchema,
        files: nonNegativeCountSchema,
        ringoProviderLinks: nonNegativeCountSchema,
        selectedApplicationDisplayName: LocalizedStringSchema.optional(),
        destructiveChanges: nonNegativeCountSchema,
        requiresDestructiveConfirmation: z.boolean(),
        dataTransfer: dataTransferSummarySchema.optional()
    }),
    blockers: z.array(blockerSchema)
})

const applyResponseSchema = z.object({
    status: z.enum(['imported', 'already-imported']),
    applications: z.array(
        z.object({
            sourceApplicationId: uuidV7Schema,
            targetApplicationId: uuidV7Schema
        })
    )
})

export interface SuiteArchiveApplyResult {
    status: 'imported' | 'already-imported'
    applicationsImported: number
}

export interface SuiteArchiveApplicationOption {
    /** Kept for preview/apply requests; never render this value in the UI. */
    sourceApplicationId: string
    applicationKey: string
    applicationDisplayName?: VersionedLocalizedContent<string>
    applicationSurface: 'runtime' | 'configuration'
    sourceKind: 'application' | 'publication'
}

export interface SuiteArchiveFileEntry {
    path: string
    kind: string
    mediaType?: string
    size: number
}

export interface SuiteArchiveInspection {
    applications: SuiteArchiveApplicationOption[]
    runtimeApplicationCount: number
    configurationApplicationCount: number
    metahubCount: number
    files: SuiteArchiveFileEntry[]
    dataTransferSummary?: SuiteArchiveDataTransferSummary
    blockerCodes: string[]
}

export interface SuiteArchiveDataTransferSummary {
    applications: number
    datasets: number
    files: number
    records: number
    recordCategories: { category: string; datasets: number; records: number }[]
    targetScopes: string[]
    ownerRoles: { role: string; datasets: number }[]
}

export interface SuiteArchivePreview {
    status: 'ready' | 'blocked' | 'already-installed'
    previewFingerprint: string
    applications: number
    runtimeApplications: number
    configurationApplications: number
    metahubs: number
    files: number
    ringoProviderLinks: number
    selectedApplicationDisplayName?: VersionedLocalizedContent<string>
    dataTransferSummary?: SuiteArchiveDataTransferSummary
    destructiveChanges: number
    requiresDestructiveConfirmation: boolean
    blockerCodes: string[]
}

export const isSuiteArchivePreviewReadyToApply = (preview: SuiteArchivePreview | null, blockerCodes: readonly string[]): boolean =>
    preview?.status === 'ready' && blockerCodes.length === 0 && preview.previewFingerprint.length > 0

export type SuiteArchiveImportErrorKind =
    | 'invalidArchive'
    | 'archiveTooLarge'
    | 'authenticationRequired'
    | 'accessDenied'
    | 'blocked'
    | 'stalePreview'
    | 'destructiveConfirmationRequired'
    | 'alreadyInProgress'
    | 'recoveryRequired'
    | 'network'
    | 'invalidResponse'
    | 'unknown'

export class SuiteArchiveImportApiError extends Error {
    readonly kind: SuiteArchiveImportErrorKind

    constructor(kind: SuiteArchiveImportErrorKind) {
        super(kind)
        this.name = 'SuiteArchiveImportApiError'
        this.kind = kind
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const getResponseDetails = (error: unknown): { status?: number; code?: string } => {
    if (!isRecord(error)) return {}
    if (!isRecord(error.response)) {
        return typeof error.code === 'string' ? { code: error.code } : {}
    }
    const data = error.response.data
    const code = isRecord(data)
        ? typeof data.error === 'string'
            ? data.error
            : typeof data.code === 'string'
            ? data.code
            : undefined
        : undefined
    return {
        ...(typeof error.response.status === 'number' ? { status: error.response.status } : {}),
        ...(code ? { code } : {})
    }
}

const classifyImportError = (error: unknown): SuiteArchiveImportApiError => {
    if (error instanceof SuiteArchiveImportApiError) return error

    const { status, code } = getResponseDetails(error)
    if (status === 401) return new SuiteArchiveImportApiError('authenticationRequired')
    if (status === 403) return new SuiteArchiveImportApiError('accessDenied')
    if (status === 413 || code === 'ARCHIVE_TOO_LARGE' || code === 'SUITE_ARCHIVE_SIZE_LIMIT_EXCEEDED') {
        return new SuiteArchiveImportApiError('archiveTooLarge')
    }
    if (status === 415 || code === 'APPLICATION_ZIP_REQUIRED' || code === 'ARCHIVE_BODY_REQUIRED') {
        return new SuiteArchiveImportApiError('invalidArchive')
    }
    if (code === 'ERR_NETWORK' || code === 'ECONNABORTED' || code === 'ETIMEDOUT') {
        return new SuiteArchiveImportApiError('network')
    }

    switch (code) {
        case 'SUITE_ARCHIVE_IMPORT_BLOCKED':
            return new SuiteArchiveImportApiError('blocked')
        case 'SUITE_ARCHIVE_PREVIEW_STALE':
            return new SuiteArchiveImportApiError('stalePreview')
        case 'DESTRUCTIVE_IMPORT_CONFIRMATION_REQUIRED':
            return new SuiteArchiveImportApiError('destructiveConfirmationRequired')
        case 'SUITE_ARCHIVE_IMPORT_ALREADY_IN_PROGRESS':
        case 'APPLICATION_SYNC_ALREADY_IN_PROGRESS':
            return new SuiteArchiveImportApiError('alreadyInProgress')
        case 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED':
        case 'SUITE_ARCHIVE_IMPORT_STATE_UNVERIFIED':
        case 'SUITE_ARCHIVE_IMPORT_ACTIVATION_UNVERIFIED':
        case 'SUITE_ARCHIVE_IMPORT_RECEIPTS_INCOMPLETE':
        case 'IMPORT_COMPLETION_RECEIPT_NOT_PERSISTED':
        case 'SUITE_ARCHIVE_APPLICATION_SYNC_FAILED':
            return new SuiteArchiveImportApiError('recoveryRequired')
        case 'INVALID_SUITE_ARCHIVE_IMPORT_REQUEST':
        case 'INVALID_SUITE_ARCHIVE_MANIFEST':
        case 'INVALID_ARCHIVE_JSON':
        case 'ARCHIVE_HAS_NO_APPLICATIONS':
        case 'NESTED_ARCHIVE_UNSUPPORTED':
            return new SuiteArchiveImportApiError('invalidArchive')
        default:
            break
    }

    if (status === 409) return new SuiteArchiveImportApiError('stalePreview')
    if (isRecord(error) && error.isAxiosError === true && status === undefined) return new SuiteArchiveImportApiError('network')
    return new SuiteArchiveImportApiError('unknown')
}

const requestArchive = async (file: File, params: Record<string, string>): Promise<unknown> => {
    try {
        const response = await apiClient.post<unknown>(`/applications/suite-archive/import/${CLEAN_SUITE_TARGET_ID}`, file, {
            params,
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/zip'
            }
        })
        return response.data
    } catch (error) {
        throw classifyImportError(error)
    }
}

function parseResponse<T>(schema: z.ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value)
    if (!result.success) throw new SuiteArchiveImportApiError('invalidResponse')
    return result.data
}

export const inspectSuiteArchive = async (file: File): Promise<SuiteArchiveInspection> => {
    const response = parseResponse(inspectResponseSchema, await requestArchive(file, { mode: 'inspect' }))
    const runtimeApplicationCount = response.inventory.applications.filter(
        ({ applicationSurface }) => applicationSurface === 'runtime'
    ).length
    return {
        applications: response.inventory.applications,
        runtimeApplicationCount,
        configurationApplicationCount: response.inventory.applications.length - runtimeApplicationCount,
        metahubCount: response.inventory.metahubs,
        files: response.inventory.files,
        ...(response.inventory.dataTransfer ? { dataTransferSummary: response.inventory.dataTransfer } : {}),
        blockerCodes: response.blockers.map(({ code }) => code)
    }
}

export const previewSuiteArchive = async (file: File, sourceApplicationId: string): Promise<SuiteArchivePreview> => {
    const sourceId = uuidV7Schema.safeParse(sourceApplicationId)
    if (!sourceId.success) throw new SuiteArchiveImportApiError('invalidResponse')

    const response = parseResponse(
        previewResponseSchema,
        await requestArchive(file, { mode: 'preview', sourceApplicationId: sourceId.data })
    )
    return {
        status: response.status,
        previewFingerprint: response.previewFingerprint,
        applications: response.summary.applications,
        runtimeApplications: response.summary.runtimeApplications,
        configurationApplications: response.summary.configurationApplications,
        metahubs: response.summary.metahubs,
        files: response.summary.files,
        ringoProviderLinks: response.summary.ringoProviderLinks,
        ...(response.summary.selectedApplicationDisplayName
            ? { selectedApplicationDisplayName: response.summary.selectedApplicationDisplayName }
            : {}),
        ...(response.summary.dataTransfer ? { dataTransferSummary: response.summary.dataTransfer } : {}),
        destructiveChanges: response.summary.destructiveChanges,
        requiresDestructiveConfirmation: response.summary.requiresDestructiveConfirmation,
        blockerCodes: response.blockers.map(({ code }) => code)
    }
}

export const applySuiteArchive = async (
    file: File,
    sourceApplicationId: string,
    previewFingerprint: string,
    confirmDestructive: boolean,
    expectedApplicationCount: number
): Promise<SuiteArchiveApplyResult> => {
    const sourceId = uuidV7Schema.safeParse(sourceApplicationId)
    const fingerprint = z.string().regex(SHA256_PATTERN).safeParse(previewFingerprint)
    const applicationCount = nonNegativeCountSchema.safeParse(expectedApplicationCount)
    if (!sourceId.success || !fingerprint.success || !applicationCount.success || applicationCount.data === 0) {
        throw new SuiteArchiveImportApiError('invalidResponse')
    }

    const params: Record<string, string> = {
        mode: 'apply',
        sourceApplicationId: sourceId.data,
        previewFingerprint: fingerprint.data,
        confirmImport: 'true'
    }
    if (confirmDestructive) params.confirmDestructive = 'true'

    const response = parseResponse(applyResponseSchema, await requestArchive(file, params))
    if (response.applications.length !== applicationCount.data) throw new SuiteArchiveImportApiError('invalidResponse')
    return { status: response.status, applicationsImported: response.applications.length }
}

export const getSuiteArchiveImportErrorTranslationKey = (error: unknown): string =>
    `suiteArchiveImport.errors.${classifyImportError(error).kind}`

export const getSuiteArchiveBlockerTranslationKey = (code: string): string => {
    if (code === 'DATA_TRANSFER_APPLY_UNAVAILABLE') return 'suiteArchiveImport.dataTransfer.applyUnavailable'
    if (code === 'DATA_TRANSFER_CONFIGURATION_BINDING_MISMATCH') return 'suiteArchiveImport.blockers.applicationSource'
    if (code.startsWith('TARGET_APPLICATION_') || code.startsWith('MULTI_APPLICATION_')) {
        return 'suiteArchiveImport.blockers.target'
    }
    if (code.startsWith('METAHUB_') || code.startsWith('PUBLICATION_')) {
        return 'suiteArchiveImport.blockers.metahub'
    }
    if (code.startsWith('PRODUCT_') || code.startsWith('PACKAGE_')) {
        return 'suiteArchiveImport.blockers.trustedComponents'
    }
    if (code.includes('FILE') || code.startsWith('ARCHIVE_') || code.startsWith('INVALID_') || code.includes('ZIP')) {
        return 'suiteArchiveImport.blockers.archiveIntegrity'
    }
    if (code.includes('DESTRUCTIVE')) return 'suiteArchiveImport.blockers.destructive'
    if (code.includes('SOURCE') || code.includes('DEPENDENCY') || code.includes('APPLICATION_')) {
        return 'suiteArchiveImport.blockers.applicationSource'
    }
    return 'suiteArchiveImport.blockers.generic'
}
