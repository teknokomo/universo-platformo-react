import { activeAppRowCondition, generateUuidV7, type DbExecutor, type SqlQueryable } from '@universo-react/utils'
import { generateSchemaName, isValidSchemaName } from '@universo-react/schema-ddl'
import { uuidV7Schema, type VersionedLocalizedContent } from '@universo-react/types'
import { buildLocalizedContent, sanitizeLocalizedInput } from '@universo-react/utils/vlc'
import { recordApplicationControlAudit } from './applicationControlAuditStore'
import { findApplicationCopySource, type ApplicationCopySourceRecord } from './applicationsStore'
import { RINGO_CONTRACT_VERSION } from './ringoStore'
import type { SuiteArchiveMetahubRestoreIdMap, SuiteArchiveMetahubRestoreJournalEntry } from '../services/suiteArchiveImportService'

const STAGING_KEY = 'suiteArchiveImportStaging'
const RECEIPT_KEY = 'suiteArchiveImport'
const SHA256_PATTERN = /^[a-f0-9]{64}$/u

export const resolveSuiteArchiveTargetApplicationName = (
    applicationKey: string,
    applicationDisplayName?: VersionedLocalizedContent<string>
): VersionedLocalizedContent<string> => {
    const localizedName = applicationDisplayName
        ? Object.fromEntries(
              Object.entries(applicationDisplayName.locales).map(([locale, entry]) => [
                  locale,
                  typeof entry.content === 'string' ? entry.content.trim().slice(0, 255) : ''
              ])
          )
        : { en: applicationKey.trim().slice(0, 255) }
    const safeName = sanitizeLocalizedInput(localizedName)
    const name = buildLocalizedContent(safeName, applicationDisplayName?._primary, 'en')
    if (!name) throw new Error('Application display name cannot be used as a localized application name')
    return name
}

export interface SuiteArchiveImportTargetRequest {
    readonly sourceApplicationId: string
    readonly applicationKey: string
    readonly applicationDisplayName?: ApplicationCopySourceRecord['name']
}

export const applicationRuntimeSchemaExists = async (executor: DbExecutor, schemaName: string): Promise<boolean> => {
    const rows = await executor.query<{ schemaExists: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = $1) AS "schemaExists"',
        [schemaName]
    )
    return rows[0]?.schemaExists === true
}

export interface SuiteArchiveImportTarget {
    readonly sourceApplicationId: string
    readonly application: ApplicationCopySourceRecord
    readonly createdByThisImport: boolean
    readonly stagedByThisImport: boolean
}

export interface SuiteArchiveImportApplicationLink {
    readonly consumerApplicationId: string
    readonly providerApplicationId: string
    readonly capability: 'messaging.conversations'
    readonly contractVersion: typeof RINGO_CONTRACT_VERSION
}

export type SuiteArchiveMetahubRestoreCheckpoint =
    | { readonly state: 'restore'; readonly journal: readonly SuiteArchiveMetahubRestoreJournalEntry[] }
    | { readonly state: 'reuse'; readonly idMap: SuiteArchiveMetahubRestoreIdMap }

interface SuiteArchiveMetahubRestoreSource {
    readonly sourceId: string
    readonly sourcePublicationId: string
    readonly sourcePublicationVersionId: string
}

type RestoreJournalEntry = SuiteArchiveMetahubRestoreJournalEntry & SuiteArchiveMetahubRestoreSource
type RestoreTarget = SuiteArchiveMetahubRestoreIdMap['sources'][string]

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const isUuidV7 = (value: unknown): value is string => typeof value === 'string' && uuidV7Schema.safeParse(value).success

const parseIdMapping = (value: unknown): Readonly<Record<string, string>> | null => {
    const mapping = asRecord(value)
    if (!mapping) return null
    const parsed: Record<string, string> = {}
    const seenTargets = new Set<string>()
    for (const [sourceId, targetId] of Object.entries(mapping)) {
        if (!isUuidV7(sourceId) || !isUuidV7(targetId) || seenTargets.has(targetId)) return null
        parsed[sourceId] = targetId
        seenTargets.add(targetId)
    }
    return parsed
}

const parseChecksumMapping = (value: unknown): Readonly<Record<string, string>> | null => {
    const mapping = asRecord(value)
    if (!mapping) return null
    const parsed: Record<string, string> = {}
    for (const [sourceChecksum, targetChecksum] of Object.entries(mapping)) {
        if (!SHA256_PATTERN.test(sourceChecksum) || typeof targetChecksum !== 'string' || !SHA256_PATTERN.test(targetChecksum)) {
            return null
        }
        parsed[sourceChecksum] = targetChecksum
    }
    return parsed
}

const parseRestoreMappings = (value: unknown): SuiteArchiveMetahubRestoreIdMap['sources'][string]['restoreMappings'] | null => {
    const record = asRecord(value)
    if (!record || !exactKeys(record, ['entityIds', 'playCanvasProjectIds', 'playCanvasSceneIds', 'runtimeManifestChecksums'])) {
        return null
    }
    const entityIds = parseIdMapping(record.entityIds)
    const playCanvasProjectIds = parseIdMapping(record.playCanvasProjectIds)
    const playCanvasSceneIds = parseIdMapping(record.playCanvasSceneIds)
    const runtimeManifestChecksums = parseChecksumMapping(record.runtimeManifestChecksums)
    if (!entityIds || !playCanvasProjectIds || !playCanvasSceneIds || !runtimeManifestChecksums) return null
    return { entityIds, playCanvasProjectIds, playCanvasSceneIds, runtimeManifestChecksums }
}

const parseRestoreSources = (value: unknown): readonly SuiteArchiveMetahubRestoreSource[] | null => {
    if (!Array.isArray(value) || value.length > 1_000) return null
    const seenSourceIds = new Set<string>()
    const seenPublicationIds = new Set<string>()
    const seenPublicationVersionIds = new Set<string>()
    const sources: SuiteArchiveMetahubRestoreSource[] = []
    for (const candidate of value) {
        const source = asRecord(candidate)
        if (
            !source ||
            !exactKeys(source, ['sourceId', 'sourcePublicationId', 'sourcePublicationVersionId']) ||
            !isUuidV7(source.sourceId) ||
            !isUuidV7(source.sourcePublicationId) ||
            !isUuidV7(source.sourcePublicationVersionId) ||
            seenSourceIds.has(source.sourceId) ||
            seenPublicationIds.has(source.sourcePublicationId) ||
            seenPublicationVersionIds.has(source.sourcePublicationVersionId)
        ) {
            return null
        }
        seenSourceIds.add(source.sourceId)
        seenPublicationIds.add(source.sourcePublicationId)
        seenPublicationVersionIds.add(source.sourcePublicationVersionId)
        sources.push({
            sourceId: source.sourceId,
            sourcePublicationId: source.sourcePublicationId,
            sourcePublicationVersionId: source.sourcePublicationVersionId
        })
    }
    return sources
}

const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
    const actualKeys = Object.keys(value)
    return actualKeys.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
}

const getJournalSources = (value: unknown): readonly SuiteArchiveMetahubRestoreSource[] | null => {
    if (!Array.isArray(value)) return null
    const sources: unknown[] = []
    for (const entry of value) {
        const record = asRecord(entry)
        if (!record) return null
        sources.push({
            sourceId: record.sourceId,
            sourcePublicationId: record.sourcePublicationId,
            sourcePublicationVersionId: record.sourcePublicationVersionId
        })
    }
    return parseRestoreSources(sources)
}

const parseRestoreJournal = (
    value: unknown,
    expectedSources: readonly SuiteArchiveMetahubRestoreSource[]
): readonly RestoreJournalEntry[] | null => {
    if (!Array.isArray(value) || value.length !== expectedSources.length) return null
    const expectedSourceById = new Map(expectedSources.map((source) => [source.sourceId, source]))
    const seenSourceIds = new Set<string>()
    const seenTargetMetahubIds = new Set<string>()
    const seenTargetPublicationIds = new Set<string>()
    const seenTargetPublicationVersionIds = new Set<string>()
    const journal: RestoreJournalEntry[] = []

    for (const candidate of value) {
        const entry = asRecord(candidate)
        const expectedSource = entry && isUuidV7(entry.sourceId) ? expectedSourceById.get(entry.sourceId) : null
        if (
            !entry ||
            !isUuidV7(entry.sourceId) ||
            !expectedSource ||
            entry.sourcePublicationId !== expectedSource.sourcePublicationId ||
            entry.sourcePublicationVersionId !== expectedSource.sourcePublicationVersionId ||
            seenSourceIds.has(entry.sourceId) ||
            !isUuidV7(entry.targetMetahubId) ||
            seenTargetMetahubIds.has(entry.targetMetahubId)
        ) {
            return null
        }
        seenSourceIds.add(entry.sourceId)
        seenTargetMetahubIds.add(entry.targetMetahubId)

        if (entry.state === 'started') {
            if (!exactKeys(entry, ['sourceId', 'sourcePublicationId', 'sourcePublicationVersionId', 'targetMetahubId', 'state'])) {
                return null
            }
            journal.push({
                sourceId: entry.sourceId,
                sourcePublicationId: entry.sourcePublicationId,
                sourcePublicationVersionId: entry.sourcePublicationVersionId,
                targetMetahubId: entry.targetMetahubId,
                state: 'started'
            })
            continue
        }
        if (
            entry.state !== 'complete' ||
            !exactKeys(entry, ['sourceId', 'sourcePublicationId', 'sourcePublicationVersionId', 'targetMetahubId', 'state', 'target'])
        ) {
            return null
        }

        const target = asRecord(entry.target)
        if (
            !target ||
            !exactKeys(target, ['metahubId', 'publicationId', 'publicationVersionId', 'snapshotHash', 'restoreMappings']) ||
            target.metahubId !== entry.targetMetahubId ||
            !isUuidV7(target.metahubId) ||
            !isUuidV7(target.publicationId) ||
            !isUuidV7(target.publicationVersionId) ||
            seenTargetPublicationIds.has(target.publicationId) ||
            seenTargetPublicationVersionIds.has(target.publicationVersionId) ||
            typeof target.snapshotHash !== 'string' ||
            !SHA256_PATTERN.test(target.snapshotHash)
        ) {
            return null
        }
        const restoreMappings = parseRestoreMappings(target.restoreMappings)
        if (!restoreMappings) return null
        seenTargetPublicationIds.add(target.publicationId)
        seenTargetPublicationVersionIds.add(target.publicationVersionId)
        journal.push({
            sourceId: entry.sourceId,
            sourcePublicationId: entry.sourcePublicationId,
            sourcePublicationVersionId: entry.sourcePublicationVersionId,
            targetMetahubId: entry.targetMetahubId,
            state: 'complete',
            target: {
                metahubId: target.metahubId,
                publicationId: target.publicationId,
                publicationVersionId: target.publicationVersionId,
                snapshotHash: target.snapshotHash,
                restoreMappings
            }
        })
    }

    return seenSourceIds.size === expectedSources.length ? journal : null
}

const sameStringRecord = (left: Readonly<Record<string, string>>, right: Readonly<Record<string, string>>): boolean => {
    const leftKeys = Object.keys(left).sort()
    const rightKeys = Object.keys(right).sort()
    return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key])
}

const sameRestoreMappings = (left: RestoreTarget['restoreMappings'], right: RestoreTarget['restoreMappings']): boolean =>
    sameStringRecord(left.entityIds, right.entityIds) &&
    sameStringRecord(left.playCanvasProjectIds, right.playCanvasProjectIds) &&
    sameStringRecord(left.playCanvasSceneIds, right.playCanvasSceneIds) &&
    sameStringRecord(left.runtimeManifestChecksums, right.runtimeManifestChecksums)

const sameJournalTarget = (left: RestoreTarget | undefined, right: RestoreTarget | undefined): boolean =>
    left !== undefined &&
    right !== undefined &&
    left?.metahubId === right?.metahubId &&
    left?.publicationId === right?.publicationId &&
    left?.publicationVersionId === right?.publicationVersionId &&
    left?.snapshotHash === right?.snapshotHash &&
    sameRestoreMappings(left.restoreMappings, right.restoreMappings)

const journalMatchesIdMap = (
    journal: readonly SuiteArchiveMetahubRestoreJournalEntry[],
    value: unknown
): value is SuiteArchiveMetahubRestoreIdMap => {
    if (journal.some((entry) => entry.state !== 'complete')) return false
    const idMap = asRecord(value)
    const metahubIds = asRecord(idMap?.metahubIds)
    const publicationIds = asRecord(idMap?.publicationIds)
    const publicationVersionIds = asRecord(idMap?.publicationVersionIds)
    const sources = asRecord(idMap?.sources)
    if (!metahubIds || !publicationIds || !publicationVersionIds || !sources) return false

    const expectedMetahubIds = [...new Set(journal.map(({ sourceId }) => sourceId))].sort()
    const expectedPublicationIds = [...new Set(journal.map(({ sourcePublicationId }) => sourcePublicationId))].sort()
    const expectedPublicationVersionIds = [...new Set(journal.map(({ sourcePublicationVersionId }) => sourcePublicationVersionId))].sort()
    if (
        !exactKeys(metahubIds, expectedMetahubIds) ||
        !exactKeys(publicationIds, expectedPublicationIds) ||
        !exactKeys(publicationVersionIds, expectedPublicationVersionIds) ||
        !exactKeys(sources, expectedMetahubIds)
    ) {
        return false
    }

    return journal.every((entry) => {
        if (entry.state !== 'complete' || !entry.target) return false
        const source = asRecord(sources[entry.sourceId])
        const sourceRestoreMappings = source ? parseRestoreMappings(source.restoreMappings) : null
        return (
            metahubIds[entry.sourceId] === entry.targetMetahubId &&
            publicationIds[entry.sourcePublicationId] === entry.target.publicationId &&
            publicationVersionIds[entry.sourcePublicationVersionId] === entry.target.publicationVersionId &&
            source !== null &&
            exactKeys(source, ['metahubId', 'publicationId', 'publicationVersionId', 'snapshotHash', 'restoreMappings']) &&
            source.metahubId === entry.target.metahubId &&
            source.publicationId === entry.target.publicationId &&
            source.publicationVersionId === entry.target.publicationVersionId &&
            source.snapshotHash === entry.target.snapshotHash &&
            sourceRestoreMappings !== null &&
            sameRestoreMappings(sourceRestoreMappings, entry.target.restoreMappings)
        )
    })
}

function failRecovery(recoveryState: string): never {
    const error = new Error('SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED') as Error & {
        code?: string
        statusCode?: number
        recoveryState?: string
    }
    error.code = 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED'
    error.statusCode = 409
    error.recoveryState = recoveryState
    throw error
}

const hasImportIdentity = (
    value: Record<string, unknown> | null,
    input: { operationId: string; archiveSha256: string; sourceApplicationId: string }
): boolean =>
    value?.operationId === input.operationId &&
    value.archiveSha256 === input.archiveSha256 &&
    value.sourceApplicationId === input.sourceApplicationId

/** Locks the authorized suite anchor and either returns its durable mapping or records restore intent. */
export const prepareSuiteArchiveMetahubRestore = async (
    executor: DbExecutor,
    input: {
        userId: string
        operationId: string
        archiveSha256: string
        sourceApplicationId: string
        targetApplicationId: string
        sources: readonly SuiteArchiveMetahubRestoreSource[]
    }
): Promise<SuiteArchiveMetahubRestoreCheckpoint> => {
    const expectedSources = parseRestoreSources(input.sources)
    if (!expectedSources) failRecovery('metahub-source-identities-invalid')
    const validatedSources = expectedSources as readonly SuiteArchiveMetahubRestoreSource[]
    return executor.transaction(async (tx) => {
        const rows = await tx.query<{ settings: unknown; installedReleaseMetadata: unknown }>(
            `SELECT application.settings, application.installed_release_metadata AS "installedReleaseMetadata"
             FROM applications.obj_applications AS application
             WHERE application.id = $1
               AND ${activeAppRowCondition('application')}
               AND EXISTS (
                   SELECT 1
                   FROM applications.rel_application_users AS membership
                   WHERE membership.application_id = application.id
                     AND membership.user_id = $2
                     AND membership.role IN ('owner', 'admin')
                     AND ${activeAppRowCondition('membership')}
               )
             FOR UPDATE OF application`,
            [input.targetApplicationId, input.userId]
        )
        const application = rows[0]
        const marker = asRecord(asRecord(application?.settings)?.[STAGING_KEY])
        const receipt = asRecord(asRecord(application?.installedReleaseMetadata)?.[RECEIPT_KEY])
        const markerMatches = hasImportIdentity(marker, input)
        const receiptMatches = hasImportIdentity(receipt, input)
        if (!application || (!markerMatches && !receiptMatches)) failRecovery('metahub-operation-mapping-missing')

        const restoreState = asRecord(marker?.metahubRestore)
        const stagedMap = restoreState?.state === 'complete' ? asRecord(restoreState.idMap) : null
        const receiptMap = receiptMatches ? asRecord(receipt?.metahubSourceMappings) : null
        if (restoreState?.state === 'complete' && !stagedMap) failRecovery('metahub-mapping-checkpoint-invalid')
        if (restoreState?.state === 'complete') {
            const completedJournal = parseRestoreJournal(restoreState.journal, validatedSources)
            if (!completedJournal || !journalMatchesIdMap(completedJournal, stagedMap)) {
                failRecovery('metahub-mapping-checkpoint-invalid')
            }
        }
        if (stagedMap && receiptMap && JSON.stringify(stagedMap) !== JSON.stringify(receiptMap)) {
            failRecovery('metahub-mapping-checkpoints-disagree')
        }
        if (restoreState?.state === 'started') {
            const journal = parseRestoreJournal(restoreState.journal, validatedSources)
            if (!journal) failRecovery('metahub-restore-journal-invalid')
            return { state: 'restore', journal }
        }
        const durableMap = stagedMap ?? receiptMap
        if (durableMap) return { state: 'reuse', idMap: durableMap as unknown as SuiteArchiveMetahubRestoreIdMap }
        if (receiptMatches) failRecovery('metahub-mapping-receipt-missing')
        if (!markerMatches) failRecovery('metahub-staging-marker-missing')

        const journal: RestoreJournalEntry[] = []
        const targetMetahubIds = new Set<string>()
        for (const source of expectedSources) {
            const targetMetahubId = generateUuidV7()
            if (!isUuidV7(targetMetahubId) || targetMetahubIds.has(targetMetahubId)) {
                failRecovery('metahub-restore-target-id-generation-invalid')
            }
            targetMetahubIds.add(targetMetahubId)
            journal.push({ ...source, targetMetahubId, state: 'started' })
        }

        const updated = await tx.query<{ id: string }>(
            `UPDATE applications.obj_applications AS application
             SET settings = jsonb_set(
                 COALESCE(application.settings, '{}'::jsonb),
                 '{${STAGING_KEY}}',
                 COALESCE(application.settings->'${STAGING_KEY}', '{}'::jsonb) || jsonb_build_object('metahubRestore', $6::jsonb),
                 false
             ),
                 _upl_updated_by = $2,
                 _upl_updated_at = NOW(),
                 _upl_version = COALESCE(application._upl_version, 1) + 1
             WHERE application.id = $1
               AND ${activeAppRowCondition('application')}
               AND application.settings->'${STAGING_KEY}'->>'operationId' = $3
               AND application.settings->'${STAGING_KEY}'->>'archiveSha256' = $4
               AND application.settings->'${STAGING_KEY}'->>'sourceApplicationId' = $5
               AND EXISTS (
                   SELECT 1
                   FROM applications.rel_application_users AS membership
                   WHERE membership.application_id = application.id
                     AND membership.user_id = $2
                     AND membership.role IN ('owner', 'admin')
                     AND ${activeAppRowCondition('membership')}
               )
             RETURNING application.id`,
            [
                input.targetApplicationId,
                input.userId,
                input.operationId,
                input.archiveSha256,
                input.sourceApplicationId,
                JSON.stringify({ state: 'started', journal })
            ]
        )
        if (updated[0]?.id !== input.targetApplicationId) failRecovery('metahub-restore-start-checkpoint-write-failed')
        return { state: 'restore', journal }
    })
}

/** Persists the full per-metahub journal after each restore-host progress change. */
export const checkpointSuiteArchiveMetahubRestore = async (
    executor: DbExecutor,
    input: {
        userId: string
        operationId: string
        archiveSha256: string
        sourceApplicationId: string
        targetApplicationId: string
        journal: readonly SuiteArchiveMetahubRestoreJournalEntry[]
    }
): Promise<void> => {
    await executor.transaction(async (tx) => {
        const rows = await tx.query<{ settings: unknown }>(
            `SELECT application.settings
             FROM applications.obj_applications AS application
             WHERE application.id = $1
               AND ${activeAppRowCondition('application')}
               AND application.settings->'${STAGING_KEY}'->>'operationId' = $3
               AND application.settings->'${STAGING_KEY}'->>'archiveSha256' = $4
               AND application.settings->'${STAGING_KEY}'->>'sourceApplicationId' = $5
               AND EXISTS (
                   SELECT 1
                   FROM applications.rel_application_users AS membership
                   WHERE membership.application_id = application.id
                     AND membership.user_id = $2
                     AND membership.role IN ('owner', 'admin')
                     AND ${activeAppRowCondition('membership')}
               )
             FOR UPDATE OF application`,
            [input.targetApplicationId, input.userId, input.operationId, input.archiveSha256, input.sourceApplicationId]
        )
        const marker = asRecord(asRecord(rows[0]?.settings)?.[STAGING_KEY])
        const restoreState = asRecord(marker?.metahubRestore)
        if (!marker || !restoreState || restoreState.state !== 'started') failRecovery('metahub-restore-start-checkpoint-missing')

        const expectedSources = getJournalSources(restoreState.journal)
        if (!expectedSources) failRecovery('metahub-restore-journal-invalid')
        const validatedSources = expectedSources as readonly SuiteArchiveMetahubRestoreSource[]
        const persistedJournal = parseRestoreJournal(restoreState.journal, validatedSources)
        const journal = parseRestoreJournal(input.journal, validatedSources)
        if (!persistedJournal || !journal) failRecovery('metahub-restore-journal-invalid')

        const validatedPersistedJournal = persistedJournal as readonly RestoreJournalEntry[]
        const validatedJournal = journal as readonly RestoreJournalEntry[]
        const nextJournalBySourceId = new Map(validatedJournal.map((entry) => [entry.sourceId, entry]))
        const checkpointIsValid = validatedPersistedJournal.every((previous) => {
            const next = nextJournalBySourceId.get(previous.sourceId)
            if (
                !next ||
                next.sourcePublicationId !== previous.sourcePublicationId ||
                next.sourcePublicationVersionId !== previous.sourcePublicationVersionId
            ) {
                return false
            }
            if (previous.state === 'complete') {
                return (
                    next.targetMetahubId === previous.targetMetahubId &&
                    (next.state === 'started' || (next.state === 'complete' && sameJournalTarget(previous.target, next.target)))
                )
            }
            if (next.state === 'complete') return next.targetMetahubId === previous.targetMetahubId
            return true
        })
        if (!checkpointIsValid) failRecovery('metahub-restore-journal-mismatch')

        const updated = await tx.query<{ id: string }>(
            `UPDATE applications.obj_applications AS application
             SET settings = jsonb_set(
                 COALESCE(application.settings, '{}'::jsonb),
                 '{${STAGING_KEY}}',
                 COALESCE(application.settings->'${STAGING_KEY}', '{}'::jsonb) || jsonb_build_object('metahubRestore', $6::jsonb),
                 false
             ),
                 _upl_updated_by = $2,
                 _upl_updated_at = NOW(),
                 _upl_version = COALESCE(application._upl_version, 1) + 1
             WHERE application.id = $1
               AND ${activeAppRowCondition('application')}
               AND application.settings->'${STAGING_KEY}'->>'operationId' = $3
               AND application.settings->'${STAGING_KEY}'->>'archiveSha256' = $4
               AND application.settings->'${STAGING_KEY}'->>'sourceApplicationId' = $5
               AND EXISTS (
                   SELECT 1
                   FROM applications.rel_application_users AS membership
                   WHERE membership.application_id = application.id
                     AND membership.user_id = $2
                     AND membership.role IN ('owner', 'admin')
                     AND ${activeAppRowCondition('membership')}
               )
             RETURNING application.id`,
            [
                input.targetApplicationId,
                input.userId,
                input.operationId,
                input.archiveSha256,
                input.sourceApplicationId,
                JSON.stringify({ state: 'started', journal: validatedJournal })
            ]
        )
        if (updated[0]?.id !== input.targetApplicationId) failRecovery('metahub-restore-journal-checkpoint-write-failed')
    })
}

/** Commits the full metahub mapping to the suite anchor after the restore host returns. */
export const completeSuiteArchiveMetahubRestore = async (
    executor: DbExecutor,
    input: {
        userId: string
        operationId: string
        archiveSha256: string
        sourceApplicationId: string
        targetApplicationId: string
        idMap: SuiteArchiveMetahubRestoreIdMap
    }
): Promise<void> => {
    await executor.transaction(async (tx) => {
        const rows = await tx.query<{ settings: unknown }>(
            `SELECT application.settings
             FROM applications.obj_applications AS application
             WHERE application.id = $1
               AND ${activeAppRowCondition('application')}
               AND application.settings->'${STAGING_KEY}'->>'operationId' = $3
               AND application.settings->'${STAGING_KEY}'->>'archiveSha256' = $4
               AND application.settings->'${STAGING_KEY}'->>'sourceApplicationId' = $5
               AND EXISTS (
                   SELECT 1
                   FROM applications.rel_application_users AS membership
                   WHERE membership.application_id = application.id
                     AND membership.user_id = $2
                     AND membership.role IN ('owner', 'admin')
                     AND ${activeAppRowCondition('membership')}
               )
             FOR UPDATE OF application`,
            [input.targetApplicationId, input.userId, input.operationId, input.archiveSha256, input.sourceApplicationId]
        )
        const marker = asRecord(asRecord(rows[0]?.settings)?.[STAGING_KEY])
        const restoreState = asRecord(marker?.metahubRestore)
        if (!marker || !restoreState || restoreState.state !== 'started') failRecovery('metahub-restore-start-checkpoint-missing')
        const expectedSources = getJournalSources(restoreState.journal)
        if (!expectedSources) failRecovery('metahub-restore-journal-invalid')
        const journal = parseRestoreJournal(restoreState.journal, expectedSources as readonly SuiteArchiveMetahubRestoreSource[])
        if (!journal) failRecovery('metahub-restore-journal-invalid')
        const validatedJournal = journal as readonly RestoreJournalEntry[]
        if (validatedJournal.some((entry) => entry.state !== 'complete')) failRecovery('metahub-restore-journal-incomplete')
        if (!journalMatchesIdMap(validatedJournal, input.idMap)) failRecovery('metahub-mapping-checkpoint-mismatch')

        const updated = await tx.query<{ id: string }>(
            `UPDATE applications.obj_applications AS application
             SET settings = jsonb_set(
                 COALESCE(application.settings, '{}'::jsonb),
                 '{${STAGING_KEY}}',
                 COALESCE(application.settings->'${STAGING_KEY}', '{}'::jsonb) || jsonb_build_object('metahubRestore', $6::jsonb),
                 false
             ),
                 _upl_updated_by = $2,
                 _upl_updated_at = NOW(),
                 _upl_version = COALESCE(application._upl_version, 1) + 1
             WHERE application.id = $1
               AND ${activeAppRowCondition('application')}
               AND application.settings->'${STAGING_KEY}'->>'operationId' = $3
               AND application.settings->'${STAGING_KEY}'->>'archiveSha256' = $4
               AND application.settings->'${STAGING_KEY}'->>'sourceApplicationId' = $5
               AND EXISTS (
                   SELECT 1
                   FROM applications.rel_application_users AS membership
                   WHERE membership.application_id = application.id
                     AND membership.user_id = $2
                     AND membership.role IN ('owner', 'admin')
                     AND ${activeAppRowCondition('membership')}
               )
             RETURNING application.id`,
            [
                input.targetApplicationId,
                input.userId,
                input.operationId,
                input.archiveSha256,
                input.sourceApplicationId,
                JSON.stringify({ state: 'complete', journal: validatedJournal, idMap: input.idMap })
            ]
        )
        if (updated[0]?.id !== input.targetApplicationId) failRecovery('metahub-mapping-checkpoint-write-failed')
    })
}

interface StagedApplicationRow {
    id: string
    sourceApplicationId: string | null
    archiveSha256: string | null
    createdByThisImport: boolean
    stagedByThisImport: boolean
}

const listOperationTargets = async (executor: SqlQueryable, userId: string, operationId: string): Promise<StagedApplicationRow[]> =>
    executor.query<StagedApplicationRow>(
        `
        SELECT
            a.id,
            CASE
                WHEN a.settings->'${STAGING_KEY}'->>'operationId' = $2
                    THEN a.settings->'${STAGING_KEY}'->>'sourceApplicationId'
                ELSE a.installed_release_metadata->'${RECEIPT_KEY}'->>'sourceApplicationId'
            END AS "sourceApplicationId",
            CASE
                WHEN a.settings->'${STAGING_KEY}'->>'operationId' = $2
                    THEN a.settings->'${STAGING_KEY}'->>'archiveSha256'
                ELSE a.installed_release_metadata->'${RECEIPT_KEY}'->>'archiveSha256'
            END AS "archiveSha256",
            CASE
                WHEN a.settings->'${STAGING_KEY}'->>'operationId' = $2
                    THEN a.settings->'${STAGING_KEY}'->>'createdTarget' = 'true'
                ELSE a.installed_release_metadata->'${RECEIPT_KEY}'->>'operationId' = $2
                  AND a.installed_release_metadata->'${RECEIPT_KEY}'->>'createdTarget' = 'true'
            END AS "createdByThisImport",
            (a.settings->'${STAGING_KEY}'->>'operationId' = $2) AS "stagedByThisImport"
        FROM applications.obj_applications AS a
        WHERE ${activeAppRowCondition('a')}
          AND EXISTS (
              SELECT 1
              FROM applications.rel_application_users AS membership
              WHERE membership.application_id = a.id
                AND membership.user_id = $1
                AND membership.role IN ('owner', 'admin')
                AND ${activeAppRowCondition('membership')}
          )
          AND (
              a.settings->'${STAGING_KEY}'->>'operationId' = $2
              OR a.installed_release_metadata->'${RECEIPT_KEY}'->>'operationId' = $2
          )
        ORDER BY a.id
        `,
        [userId, operationId]
    )

const createTargetApplication = async (
    executor: SqlQueryable,
    input: {
        userId: string
        operationId: string
        archiveSha256: string
        sourceApplicationId: string
        applicationKey: string
        applicationDisplayName?: ApplicationCopySourceRecord['name']
    }
): Promise<ApplicationCopySourceRecord> => {
    const [{ id } = {}] = await executor.query<{ id: string }>('SELECT public.uuid_generate_v7() AS id')
    if (!id) throw new Error('Target application UUID v7 was not generated')

    const schemaName = generateSchemaName(id)
    if (!schemaName.startsWith('app_') || !isValidSchemaName(schemaName)) {
        throw new Error('Generated target application schema name is invalid')
    }

    const name = resolveSuiteArchiveTargetApplicationName(input.applicationKey, input.applicationDisplayName)

    const stagingMetadata = {
        operationId: input.operationId,
        archiveSha256: input.archiveSha256,
        sourceApplicationId: input.sourceApplicationId,
        createdTarget: true
    }
    const inserted = await executor.query<{ id: string; version: number }>(
        `
        INSERT INTO applications.obj_applications (
            id,
            name,
            description,
            settings,
            is_public,
            show_in_app_list,
            workspaces_enabled,
            schema_name,
            _upl_created_by,
            _upl_updated_by
        )
        VALUES ($1, $2::jsonb, NULL, $3::jsonb, false, false, false, $4, $5, $5)
        RETURNING id, COALESCE(_upl_version, 1) AS version
        `,
        [id, JSON.stringify(name), JSON.stringify({ [STAGING_KEY]: stagingMetadata }), schemaName, input.userId]
    )
    const created = inserted[0]
    if (!created || created.id !== id) throw new Error('Staged target application was not created')

    const memberships = await executor.query<{ applicationId: string }>(
        `
        INSERT INTO applications.rel_application_users (
            application_id,
            user_id,
            role,
            _upl_created_by,
            _upl_updated_by
        )
        VALUES ($1, $2, 'owner', $2, $2)
        RETURNING application_id AS "applicationId"
        `,
        [id, input.userId]
    )
    if (memberships[0]?.applicationId !== id) throw new Error('Staged application owner membership was not created')

    await recordApplicationControlAudit(executor, {
        applicationId: id,
        eventType: 'catalog_visibility_initialized',
        newVersion: created.version,
        newShowInAppList: false
    })

    const application = await findApplicationCopySource(executor, id)
    if (!application || application.schemaName !== schemaName || application.showInAppList) {
        throw new Error('Staged target application could not be verified')
    }
    return application
}

/** Creates all target shells in one transaction and persists a per-app recovery identity. */
export const stageSuiteArchiveImportTargets = async (
    executor: DbExecutor,
    input: {
        userId: string
        operationId: string
        archiveSha256: string
        applications: readonly SuiteArchiveImportTargetRequest[]
        existingTargetApplication?: { sourceApplicationId: string; application: ApplicationCopySourceRecord }
    }
): Promise<{ targets: readonly SuiteArchiveImportTarget[]; newlyCreatedTargetIds: readonly string[] }> => {
    if (input.applications.length === 0) throw new Error('Suite archive has no applications to stage')
    const sourceIds = new Set<string>()
    for (const application of input.applications) {
        if (sourceIds.has(application.sourceApplicationId)) throw new Error('Suite archive has duplicate source application IDs')
        sourceIds.add(application.sourceApplicationId)
    }
    if (input.existingTargetApplication && !sourceIds.has(input.existingTargetApplication.sourceApplicationId)) {
        throw new Error('Existing target does not correspond to an archived source application')
    }

    return executor.transaction(async (trx) => {
        const operationRows = await listOperationTargets(trx, input.userId, input.operationId)
        const mapping = new Map<string, { id: string; archiveSha256: string; createdByThisImport: boolean; stagedByThisImport: boolean }>()
        for (const row of operationRows) {
            if (!row.sourceApplicationId || row.archiveSha256 !== input.archiveSha256 || mapping.has(row.sourceApplicationId)) {
                throw new Error('Suite import journal contains an ambiguous source application mapping')
            }
            mapping.set(row.sourceApplicationId, {
                id: row.id,
                archiveSha256: input.archiveSha256,
                createdByThisImport: row.createdByThisImport,
                stagedByThisImport: row.stagedByThisImport
            })
        }

        if (input.existingTargetApplication) {
            const { sourceApplicationId, application } = input.existingTargetApplication
            const journalTarget = mapping.get(sourceApplicationId)
            if (journalTarget && journalTarget.id !== application.id) {
                throw new Error('Suite import journal conflicts with the selected existing target application')
            }
            if (journalTarget && !journalTarget.stagedByThisImport && getReceiptOperationId(application) !== input.operationId) {
                throw new Error('Existing target already belongs to a different suite import state')
            }
            if (!journalTarget) {
                const marker = {
                    operationId: input.operationId,
                    archiveSha256: input.archiveSha256,
                    sourceApplicationId,
                    createdTarget: false
                }
                const stagedRows = await trx.query<{ id: string }>(
                    `
                    UPDATE applications.obj_applications AS a
                    SET settings = COALESCE(a.settings, '{}'::jsonb) || jsonb_build_object('${STAGING_KEY}', $2::jsonb),
                        _upl_updated_by = $3,
                        _upl_updated_at = NOW(),
                        _upl_version = COALESCE(a._upl_version, 1) + 1
                    WHERE a.id = $1
                      AND ${activeAppRowCondition('a')}
                      AND a.settings->'${STAGING_KEY}' IS NULL
                      AND EXISTS (
                          SELECT 1 FROM applications.rel_application_users AS membership
                          WHERE membership.application_id = a.id
                            AND membership.user_id = $3
                            AND membership.role IN ('owner', 'admin')
                            AND ${activeAppRowCondition('membership')}
                      )
                    RETURNING a.id
                    `,
                    [application.id, JSON.stringify(marker), input.userId]
                )
                if (stagedRows[0]?.id !== application.id) failRecovery('target-staging-marker-conflict')
                mapping.set(sourceApplicationId, {
                    id: application.id,
                    archiveSha256: input.archiveSha256,
                    createdByThisImport: false,
                    stagedByThisImport: true
                })
            }
        }

        for (const source of input.applications) {
            if (mapping.has(source.sourceApplicationId)) continue
            const application = await createTargetApplication(trx, {
                userId: input.userId,
                operationId: input.operationId,
                archiveSha256: input.archiveSha256,
                sourceApplicationId: source.sourceApplicationId,
                applicationKey: source.applicationKey,
                applicationDisplayName: source.applicationDisplayName
            })
            mapping.set(source.sourceApplicationId, {
                id: application.id,
                archiveSha256: input.archiveSha256,
                createdByThisImport: true,
                stagedByThisImport: true
            })
        }

        if (mapping.size !== sourceIds.size || [...sourceIds].some((sourceId) => !mapping.has(sourceId))) {
            throw new Error('Suite import journal does not cover every archived application')
        }

        const targets: SuiteArchiveImportTarget[] = []
        for (const source of input.applications) {
            const target = mapping.get(source.sourceApplicationId)
            if (!target) throw new Error('Suite import target mapping disappeared')
            const application = await findApplicationCopySource(trx, target.id)
            if (!application) throw new Error('Staged suite import target application is missing')
            const settings = application.settings
            if (target.stagedByThisImport) {
                const marker = settings?.[STAGING_KEY] as Record<string, unknown> | undefined
                if (
                    marker?.operationId !== input.operationId ||
                    marker.sourceApplicationId !== source.sourceApplicationId ||
                    marker.archiveSha256 !== input.archiveSha256
                ) {
                    throw new Error('Staged suite import recovery marker does not match its source application')
                }
            }
            targets.push({
                sourceApplicationId: source.sourceApplicationId,
                application,
                createdByThisImport: target.createdByThisImport,
                stagedByThisImport: target.stagedByThisImport
            })
        }
        return {
            targets,
            newlyCreatedTargetIds: targets.filter(({ createdByThisImport }) => createdByThisImport).map(({ application }) => application.id)
        }
    })
}

/** Verifies a completed replay without reactivating applications or touching applicationLinks. */
export const verifySuiteArchiveImportActivation = async (
    executor: DbExecutor,
    input: {
        userId: string
        operationId: string
        archiveSha256: string
        applicationIds: readonly string[]
        applicationMappings: readonly { applicationId: string; sourceApplicationId: string }[]
        newlyCreatedApplicationIds: readonly string[]
        applicationLinks?: readonly SuiteArchiveImportApplicationLink[]
    }
): Promise<void> => {
    const ids = [...new Set(input.applicationIds)].sort()
    const expectedSourceByTarget = new Map(
        input.applicationMappings.map(({ applicationId, sourceApplicationId }) => [applicationId, sourceApplicationId])
    )
    const newIds = new Set(input.newlyCreatedApplicationIds)
    if (
        ids.length === 0 ||
        ids.length !== input.applicationIds.length ||
        expectedSourceByTarget.size !== ids.length ||
        ids.some((id) => !expectedSourceByTarget.has(id)) ||
        [...newIds].some((id) => !expectedSourceByTarget.has(id))
    ) {
        failRecovery('completed-import-identity-map-invalid')
    }
    const applicationIdSet = new Set(ids)
    const applicationLinkKeys = new Set<string>()
    for (const link of input.applicationLinks ?? []) {
        if (
            !applicationIdSet.has(link.consumerApplicationId) ||
            !applicationIdSet.has(link.providerApplicationId) ||
            link.consumerApplicationId === link.providerApplicationId ||
            link.capability !== 'messaging.conversations' ||
            link.contractVersion !== RINGO_CONTRACT_VERSION
        ) {
            failRecovery('completed-import-application-link-invalid')
        }
        const key = `${link.consumerApplicationId}\u0000${link.providerApplicationId}\u0000${link.capability}\u0000${link.contractVersion}`
        if (applicationLinkKeys.has(key)) failRecovery('completed-import-application-link-duplicate')
        applicationLinkKeys.add(key)
    }

    await executor.transaction(async (tx) => {
        const receipts = await tx.query<{
            id: string
            sourceApplicationId: string | null
            archiveSha256: string | null
            operationId: string | null
            showInAppList: boolean
            staging: unknown
        }>(
            `SELECT application.id,
                    application.installed_release_metadata->'${RECEIPT_KEY}'->>'sourceApplicationId' AS "sourceApplicationId",
                    application.installed_release_metadata->'${RECEIPT_KEY}'->>'archiveSha256' AS "archiveSha256",
                    application.installed_release_metadata->'${RECEIPT_KEY}'->>'operationId' AS "operationId",
                    application.show_in_app_list AS "showInAppList",
                    application.settings->'${STAGING_KEY}' AS staging
             FROM applications.obj_applications AS application
             WHERE application.id = ANY($2::uuid[])
               AND ${activeAppRowCondition('application')}
               AND application.installed_release_metadata->'${RECEIPT_KEY}'->>'operationId' = $3
               AND application.installed_release_metadata->'${RECEIPT_KEY}'->>'archiveSha256' = $4
               AND EXISTS (
                   SELECT 1
                   FROM applications.rel_application_users AS membership
                   WHERE membership.application_id = application.id
                     AND membership.user_id = $1
                     AND membership.role IN ('owner', 'admin')
                     AND ${activeAppRowCondition('membership')}
               )
             FOR UPDATE OF application`,
            [input.userId, ids, input.operationId, input.archiveSha256]
        )
        if (receipts.length !== ids.length) failRecovery('completed-import-receipt-missing')
        for (const receipt of receipts) {
            if (
                receipt.operationId !== input.operationId ||
                receipt.archiveSha256 !== input.archiveSha256 ||
                receipt.sourceApplicationId !== expectedSourceByTarget.get(receipt.id) ||
                receipt.staging !== null ||
                (newIds.has(receipt.id) && !receipt.showInAppList)
            ) {
                failRecovery('completed-import-activation-state-changed')
            }
        }

        for (const link of input.applicationLinks ?? []) {
            const rows = await tx.query<{ id: string }>(
                `SELECT provider_link.id
                 FROM applications.rel_ringo_provider_links AS provider_link
                 WHERE provider_link.consumer_application_id = $1
                   AND provider_link.provider_application_id = $2
                   AND provider_link.capability = $3
                   AND provider_link.contract_version = $4
                   AND provider_link.consumer_workspace_id IS NULL
                   AND provider_link.provider_workspace_id IS NULL
                   AND provider_link.access_state = 'active'
                 LIMIT 2
                 FOR SHARE OF provider_link`,
                [link.consumerApplicationId, link.providerApplicationId, link.capability, link.contractVersion]
            )
            if (rows.length !== 1) failRecovery('application-link-missing-or-ambiguous')
        }
    })
}

/** Publishes all newly staged apps in one control-plane transaction after release verification. */
export const activateSuiteArchiveImportTargets = async (
    executor: DbExecutor,
    input: {
        userId: string
        operationId: string
        archiveSha256: string
        applicationIds: readonly string[]
        applicationMappings: readonly { applicationId: string; sourceApplicationId: string }[]
        newlyCreatedApplicationIds: readonly string[]
        applicationLinks?: readonly SuiteArchiveImportApplicationLink[]
    }
): Promise<void> => {
    if (input.applicationIds.length === 0) return
    const ids = [...new Set(input.applicationIds)].sort()
    if (ids.length !== input.applicationIds.length) throw new Error('Suite activation contains duplicate target IDs')
    const newIds = [...new Set(input.newlyCreatedApplicationIds)].sort()
    if (newIds.some((id) => !ids.includes(id))) throw new Error('New suite targets must belong to the activation set')
    const expectedSourceByTarget = new Map(
        input.applicationMappings.map(({ applicationId, sourceApplicationId }) => [applicationId, sourceApplicationId])
    )
    if (expectedSourceByTarget.size !== ids.length || ids.some((id) => !expectedSourceByTarget.has(id))) {
        throw new Error('Suite activation identity map must cover every target exactly once')
    }
    const applicationIdSet = new Set(ids)
    const applicationLinkKeys = new Set<string>()
    for (const link of input.applicationLinks ?? []) {
        if (
            !applicationIdSet.has(link.consumerApplicationId) ||
            !applicationIdSet.has(link.providerApplicationId) ||
            link.consumerApplicationId === link.providerApplicationId ||
            link.capability !== 'messaging.conversations' ||
            link.contractVersion !== RINGO_CONTRACT_VERSION
        ) {
            throw new Error('Suite application link is outside the verified archive application mapping')
        }
        const key = `${link.consumerApplicationId}\u0000${link.providerApplicationId}\u0000${link.capability}\u0000${link.contractVersion}`
        if (applicationLinkKeys.has(key)) throw new Error('Suite activation contains a duplicate application link')
        applicationLinkKeys.add(key)
    }

    await executor.transaction(async (trx) => {
        const receipts = await trx.query<{
            id: string
            sourceApplicationId: string | null
            archiveSha256: string | null
            operationId: string | null
        }>(
            `
            SELECT
                a.id,
                a.installed_release_metadata->'${RECEIPT_KEY}'->>'sourceApplicationId' AS "sourceApplicationId",
                a.installed_release_metadata->'${RECEIPT_KEY}'->>'archiveSha256' AS "archiveSha256",
                a.installed_release_metadata->'${RECEIPT_KEY}'->>'operationId' AS "operationId"
            FROM applications.obj_applications AS a
            WHERE a.id = ANY($2::uuid[])
              AND ${activeAppRowCondition('a')}
              AND a.installed_release_metadata->'${RECEIPT_KEY}'->>'operationId' = $3
              AND a.installed_release_metadata->'${RECEIPT_KEY}'->>'archiveSha256' = $4
              AND EXISTS (
                  SELECT 1
                  FROM applications.rel_application_users AS membership
                  WHERE membership.application_id = a.id
                    AND membership.user_id = $1
                    AND membership.role IN ('owner', 'admin')
                    AND ${activeAppRowCondition('membership')}
              )
            FOR UPDATE
            `,
            [input.userId, ids, input.operationId, input.archiveSha256]
        )
        if (receipts.length !== ids.length) throw new Error('Suite activation requires a verified receipt for every target application')
        for (const receipt of receipts) {
            if (
                receipt.operationId !== input.operationId ||
                receipt.archiveSha256 !== input.archiveSha256 ||
                receipt.sourceApplicationId !== expectedSourceByTarget.get(receipt.id)
            ) {
                throw new Error('Suite activation receipt identity differs from the verified archive mapping')
            }
        }

        for (const link of input.applicationLinks ?? []) {
            const inserted = await trx.query<{ id: string }>(
                `INSERT INTO applications.rel_ringo_provider_links (
                     id, consumer_application_id, provider_application_id, capability, contract_version,
                     consumer_workspace_id, provider_workspace_id, access_state, created_at, created_by, updated_at, updated_by
                 )
                 SELECT $1, consumer.id, provider.id, $4, $5, NULL, NULL, 'active', NOW(), $6, NOW(), $6
                 FROM applications.obj_applications AS consumer
                 JOIN applications.obj_applications AS provider ON provider.id = $3
                 WHERE consumer.id = $2
                   AND ${activeAppRowCondition('consumer')}
                   AND ${activeAppRowCondition('provider')}
                   AND EXISTS (
                       SELECT 1 FROM applications.rel_application_users AS consumer_member
                       WHERE consumer_member.application_id = consumer.id
                         AND consumer_member.user_id = $6
                         AND consumer_member.role IN ('owner', 'admin')
                         AND ${activeAppRowCondition('consumer_member')}
                   )
                   AND EXISTS (
                       SELECT 1 FROM applications.rel_application_users AS provider_member
                       WHERE provider_member.application_id = provider.id
                         AND provider_member.user_id = $6
                         AND provider_member.role IN ('owner', 'admin')
                         AND ${activeAppRowCondition('provider_member')}
                   )
                 ON CONFLICT DO NOTHING
                 RETURNING id`,
                [
                    generateUuidV7(),
                    link.consumerApplicationId,
                    link.providerApplicationId,
                    link.capability,
                    link.contractVersion,
                    input.userId
                ]
            )
            if (inserted.length > 0) continue

            const existing = await trx.query<{ id: string }>(
                `SELECT link.id
                 FROM applications.rel_ringo_provider_links AS link
                 WHERE link.consumer_application_id = $1
                   AND link.provider_application_id = $2
                   AND link.capability = $3
                   AND link.contract_version = $4
                   AND link.consumer_workspace_id IS NULL
                   AND link.provider_workspace_id IS NULL
                   AND link.access_state = 'active'
                 LIMIT 1`,
                [link.consumerApplicationId, link.providerApplicationId, link.capability, link.contractVersion]
            )
            if (existing.length === 0) throw new Error('Suite Ringo provider link could not be activated or verified')
        }

        const rows = await trx.query<{ id: string }>(
            `
            UPDATE applications.obj_applications AS a
            SET show_in_app_list = CASE WHEN a.id = ANY($3::uuid[]) THEN true ELSE a.show_in_app_list END,
                settings = COALESCE(a.settings, '{}'::jsonb) - '${STAGING_KEY}',
                _upl_updated_by = $1,
                _upl_updated_at = NOW(),
                _upl_version = COALESCE(a._upl_version, 1) + 1
            WHERE a.id = ANY($2::uuid[])
              AND ${activeAppRowCondition('a')}
              AND a.installed_release_metadata->'${RECEIPT_KEY}'->>'operationId' = $4
              AND a.installed_release_metadata->'${RECEIPT_KEY}'->>'archiveSha256' = $5
              AND EXISTS (
                  SELECT 1
                  FROM applications.rel_application_users AS membership
                  WHERE membership.application_id = a.id
                    AND membership.user_id = $1
                    AND membership.role IN ('owner', 'admin')
                    AND ${activeAppRowCondition('membership')}
              )
            RETURNING a.id
            `,
            [input.userId, ids, newIds, input.operationId, input.archiveSha256]
        )
        if (rows.length !== ids.length) throw new Error('Suite activation did not update every staged target application')
    })
}

const getReceiptOperationId = (application: ApplicationCopySourceRecord): unknown => {
    const metadata = application.installedReleaseMetadata
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined
    const receipt = (metadata as Record<string, unknown>)[RECEIPT_KEY]
    return receipt && typeof receipt === 'object' && !Array.isArray(receipt) ? (receipt as Record<string, unknown>).operationId : undefined
}
