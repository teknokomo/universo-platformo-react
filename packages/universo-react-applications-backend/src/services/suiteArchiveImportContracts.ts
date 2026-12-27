import type { SuiteArchiveManifest } from '@teknokomo/platformo-react-contracts/archive'
import type { VersionedLocalizedContent } from '@universo-react/types'
import type { ApplicationSchemaSyncSource } from '../routes/sync/syncTypes'
import type { ApplicationReleaseBundle } from './applicationReleaseBundle'
import type { SuiteArchiveImportBlocker } from './suiteArchiveImportSchema'

export type JsonRecord = Record<string, unknown>

export class SuiteArchiveImportValidationError extends Error {
    public constructor(public readonly statusCode: 400 | 413 | 422, public readonly code: string) {
        super(code)
        this.name = 'SuiteArchiveImportValidationError'
    }
}

export interface SuiteArchiveImportApplicationAnalysis {
    readonly sourceApplicationId: string
    readonly applicationKey: string
    readonly sourceKind: 'application' | 'publication'
    readonly bundle: ApplicationReleaseBundle
    readonly syncSource: ApplicationSchemaSyncSource
}

export interface SuiteArchiveImportMetahubSnapshot {
    readonly sourceLock: Readonly<Record<string, unknown>>
    readonly snapshot: Readonly<Record<string, unknown>>
    readonly restoreSnapshot?: Readonly<Record<string, unknown>>
    readonly sourceDisplayName?: VersionedLocalizedContent<string>
}

export interface SuiteArchiveMetahubRestoreIdMappings {
    readonly entityIds: Readonly<Record<string, string>>
    readonly playCanvasProjectIds: Readonly<Record<string, string>>
    readonly playCanvasSceneIds: Readonly<Record<string, string>>
    readonly runtimeManifestChecksums: Readonly<Record<string, string>>
}

export interface SuiteArchiveMetahubRestoreIdMap {
    readonly metahubIds: Readonly<Record<string, string>>
    readonly publicationIds: Readonly<Record<string, string>>
    readonly publicationVersionIds: Readonly<Record<string, string>>
    readonly sources: Readonly<
        Record<
            string,
            {
                readonly metahubId: string
                readonly publicationId: string
                readonly publicationVersionId: string
                readonly snapshotHash: string
                readonly restoreMappings: SuiteArchiveMetahubRestoreIdMappings
            }
        >
    >
}

export type SuiteArchiveMetahubRestoreJournalEntry =
    | {
          readonly sourceId: string
          readonly sourcePublicationId: string
          readonly sourcePublicationVersionId: string
          readonly targetMetahubId: string
          readonly state: 'started'
      }
    | {
          readonly sourceId: string
          readonly sourcePublicationId: string
          readonly sourcePublicationVersionId: string
          readonly targetMetahubId: string
          readonly state: 'complete'
          readonly target: {
              readonly metahubId: string
              readonly publicationId: string
              readonly publicationVersionId: string
              readonly snapshotHash: string
              readonly restoreMappings: SuiteArchiveMetahubRestoreIdMappings
          }
      }

export interface SuiteArchiveMetahubRestoreResult {
    readonly idMap: SuiteArchiveMetahubRestoreIdMap
    readonly publisherAuthenticity: 'unverified'
    rollback(): Promise<void>
}

export type SuiteArchiveMetahubRestoreHost = (input: {
    request: unknown
    userId: string
    nodes: readonly SuiteArchiveImportMetahubSnapshot[]
    mode?: 'restore' | 'verify'
    idMap?: SuiteArchiveMetahubRestoreIdMap
    journal?: readonly SuiteArchiveMetahubRestoreJournalEntry[]
    onJournalChange?: (journal: readonly SuiteArchiveMetahubRestoreJournalEntry[]) => Promise<void>
}) => Promise<SuiteArchiveMetahubRestoreResult>

export interface SuiteArchiveImportAnalysis {
    readonly archiveSha256: string
    /** Product IDs whose archive locks match both host trust storage and verifier-issued adapter provenance. */
    readonly trustedProductIds: readonly string[]
    readonly operationSourceApplicationId: string
    readonly manifest: SuiteArchiveManifest
    readonly selectedApplication: SuiteArchiveImportApplicationAnalysis
    readonly applications: readonly SuiteArchiveImportApplicationAnalysis[]
    readonly metahubs: readonly SuiteArchiveImportMetahubSnapshot[]
    readonly applicationCount: number
    readonly metahubCount: number
    readonly fileCount: number
    readonly selectedFileCount: number
    readonly includedClasses: readonly string[]
    readonly excludedCategories: readonly { category: string; state: string; itemCount: number }[]
    readonly blockers: readonly SuiteArchiveImportBlocker[]
}
