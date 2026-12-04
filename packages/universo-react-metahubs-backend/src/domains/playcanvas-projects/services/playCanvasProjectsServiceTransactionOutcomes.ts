import { createHash } from 'node:crypto'
import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor, DbTransactionOutcome, DbTransactionOutcomeStatus } from '@universo-react/utils/database'
import { MetahubDomainError, MetahubValidationError } from '../../shared/domainErrors'
import { log } from './playCanvasProjectsServiceCommon'
import {
    computePlayCanvasProjectFileChecksum,
    type PlayCanvasProjectFileReadResult,
    type PlayCanvasProjectFileScope,
    type PlayCanvasProjectFileService
} from './PlayCanvasProjectFileService'

type FileBeforeImage = { exists: true; file: PlayCanvasProjectFileReadResult } | { exists: false }

type FileReferenceExpectation =
    | { sourcePath: string; state: 'ready'; checksum: string }
    | { sourcePath: string; state: 'not-ready' }
    | { sourcePath: string; state: 'unreferenced' }

type FileReferenceState = { state: 'ready' | 'missing'; checksum: string | null }

type TransactionOutcomeRegistration = {
    executor: DbExecutor
    operation: string
    scope: PlayCanvasProjectFileScope
    sourcePaths: readonly string[]
    resolveUnknown?: (recoveryExecutor: DbExecutor) => Promise<DbTransactionOutcomeStatus>
    onCommit?: () => Promise<void>
    onRollback?: () => Promise<void>
    onUnknown?: () => Promise<void>
}

const fingerprint = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16)

const errorType = (error: unknown): string => (error instanceof Error ? error.name : typeof error)

const logOutcomeFailure = (input: {
    operation: string
    scope: PlayCanvasProjectFileScope
    sourcePaths: readonly string[]
    outcome: string
    error?: unknown
}): void => {
    log.warn('PlayCanvas filesystem transaction outcome needs recovery', {
        operation: input.operation,
        outcome: input.outcome,
        scopeFingerprint: fingerprint(`${input.scope.metahubId}:${input.scope.branchSlug}`),
        pathFingerprints: input.sourcePaths.map(fingerprint),
        ...(input.error === undefined ? {} : { errorType: errorType(input.error) })
    })
}

export const registerPlayCanvasTransactionOutcome = (input: TransactionOutcomeRegistration): void => {
    if (typeof input.executor.registerTransactionOutcomeHook !== 'function') {
        throw new MetahubDomainError({
            message: 'PlayCanvas filesystem changes require an enclosing transaction outcome hook',
            statusCode: 503,
            code: 'SCHEMA_SYNC_FAILED',
            details: { messageCode: 'playcanvas.files.transactionOutcomeHookRequired', operation: input.operation }
        })
    }

    input.executor.registerTransactionOutcomeHook(async (outcome: DbTransactionOutcome) => {
        let status = outcome.status
        const notifyUnknownOutcome = async (outcomeKind: string, error?: unknown): Promise<void> => {
            try {
                await input.onUnknown?.()
            } catch (recoveryError) {
                logOutcomeFailure({ ...input, outcome: `${outcomeKind}-realtime-recovery-failed`, error: recoveryError })
            }
            logOutcomeFailure({ ...input, outcome: outcomeKind, error })
        }

        if (status === 'unknown') {
            if (!outcome.recoveryExecutor || !input.resolveUnknown) {
                await notifyUnknownOutcome('unknown-unresolved', outcome.error)
                return
            }
            try {
                status = await input.resolveUnknown(outcome.recoveryExecutor)
            } catch (error) {
                await notifyUnknownOutcome('unknown-query-failed', error)
                return
            }
            if (status === 'unknown') {
                await notifyUnknownOutcome('unknown-metadata-ambiguous', outcome.error)
                return
            }
        }

        try {
            if (status === 'committed') {
                await input.onCommit?.()
            } else {
                await input.onRollback?.()
            }
        } catch (error) {
            // Transaction outcome hooks are post-commit/rollback. A filesystem
            // cleanup failure must not misreport the already-final SQL result.
            logOutcomeFailure({ ...input, outcome: `${status}-reconciliation-failed`, error })
        }
    })
}

export const resolvePlayCanvasFileReferenceOutcome = async (
    executor: DbExecutor,
    schemaName: string,
    projectId: string,
    before: readonly FileReferenceExpectation[],
    after: readonly FileReferenceExpectation[]
): Promise<DbTransactionOutcomeStatus> => {
    const expectations = [...before, ...after]
    const paths = [...new Set(expectations.map(({ sourcePath }) => sourcePath))]
    const states = new Map<string, FileReferenceState[]>()
    for (const sourcePath of paths) {
        states.set(sourcePath, await getPlayCanvasFileReferenceStates(executor, schemaName, projectId, sourcePath))
    }

    const matches = (expectation: FileReferenceExpectation): boolean => {
        const current = states.get(expectation.sourcePath) ?? []
        if (expectation.state === 'ready') {
            return current.some((reference) => reference.state === 'ready' && reference.checksum === expectation.checksum)
        }
        if (expectation.state === 'not-ready') {
            return current.every((reference) => reference.state !== 'ready')
        }
        return current.length === 0
    }

    if (after.length > 0 && after.every(matches)) return 'committed'
    if (before.length > 0 && before.every(matches)) return 'rolled_back'
    return 'unknown'
}

export const readyFileReference = (sourcePath: string, checksum: string): FileReferenceExpectation => ({
    sourcePath,
    state: 'ready',
    checksum
})

export const notReadyFileReference = (sourcePath: string): FileReferenceExpectation => ({ sourcePath, state: 'not-ready' })

export const unreferencedFileReference = (sourcePath: string): FileReferenceExpectation => ({ sourcePath, state: 'unreferenced' })

export const writePlayCanvasFileWithOutcome = async (input: {
    executor: DbExecutor
    fileService: PlayCanvasProjectFileService
    scope: PlayCanvasProjectFileScope
    sourcePath: string
    content: Buffer | string
    options?: { expectedChecksum?: string | null; expectedCurrentChecksum?: string | null; mime?: string | null }
    previous?: FileBeforeImage
    operation: string
    resolveUnknown: (
        recoveryExecutor: DbExecutor,
        writtenChecksum: string,
        previous: FileBeforeImage
    ) => Promise<DbTransactionOutcomeStatus>
    onCommit?: () => Promise<void>
    onUnknown?: () => Promise<void>
}): Promise<Awaited<ReturnType<PlayCanvasProjectFileService['write']>>> => {
    const content = Buffer.isBuffer(input.content) ? input.content : Buffer.from(input.content, 'utf8')
    const writtenChecksum = computePlayCanvasProjectFileChecksum(content)
    const previous = input.previous ?? (await readPlayCanvasFileBeforeImage(input.fileService, input.scope, input.sourcePath))

    registerPlayCanvasTransactionOutcome({
        executor: input.executor,
        operation: input.operation,
        scope: input.scope,
        sourcePaths: [input.sourcePath],
        resolveUnknown: (recoveryExecutor) => input.resolveUnknown(recoveryExecutor, writtenChecksum, previous),
        onCommit: input.onCommit,
        onUnknown: input.onUnknown,
        onRollback: async () => {
            const current = await input.fileService.stat(input.scope, input.sourcePath)
            if (!current.exists || current.checksum !== writtenChecksum) return
            if (previous.exists) {
                await input.fileService.write(input.scope, input.sourcePath, previous.file.content, {
                    expectedChecksum: previous.file.checksum,
                    expectedCurrentChecksum: writtenChecksum,
                    mime: input.options?.mime ?? null
                })
            } else {
                await input.fileService.deleteIfCurrentChecksum(input.scope, input.sourcePath, writtenChecksum)
            }
        }
    })

    return input.fileService.write(input.scope, input.sourcePath, content, input.options)
}

export const renamePlayCanvasFileWithOutcome = async (input: {
    executor: DbExecutor
    fileService: PlayCanvasProjectFileService
    scope: PlayCanvasProjectFileScope
    sourcePath: string
    targetPath: string
    expectedChecksum: string | null
    mime?: string | null
    operation: string
    resolveUnknown: (recoveryExecutor: DbExecutor, checksum: string) => Promise<DbTransactionOutcomeStatus>
}): Promise<Awaited<ReturnType<PlayCanvasProjectFileService['rename']>>> => {
    const source = await input.fileService.read(input.scope, input.sourcePath)
    if (input.expectedChecksum && source.checksum !== input.expectedChecksum) {
        throw new MetahubValidationError('PlayCanvas file checksum changed before rename', {
            messageCode: 'playcanvas.files.path.currentChecksumMismatch',
            expectedCurrentChecksum: input.expectedChecksum
        })
    }
    registerPlayCanvasTransactionOutcome({
        executor: input.executor,
        operation: input.operation,
        scope: input.scope,
        sourcePaths: [input.sourcePath, input.targetPath],
        resolveUnknown: (recoveryExecutor) => input.resolveUnknown(recoveryExecutor, source.checksum),
        onRollback: async () => {
            const currentTarget = await input.fileService.stat(input.scope, input.targetPath)
            if (!currentTarget.exists || currentTarget.checksum !== source.checksum) {
                const currentSource = await input.fileService.stat(input.scope, input.sourcePath)
                if (!currentSource.exists) {
                    await input.fileService.write(input.scope, input.sourcePath, source.content, {
                        expectedChecksum: source.checksum,
                        expectedCurrentChecksum: null,
                        mime: input.mime
                    })
                }
                return
            }
            const currentSource = await input.fileService.stat(input.scope, input.sourcePath)
            if (currentSource.exists) return
            await input.fileService.rename(input.scope, input.targetPath, input.sourcePath, {
                expectedChecksum: source.checksum,
                mime: input.mime
            })
        }
    })
    return input.fileService.rename(input.scope, input.sourcePath, input.targetPath, {
        expectedChecksum: input.expectedChecksum ?? source.checksum,
        mime: input.mime
    })
}

export const stagePlayCanvasFileDeleteWithOutcome = async (input: {
    executor: DbExecutor
    fileService: PlayCanvasProjectFileService
    scope: PlayCanvasProjectFileScope
    sourcePath: string
    expectedChecksum: string
    operation: string
    resolveUnknown: (recoveryExecutor: DbExecutor) => Promise<DbTransactionOutcomeStatus>
}): Promise<boolean> => {
    let staged: Awaited<ReturnType<PlayCanvasProjectFileService['stageDeleteIfCurrentChecksum']>> = null
    registerPlayCanvasTransactionOutcome({
        executor: input.executor,
        operation: input.operation,
        scope: input.scope,
        sourcePaths: [input.sourcePath],
        resolveUnknown: input.resolveUnknown,
        onCommit: async () => {
            if (staged) await input.fileService.finalizeStagedDelete(staged)
        },
        onRollback: async () => {
            if (staged) await input.fileService.restoreStagedDelete(staged)
        }
    })
    staged = await input.fileService.stageDeleteIfCurrentChecksum(input.scope, input.sourcePath, input.expectedChecksum)
    return staged !== null
}

export const stagePlayCanvasProjectTreeDeleteWithOutcome = async (input: {
    executor: DbExecutor
    fileService: PlayCanvasProjectFileService
    scope: PlayCanvasProjectFileScope
    projectId: string
    operation: string
    resolveUnknown: (recoveryExecutor: DbExecutor) => Promise<DbTransactionOutcomeStatus>
}): Promise<boolean> => {
    let staged: Awaited<ReturnType<PlayCanvasProjectFileService['stageDeleteProjectTree']>> = null
    registerPlayCanvasTransactionOutcome({
        executor: input.executor,
        operation: input.operation,
        scope: input.scope,
        sourcePaths: [`playcanvas-projects/${input.projectId}`],
        resolveUnknown: input.resolveUnknown,
        onCommit: async () => {
            if (staged) await input.fileService.finalizeStagedProjectTreeDelete(staged)
        },
        onRollback: async () => {
            if (staged) await input.fileService.restoreStagedProjectTreeDelete(staged)
        }
    })
    staged = await input.fileService.stageDeleteProjectTree(input.scope, input.projectId)
    return staged !== null
}

export const hasReadyPlayCanvasFileReference = async (
    executor: DbExecutor,
    schemaName: string,
    projectId: string,
    sourcePath: string
): Promise<boolean> =>
    (await getPlayCanvasFileReferenceStates(executor, schemaName, projectId, sourcePath)).some((reference) => reference.state === 'ready')

const readPlayCanvasFileBeforeImage = async (
    fileService: PlayCanvasProjectFileService,
    scope: PlayCanvasProjectFileScope,
    sourcePath: string
): Promise<FileBeforeImage> => {
    try {
        return { exists: true, file: await fileService.read(scope, sourcePath) }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false }
        throw error
    }
}

export const getPlayCanvasFileReferenceStates = async (
    executor: DbExecutor,
    schemaName: string,
    projectId: string,
    sourcePath: string
): Promise<FileReferenceState[]> => {
    const scenes = qSchemaTable(schemaName, '_mhb_playcanvas_scenes')
    const assets = qSchemaTable(schemaName, '_mhb_playcanvas_assets')
    const sourceFiles = qSchemaTable(schemaName, '_mhb_playcanvas_sourcefiles')
    const generatedArtifacts = qSchemaTable(schemaName, '_mhb_playcanvas_generated_artifacts')
    const scriptAssets = qSchemaTable(schemaName, '_mhb_playcanvas_script_assets')
    const rows = await executor.query<FileReferenceState>(
        `SELECT CASE WHEN COALESCE(s.status, s.payload_file->>'status', 'ready') = 'missing' THEN 'missing' ELSE 'ready' END AS state,
                COALESCE(s.payload_file->>'hash', s.checksum::text) AS checksum
           FROM ${scenes} s
          WHERE s.project_id = $1 AND s.payload_file #>> '{path}' = $2
            AND s._upl_deleted = false AND s._mhb_deleted = false
         UNION ALL
         SELECT CASE WHEN COALESCE(a.status, a.file_ref->>'status', 'ready') = 'missing' THEN 'missing' ELSE 'ready' END AS state,
                COALESCE(a.file_ref->>'hash', a.file_hash) AS checksum
           FROM ${assets} a
          WHERE a.project_id = $1 AND a.file_ref #>> '{path}' = $2
            AND a._upl_deleted = false AND a._mhb_deleted = false
         UNION ALL
         SELECT CASE WHEN COALESCE(sf.status, sf.file_ref->>'status', 'ready') = 'missing' THEN 'missing' ELSE 'ready' END AS state,
                COALESCE(sf.file_ref->>'hash', sf.file_hash) AS checksum
           FROM ${sourceFiles} sf
          WHERE sf.project_id = $1 AND sf.file_ref #>> '{path}' = $2
            AND sf._upl_deleted = false AND sf._mhb_deleted = false
         UNION ALL
         SELECT CASE WHEN COALESCE(ga.parse_status, ga.output_file->>'status', 'ready') = 'missing' THEN 'missing' ELSE 'ready' END AS state,
                COALESCE(ga.output_file->>'hash', ga.output_checksum) AS checksum
           FROM ${generatedArtifacts} ga
           JOIN ${scriptAssets} sa ON sa.id = ga.script_asset_id
           JOIN ${assets} a ON a.id = sa.asset_id
          WHERE a.project_id = $1 AND ga.output_file #>> '{path}' = $2
            AND ga._upl_deleted = false AND ga._mhb_deleted = false
            AND sa._upl_deleted = false AND sa._mhb_deleted = false
            AND a._upl_deleted = false AND a._mhb_deleted = false`,
        [projectId, sourcePath]
    )
    return rows
}
