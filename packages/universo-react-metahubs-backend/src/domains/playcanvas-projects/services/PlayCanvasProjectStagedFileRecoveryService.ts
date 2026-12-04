import type { Stats } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { generateUuidV7 } from '@universo-react/utils'
import { PLAYCANVAS_PROJECT_FILE_MAX_BYTES } from '@universo-react/types'
import { z } from 'zod'
import { MetahubDomainError, MetahubValidationError } from '../../shared/domainErrors'
import { syncDirectory } from './playCanvasProjectStagedDeletePrimitives'
import {
    PLAYCANVAS_PROJECT_SCOPE_SEGMENT_PATTERN,
    SHA256_PATTERN,
    STAGED_FILE_DELETE_ID_PATTERN,
    type PlayCanvasFileReferenceState,
    type PlayCanvasProjectFileScope,
    type PlayCanvasProjectStagedDeleteFileOperations,
    type StagedPlayCanvasFileDelete,
    type StagedPlayCanvasSnapshotRestoreWrite
} from './playCanvasProjectStagedDeleteTypes'

interface SnapshotRestoreWriteManifest {
    version: 1
    id: string
    projectId: string
    sourcePath: string
    beforeExists: boolean
    beforeChecksum: string | null
    writtenChecksum: string
    beforeReferences: PlayCanvasFileReferenceState[]
}

interface StagedPlayCanvasFileDeleteManifest {
    version: 1
    id: string
    projectId: string
    sourcePath: string
    checksum: string
}

const SNAPSHOT_RESTORE_WRITE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const MAX_SNAPSHOT_RESTORE_REFERENCE_COUNT = 256

const MAX_SNAPSHOT_RESTORE_MANIFEST_BYTES = 64 * 1024

const snapshotRestoreManifestSchema = z
    .object({
        version: z.literal(1),
        id: z.string().regex(SNAPSHOT_RESTORE_WRITE_ID_PATTERN),
        projectId: z.string().regex(PLAYCANVAS_PROJECT_SCOPE_SEGMENT_PATTERN),
        sourcePath: z.string().min(1),
        beforeExists: z.boolean(),
        beforeChecksum: z.string().regex(SHA256_PATTERN).nullable(),
        writtenChecksum: z.string().regex(SHA256_PATTERN),
        beforeReferences: z
            .array(
                z
                    .object({
                        state: z.enum(['ready', 'missing']),
                        checksum: z.string().regex(SHA256_PATTERN).nullable()
                    })
                    .strict()
            )
            .max(MAX_SNAPSHOT_RESTORE_REFERENCE_COUNT)
    })
    .strict()
    .superRefine((manifest, context) => {
        if (manifest.beforeExists !== (manifest.beforeChecksum !== null)) {
            context.addIssue({ code: z.ZodIssueCode.custom, message: 'before image metadata is inconsistent' })
        }
        if (manifest.beforeReferences.some((reference) => reference.state === 'ready' && reference.checksum === null)) {
            context.addIssue({ code: z.ZodIssueCode.custom, message: 'ready reference checksum is missing' })
        }
    })

export class PlayCanvasProjectStagedFileRecoveryService {
    constructor(private readonly operations: PlayCanvasProjectStagedDeleteFileOperations) {}

    async stageSnapshotRestoreWrite(
        scope: PlayCanvasProjectFileScope,
        sourcePath: string,
        intendedContent: Buffer,
        beforeReferences: readonly PlayCanvasFileReferenceState[]
    ): Promise<StagedPlayCanvasSnapshotRestoreWrite> {
        const safePath = this.operations.assertSafeRelativePath(sourcePath)
        const [, projectId] = safePath.split('/')
        if (!projectId || this.operations.assertSafeScopeSegment(projectId, 'projectId') !== projectId) {
            throw new MetahubValidationError('PlayCanvas snapshot restore requires a project-scoped path', {
                messageCode: 'playcanvas.files.path.projectMismatch'
            })
        }
        if (intendedContent.byteLength > PLAYCANVAS_PROJECT_FILE_MAX_BYTES) {
            throw new MetahubValidationError('PlayCanvas project file is too large', {
                messageCode: 'playcanvas.files.path.tooLarge',
                limitBytes: PLAYCANVAS_PROJECT_FILE_MAX_BYTES
            })
        }
        if (beforeReferences.length > MAX_SNAPSHOT_RESTORE_REFERENCE_COUNT) {
            throw this.snapshotRestoreRecoveryError()
        }

        const normalizedBeforeReferences = beforeReferences.map((reference) => {
            if (
                (reference.state !== 'ready' && reference.state !== 'missing') ||
                (reference.checksum !== null && !SHA256_PATTERN.test(reference.checksum)) ||
                (reference.state === 'ready' && reference.checksum === null)
            ) {
                throw this.snapshotRestoreRecoveryError()
            }
            return { state: reference.state, checksum: reference.checksum }
        })
        const operationId = generateUuidV7()
        const checksum = this.operations.computeChecksum(intendedContent)
        const journalRoot = this.snapshotRestoreWriteJournalRoot(scope)
        const intentPath = this.snapshotRestoreSidecarPath(journalRoot, operationId, 'intent')
        const beforePath = this.snapshotRestoreSidecarPath(journalRoot, operationId, 'before')
        const manifestPath = this.snapshotRestoreManifestPath(journalRoot, operationId)
        const absolutePath = this.operations.resolveTargetPath(scope, safePath)

        return this.operations.withPathLocks([absolutePath, journalRoot, intentPath, beforePath, manifestPath], async () => {
            await this.ensureSnapshotRestoreWriteJournalDirectory(scope, journalRoot)
            await this.operations.assertResolvedPathWithinBranch(scope, absolutePath, { allowMissing: true })
            await this.operations.assertSourcePathContainsNoSymlinks(scope, safePath, { allowMissingLeaf: true })
            const current = await this.operations.stat(scope, safePath)
            const beforeImage = current.exists ? await this.operations.read(scope, safePath) : null
            if (beforeImage && beforeImage.checksum !== current.checksum) {
                throw this.snapshotRestoreRecoveryError()
            }

            const manifest: SnapshotRestoreWriteManifest = {
                version: 1,
                id: operationId,
                projectId,
                sourcePath: safePath,
                beforeExists: beforeImage !== null,
                beforeChecksum: beforeImage?.checksum ?? null,
                writtenChecksum: checksum,
                beforeReferences: normalizedBeforeReferences
            }
            let manifestPublished = false
            try {
                await this.writePendingSnapshotRestoreSidecar(intentPath, intendedContent)
                if (beforeImage) await this.writePendingSnapshotRestoreSidecar(beforePath, beforeImage.content)
                await syncDirectory(journalRoot)
                const pendingManifestPath = `${manifestPath}.pending`
                await this.writeExclusivePrivateFile(pendingManifestPath, Buffer.from(`${JSON.stringify(manifest)}\n`, 'utf8'))
                await fs.rename(pendingManifestPath, manifestPath)
                manifestPublished = true
                await syncDirectory(journalRoot)
            } catch (error) {
                if (!manifestPublished) {
                    await Promise.all(
                        [intentPath, beforePath, `${intentPath}.pending`, `${beforePath}.pending`, `${manifestPath}.pending`].map(
                            (candidate) => fs.rm(candidate, { force: true }).catch(() => undefined)
                        )
                    )
                }
                throw error
            }

            return {
                operationId,
                sourcePath: safePath,
                projectId,
                beforeChecksum: beforeImage?.checksum ?? null,
                beforeContent: beforeImage?.content ?? null
            }
        })
    }

    async recoverSnapshotRestoreWrites(
        scope: PlayCanvasProjectFileScope,
        resolveReferences: (sourcePath: string) => Promise<readonly PlayCanvasFileReferenceState[]>,
        expectedOperationIds: readonly string[] = []
    ): Promise<number> {
        const journalRoot = this.snapshotRestoreWriteJournalRoot(scope)
        await this.operations.assertResolvedPathWithinBranch(scope, journalRoot, { allowMissing: true })
        const trashRootStat = await fs.lstat(path.dirname(journalRoot)).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!trashRootStat) return 0
        if (trashRootStat.isSymbolicLink() || !trashRootStat.isDirectory()) throw this.snapshotRestoreRecoveryError()
        const rootStat = await fs.lstat(journalRoot).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!rootStat) return 0
        this.assertPrivateDirectory(rootStat)

        const entries = await fs.readdir(journalRoot, { withFileTypes: true })
        const groups = new Map<string, Set<'before' | 'intent' | 'manifest' | 'pending-before' | 'pending-intent' | 'pending-manifest'>>()
        for (const entry of entries) {
            const match = /^([0-9a-f-]{36})\.(before|intent|json)(\.pending)?$/u.exec(entry.name)
            if (!match || !SNAPSHOT_RESTORE_WRITE_ID_PATTERN.test(match[1]!)) throw this.snapshotRestoreRecoveryError()
            const operationId = match[1]!
            const kind: 'before' | 'intent' | 'manifest' = match[2] === 'json' ? 'manifest' : match[2] === 'before' ? 'before' : 'intent'
            const key: 'before' | 'intent' | 'manifest' | 'pending-before' | 'pending-intent' | 'pending-manifest' = match[3]
                ? (`pending-${kind}` as 'pending-before' | 'pending-intent' | 'pending-manifest')
                : kind
            const group = groups.get(operationId) ?? new Set()
            group.add(key)
            groups.set(operationId, group)

            const entryPath = path.join(journalRoot, entry.name)
            this.assertPrivateRegularFile(await fs.lstat(entryPath))
        }

        let recoveredCount = 0
        for (const [operationId, group] of groups) {
            if (!group.has('manifest')) {
                // The manifest is published only after both payloads are durable,
                // and before the target can be overwritten. Orphaned sidecars
                // therefore represent an operation that never became active.
                for (const kind of ['before', 'intent', 'manifest'] as const) {
                    await fs.rm(this.snapshotRestoreSidecarPath(journalRoot, operationId, kind), { force: true })
                    await fs.rm(`${this.snapshotRestoreSidecarPath(journalRoot, operationId, kind)}.pending`, { force: true })
                }
                await syncDirectory(journalRoot)
                continue
            }

            const manifestPath = this.snapshotRestoreManifestPath(journalRoot, operationId)
            const intentPath = this.snapshotRestoreSidecarPath(journalRoot, operationId, 'intent')
            const beforePath = this.snapshotRestoreSidecarPath(journalRoot, operationId, 'before')
            const sourcePath = await this.readSnapshotRestoreManifest(manifestPath, operationId, scope, journalRoot)
            const targetPath = this.operations.resolveTargetPath(scope, sourcePath.sourcePath)
            await this.operations.withPathLocks([targetPath, manifestPath, intentPath, beforePath], async () => {
                await this.operations.assertSourcePathContainsNoSymlinks(scope, sourcePath.sourcePath, { allowMissingLeaf: true })
                const intended = await this.readPrivateSidecar(intentPath)
                if (this.operations.computeChecksum(intended) !== sourcePath.writtenChecksum) {
                    throw this.snapshotRestoreRecoveryError()
                }
                let beforeImage: Buffer | null = null
                if (sourcePath.beforeExists) {
                    beforeImage = await this.readPrivateSidecar(beforePath)
                    if (this.operations.computeChecksum(beforeImage) !== sourcePath.beforeChecksum) {
                        throw this.snapshotRestoreRecoveryError()
                    }
                } else if (group.has('before')) {
                    throw this.snapshotRestoreRecoveryError()
                }

                const currentReferences = this.normalizeReferenceStates(await resolveReferences(sourcePath.sourcePath))
                const outcome = this.resolveSnapshotRestoreWriteOutcome(sourcePath, currentReferences)
                if (outcome === 'unknown') throw this.snapshotRestoreRecoveryError()

                const current = await this.operations.stat(scope, sourcePath.sourcePath)
                if (outcome === 'committed') {
                    if (!current.exists || current.checksum !== sourcePath.writtenChecksum) {
                        const isKnownBeforeImage = sourcePath.beforeExists
                            ? current.exists && current.checksum === sourcePath.beforeChecksum
                            : !current.exists
                        if (current.exists && !isKnownBeforeImage) throw this.snapshotRestoreRecoveryError()
                        await this.operations.write(scope, sourcePath.sourcePath, intended, {
                            expectedChecksum: sourcePath.writtenChecksum,
                            expectedCurrentChecksum: current.checksum,
                            durable: true
                        })
                    }
                } else if (sourcePath.beforeExists) {
                    if (!beforeImage) throw this.snapshotRestoreRecoveryError()
                    if (!current.exists || current.checksum !== sourcePath.beforeChecksum) {
                        if (current.exists && current.checksum !== sourcePath.writtenChecksum) throw this.snapshotRestoreRecoveryError()
                        await this.operations.write(scope, sourcePath.sourcePath, beforeImage, {
                            expectedChecksum: sourcePath.beforeChecksum!,
                            expectedCurrentChecksum: current.checksum,
                            durable: true
                        })
                    }
                } else if (current.exists) {
                    if (current.checksum !== sourcePath.writtenChecksum) throw this.snapshotRestoreRecoveryError()
                    const deleted = await this.operations.deleteIfCurrentChecksum(scope, sourcePath.sourcePath, sourcePath.writtenChecksum)
                    if (!deleted) throw this.snapshotRestoreRecoveryError()
                }

                await this.removeSnapshotRestoreWriteJournal(journalRoot, operationId)
                recoveredCount += 1
            })
        }
        for (const operationId of expectedOperationIds) {
            if (!SNAPSHOT_RESTORE_WRITE_ID_PATTERN.test(operationId)) throw this.snapshotRestoreRecoveryError()
            const manifestStat = await fs
                .lstat(this.snapshotRestoreManifestPath(journalRoot, operationId))
                .catch((error: NodeJS.ErrnoException) => {
                    if (error.code === 'ENOENT') return null
                    throw error
                })
            if (manifestStat) throw this.snapshotRestoreRecoveryError()
        }
        return recoveredCount
    }

    async stageDeleteIfCurrentChecksum(
        scope: PlayCanvasProjectFileScope,
        sourcePath: string,
        expectedCurrentChecksum: string
    ): Promise<StagedPlayCanvasFileDelete | null> {
        const safePath = this.operations.assertSafeRelativePath(sourcePath)
        const [, projectId] = safePath.split('/')
        if (!projectId) {
            throw new MetahubValidationError('PlayCanvas staged file deletion requires a project-scoped path', {
                messageCode: 'playcanvas.files.path.projectMismatch'
            })
        }
        const safeProjectId = this.operations.assertSafeScopeSegment(projectId, 'projectId')
        const absolutePath = this.operations.resolveTargetPath(scope, safePath)
        const stagedDirectory = this.stagedFileDeleteDirectory(scope, safeProjectId)
        const operationId = generateUuidV7()
        const stagedPath = path.join(stagedDirectory, `${operationId}.stage`)
        const manifestPath = path.join(stagedDirectory, `${operationId}.json`)
        const temporaryManifestPath = `${manifestPath}.tmp`
        return this.operations.withPathLocks([absolutePath, stagedPath, manifestPath, temporaryManifestPath], async () => {
            await this.operations.assertResolvedPathWithinBranch(scope, absolutePath, { allowMissing: true })
            await this.operations.assertSourcePathContainsNoSymlinks(scope, safePath, { allowMissingLeaf: true })
            const current = await this.operations.stat(scope, safePath)
            if (!current.exists || current.checksum !== expectedCurrentChecksum) return null

            await fs.mkdir(stagedDirectory, { recursive: true })
            await this.operations.assertResolvedPathWithinBranch(scope, stagedDirectory)
            const manifest: StagedPlayCanvasFileDeleteManifest = {
                version: 1,
                id: operationId,
                projectId: safeProjectId,
                sourcePath: safePath,
                checksum: expectedCurrentChecksum
            }
            const handle = await fs.open(temporaryManifestPath, 'wx', 0o600)
            try {
                await handle.writeFile(`${JSON.stringify(manifest)}\n`, 'utf8')
                await handle.sync()
            } finally {
                await handle.close()
            }
            try {
                // Publish the recovery record before moving the source bytes.
                // A fresh process can then decide to restore or finalize it from
                // the durable database reference state.
                await fs.link(temporaryManifestPath, manifestPath)
                await fs.unlink(temporaryManifestPath)
                await fs.rename(absolutePath, stagedPath)
            } catch (error) {
                const stagedStat = await fs.lstat(stagedPath).catch((statError: NodeJS.ErrnoException) => {
                    if (statError.code === 'ENOENT') return null
                    throw statError
                })
                if (!stagedStat) {
                    await fs.rm(temporaryManifestPath, { force: true }).catch(() => undefined)
                    await fs.rm(manifestPath, { force: true }).catch(() => undefined)
                }
                throw error
            }
            return { scope, sourcePath: safePath, stagedPath, manifestPath, checksum: expectedCurrentChecksum }
        })
    }

    async recoverStagedDeletes(
        scope: PlayCanvasProjectFileScope,
        projectId: string,
        resolveOutcome: (sourcePath: string, checksum: string) => Promise<'committed' | 'rolled_back' | 'unknown'>
    ): Promise<number> {
        const safeProjectId = this.operations.assertSafeScopeSegment(projectId, 'projectId')
        const stagedDirectory = this.stagedFileDeleteDirectory(scope, safeProjectId)
        await this.operations.assertResolvedPathWithinBranch(scope, stagedDirectory, { allowMissing: true })
        const directoryStat = await fs.lstat(stagedDirectory).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!directoryStat) return 0
        if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
            throw new MetahubValidationError('PlayCanvas staged deletion directory is not a regular directory', {
                messageCode: 'playcanvas.files.path.symlinkUnsupported',
                projectId: safeProjectId
            })
        }

        let recoveredCount = 0
        const entries = await fs.readdir(stagedDirectory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
            // Another recovery may finish the same staged delete after our
            // directory check but before enumeration. That is already a safe
            // outcome for this pass; the next lifecycle operation can recover
            // any newly staged entries.
            if (error.code === 'ENOENT') return []
            throw error
        })
        for (const entry of entries) {
            const temporaryMatch = /^([0-9a-f-]{36})\.json\.tmp$/u.exec(entry.name)
            if (temporaryMatch && STAGED_FILE_DELETE_ID_PATTERN.test(temporaryMatch[1]!)) {
                const temporaryPath = path.join(stagedDirectory, entry.name)
                const temporaryStat = await fs.lstat(temporaryPath)
                if (temporaryStat.isSymbolicLink() || !temporaryStat.isFile()) {
                    throw new MetahubValidationError('PlayCanvas staged deletion manifest is not a regular file', {
                        messageCode: 'playcanvas.files.path.symlinkUnsupported',
                        projectId: safeProjectId
                    })
                }
                await fs.rm(temporaryPath, { force: true })
                continue
            }
            const match = /^([0-9a-f-]{36})\.json$/u.exec(entry.name)
            if (!match || !STAGED_FILE_DELETE_ID_PATTERN.test(match[1]!)) continue
            const operationId = match[1]!
            const manifestPath = path.join(stagedDirectory, entry.name)
            const stagedPath = path.join(stagedDirectory, `${operationId}.stage`)
            await this.operations.withPathLocks([manifestPath, stagedPath], async () => {
                const manifestStat = await fs.lstat(manifestPath)
                if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
                    throw new MetahubValidationError('PlayCanvas staged deletion manifest is not a regular file', {
                        messageCode: 'playcanvas.files.path.symlinkUnsupported',
                        projectId: safeProjectId
                    })
                }
                const manifest = this.parseStagedFileDeleteManifest(await fs.readFile(manifestPath, 'utf8'), operationId, safeProjectId)
                const sourcePath = this.operations.assertSafeRelativePath(manifest.sourcePath)
                if (!sourcePath.startsWith(`playcanvas-projects/${safeProjectId}/`)) {
                    throw this.stagedFileDeleteRecoveryError(safeProjectId)
                }

                const stagedStat = await fs.lstat(stagedPath).catch((error: NodeJS.ErrnoException) => {
                    if (error.code === 'ENOENT') return null
                    throw error
                })
                if (stagedStat && (stagedStat.isSymbolicLink() || !stagedStat.isFile())) {
                    throw new MetahubValidationError('PlayCanvas staged file is not a regular file', {
                        messageCode: 'playcanvas.files.path.symlinkUnsupported',
                        projectId: safeProjectId
                    })
                }
                if (stagedStat) {
                    const stagedBytes = await fs.readFile(stagedPath)
                    if (this.operations.computeChecksum(stagedBytes) !== manifest.checksum) {
                        throw this.stagedFileDeleteRecoveryError(safeProjectId)
                    }
                }

                const outcome = await resolveOutcome(sourcePath, manifest.checksum)
                if (outcome === 'unknown') throw this.stagedFileDeleteRecoveryError(safeProjectId)

                const staged = { scope, sourcePath, stagedPath, manifestPath, checksum: manifest.checksum }
                if (outcome === 'committed') {
                    await this.finalizeStagedDeleteUnlocked(staged)
                } else if (stagedStat) {
                    await this.restoreStagedDeleteUnlocked(staged)
                } else {
                    const current = await this.operations.stat(scope, sourcePath)
                    if (!current.exists || current.checksum !== manifest.checksum) {
                        throw this.stagedFileDeleteRecoveryError(safeProjectId)
                    }
                    await this.removeStagedFileDeleteManifest(staged)
                }
                recoveredCount += 1
            })
        }
        return recoveredCount
    }

    async restoreStagedDelete(staged: StagedPlayCanvasFileDelete): Promise<void> {
        const absolutePath = this.operations.resolveTargetPath(staged.scope, staged.sourcePath)
        await this.operations.withPathLocks([absolutePath, staged.stagedPath, staged.manifestPath], () =>
            this.restoreStagedDeleteUnlocked(staged)
        )
    }

    async finalizeStagedDelete(staged: StagedPlayCanvasFileDelete): Promise<void> {
        await this.operations.withPathLocks([staged.stagedPath, staged.manifestPath], () => this.finalizeStagedDeleteUnlocked(staged))
    }

    private async restoreStagedDeleteUnlocked(staged: StagedPlayCanvasFileDelete): Promise<void> {
        const absolutePath = this.operations.resolveTargetPath(staged.scope, staged.sourcePath)
        const stagedStat = await fs.lstat(staged.stagedPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!stagedStat) {
            const current = await this.operations.stat(staged.scope, staged.sourcePath)
            if (current.exists && current.checksum === staged.checksum) {
                await this.removeStagedFileDeleteManifest(staged)
            }
            return
        }
        if (stagedStat.isSymbolicLink() || !stagedStat.isFile()) {
            throw new MetahubValidationError('PlayCanvas staged file is not a regular file', {
                messageCode: 'playcanvas.files.path.symlinkUnsupported'
            })
        }
        const stagedBytes = await fs.readFile(staged.stagedPath)
        if (this.operations.computeChecksum(stagedBytes) !== staged.checksum) {
            throw new MetahubValidationError('PlayCanvas staged file checksum changed before restore', {
                messageCode: 'playcanvas.files.path.currentChecksumMismatch'
            })
        }

        const current = await this.operations.stat(staged.scope, staged.sourcePath)
        if (current.exists) {
            if (current.checksum === staged.checksum) {
                await fs.rm(staged.stagedPath, { force: true })
                await this.removeStagedFileDeleteManifest(staged)
                return
            }
            throw new MetahubValidationError('PlayCanvas restore target changed after file staging', {
                messageCode: 'playcanvas.files.path.currentChecksumMismatch'
            })
        }

        await this.operations.assertParentWithinRoot(staged.scope, absolutePath)
        await fs.mkdir(path.dirname(absolutePath), { recursive: true })
        await this.operations.assertSourcePathContainsNoSymlinks(staged.scope, staged.sourcePath, { allowMissingLeaf: true })
        // A hard link gives restore no-clobber behavior if another writer
        // creates the destination after the checksum check.
        await fs.link(staged.stagedPath, absolutePath)
        await fs.unlink(staged.stagedPath)
        await this.removeStagedFileDeleteManifest(staged)
    }

    private async finalizeStagedDeleteUnlocked(staged: StagedPlayCanvasFileDelete): Promise<void> {
        const stat = await fs.lstat(staged.stagedPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
            throw new MetahubValidationError('PlayCanvas staged file is not a regular file', {
                messageCode: 'playcanvas.files.path.symlinkUnsupported'
            })
        }
        if (stat) await fs.rm(staged.stagedPath, { force: true })
        await this.removeStagedFileDeleteManifest(staged)
    }

    private snapshotRestoreWriteJournalRoot(scope: PlayCanvasProjectFileScope): string {
        return path.join(this.operations.branchRoot(scope), '.trash', 'playcanvas-project-file-restores')
    }

    private snapshotRestoreSidecarPath(journalRoot: string, operationId: string, kind: 'before' | 'intent' | 'manifest'): string {
        const extension = kind === 'manifest' ? 'json' : kind
        return path.join(journalRoot, `${operationId}.${extension}`)
    }

    private async ensureSnapshotRestoreWriteJournalDirectory(scope: PlayCanvasProjectFileScope, journalRoot: string): Promise<void> {
        const branchRoot = this.operations.branchRoot(scope)
        const trashRoot = path.join(branchRoot, '.trash')
        await this.operations.assertResolvedPathWithinBranch(scope, journalRoot, { allowMissing: true })
        await this.ensureDirectoryWithoutSymlinks(trashRoot, false)
        await this.ensureDirectoryWithoutSymlinks(journalRoot, true)
    }

    private async ensureDirectoryWithoutSymlinks(directoryPath: string, requirePrivate: boolean): Promise<void> {
        let stat = await fs.lstat(directoryPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!stat) {
            await fs.mkdir(directoryPath, { mode: 0o700 })
            await syncDirectory(path.dirname(directoryPath))
            stat = await fs.lstat(directoryPath)
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw this.snapshotRestoreRecoveryError()
        if (requirePrivate) this.assertPrivateDirectory(stat)
    }

    private assertPrivateDirectory(stat: Stats): void {
        const currentUserId = typeof process.getuid === 'function' ? process.getuid() : undefined
        if (
            stat.isSymbolicLink() ||
            !stat.isDirectory() ||
            (stat.mode & 0o077) !== 0 ||
            (currentUserId !== undefined && stat.uid !== currentUserId)
        ) {
            throw this.snapshotRestoreRecoveryError()
        }
    }

    private assertPrivateRegularFile(stat: Stats): void {
        const currentUserId = typeof process.getuid === 'function' ? process.getuid() : undefined
        if (
            stat.isSymbolicLink() ||
            !stat.isFile() ||
            stat.nlink !== 1 ||
            (stat.mode & 0o077) !== 0 ||
            (currentUserId !== undefined && stat.uid !== currentUserId)
        ) {
            throw this.snapshotRestoreRecoveryError()
        }
    }

    private async writeExclusivePrivateFile(filePath: string, content: Buffer): Promise<void> {
        const handle = await fs.open(filePath, 'wx', 0o600)
        try {
            await handle.writeFile(content)
            await handle.sync()
        } finally {
            await handle.close()
        }
        this.assertPrivateRegularFile(await fs.lstat(filePath))
    }

    private async writePendingSnapshotRestoreSidecar(targetPath: string, content: Buffer): Promise<void> {
        const pendingPath = `${targetPath}.pending`
        await this.writeExclusivePrivateFile(pendingPath, content)
        await fs.rename(pendingPath, targetPath)
        this.assertPrivateRegularFile(await fs.lstat(targetPath))
    }

    private async readPrivateSidecar(filePath: string): Promise<Buffer> {
        const stat = await fs.lstat(filePath)
        this.assertPrivateRegularFile(stat)
        if (stat.size > PLAYCANVAS_PROJECT_FILE_MAX_BYTES) throw this.snapshotRestoreRecoveryError()
        const content = await fs.readFile(filePath)
        if (content.byteLength > PLAYCANVAS_PROJECT_FILE_MAX_BYTES) throw this.snapshotRestoreRecoveryError()
        return content
    }

    private async readSnapshotRestoreManifest(
        manifestPath: string,
        operationId: string,
        scope: PlayCanvasProjectFileScope,
        journalRoot: string
    ): Promise<SnapshotRestoreWriteManifest> {
        this.assertPrivateRegularFile(await fs.lstat(manifestPath))
        const raw = await fs.readFile(manifestPath)
        if (raw.byteLength > MAX_SNAPSHOT_RESTORE_MANIFEST_BYTES) throw this.snapshotRestoreRecoveryError()
        let value: unknown
        try {
            value = JSON.parse(raw.toString('utf8'))
        } catch {
            throw this.snapshotRestoreRecoveryError()
        }
        const parsed = snapshotRestoreManifestSchema.safeParse(value)
        if (!parsed.success || parsed.data.id !== operationId) throw this.snapshotRestoreRecoveryError()
        let sourcePath: string
        try {
            sourcePath = this.operations.assertSafeRelativePath(parsed.data.sourcePath)
        } catch {
            throw this.snapshotRestoreRecoveryError()
        }
        if (sourcePath !== parsed.data.sourcePath || !sourcePath.startsWith(`playcanvas-projects/${parsed.data.projectId}/`)) {
            throw this.snapshotRestoreRecoveryError()
        }
        await this.operations.assertResolvedPathWithinBranch(scope, journalRoot)
        return parsed.data
    }

    private normalizeReferenceStates(references: readonly PlayCanvasFileReferenceState[]): PlayCanvasFileReferenceState[] {
        if (references.length > MAX_SNAPSHOT_RESTORE_REFERENCE_COUNT) throw this.snapshotRestoreRecoveryError()
        const normalized = references.map((reference) => {
            if (
                (reference.state !== 'ready' && reference.state !== 'missing') ||
                (reference.checksum !== null && !SHA256_PATTERN.test(reference.checksum)) ||
                (reference.state === 'ready' && reference.checksum === null)
            ) {
                throw this.snapshotRestoreRecoveryError()
            }
            return { state: reference.state, checksum: reference.checksum }
        })
        return normalized.sort((left, right) =>
            `${left.state}:${left.checksum ?? ''}`.localeCompare(`${right.state}:${right.checksum ?? ''}`)
        )
    }

    private resolveSnapshotRestoreWriteOutcome(
        manifest: SnapshotRestoreWriteManifest,
        currentReferences: readonly PlayCanvasFileReferenceState[]
    ): 'committed' | 'rolled_back' | 'unknown' {
        if (
            currentReferences.length > 0 &&
            currentReferences.every((reference) => reference.state === 'ready' && reference.checksum === manifest.writtenChecksum)
        ) {
            return 'committed'
        }
        const before = this.normalizeReferenceStates(manifest.beforeReferences)
        if (JSON.stringify(currentReferences) === JSON.stringify(before)) return 'rolled_back'
        return 'unknown'
    }

    private async removeSnapshotRestoreWriteJournal(journalRoot: string, operationId: string): Promise<void> {
        const manifestPath = this.snapshotRestoreManifestPath(journalRoot, operationId)
        const sidecarPaths = [
            this.snapshotRestoreSidecarPath(journalRoot, operationId, 'before'),
            this.snapshotRestoreSidecarPath(journalRoot, operationId, 'intent'),
            `${this.snapshotRestoreSidecarPath(journalRoot, operationId, 'before')}.pending`,
            `${this.snapshotRestoreSidecarPath(journalRoot, operationId, 'intent')}.pending`,
            `${manifestPath}.pending`
        ]
        for (const filePath of [manifestPath, ...sidecarPaths]) {
            const stat = await fs.lstat(filePath).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null
                throw error
            })
            if (stat) this.assertPrivateRegularFile(stat)
        }

        await fs.rm(manifestPath, { force: true })
        await syncDirectory(journalRoot)
        await Promise.all(sidecarPaths.map((filePath) => fs.rm(filePath, { force: true })))
        await syncDirectory(journalRoot)
    }

    private snapshotRestoreManifestPath(journalRoot: string, operationId: string): string {
        return this.snapshotRestoreSidecarPath(journalRoot, operationId, 'manifest')
    }

    private snapshotRestoreRecoveryError(): MetahubDomainError {
        return new MetahubDomainError({
            message: 'PlayCanvas snapshot file restore needs recovery before this metahub can be used',
            statusCode: 503,
            code: 'SCHEMA_SYNC_FAILED',
            details: { messageCode: 'playcanvas.files.transactionRecoveryRequired' }
        })
    }

    private stagedFileDeleteDirectory(scope: PlayCanvasProjectFileScope, projectId: string): string {
        return path.join(this.operations.branchRoot(scope), '.trash', 'playcanvas-project-files', projectId)
    }

    private parseStagedFileDeleteManifest(
        rawManifest: string,
        expectedId: string,
        expectedProjectId: string
    ): StagedPlayCanvasFileDeleteManifest {
        let value: unknown
        try {
            value = JSON.parse(rawManifest)
        } catch {
            throw this.stagedFileDeleteRecoveryError(expectedProjectId)
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw this.stagedFileDeleteRecoveryError(expectedProjectId)
        }
        const manifest = value as Partial<StagedPlayCanvasFileDeleteManifest>
        if (
            manifest.version !== 1 ||
            manifest.id !== expectedId ||
            manifest.projectId !== expectedProjectId ||
            typeof manifest.sourcePath !== 'string' ||
            typeof manifest.checksum !== 'string' ||
            !SHA256_PATTERN.test(manifest.checksum)
        ) {
            throw this.stagedFileDeleteRecoveryError(expectedProjectId)
        }
        return manifest as StagedPlayCanvasFileDeleteManifest
    }

    private async removeStagedFileDeleteManifest(staged: StagedPlayCanvasFileDelete): Promise<void> {
        await this.operations.assertResolvedPathWithinBranch(staged.scope, staged.manifestPath, { allowMissing: true })
        const stat = await fs.lstat(staged.manifestPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!stat) return
        if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new MetahubValidationError('PlayCanvas staged deletion manifest is not a regular file', {
                messageCode: 'playcanvas.files.path.symlinkUnsupported'
            })
        }
        await fs.rm(staged.manifestPath, { force: true })
        await fs.rmdir(path.dirname(staged.manifestPath)).catch(() => undefined)
        await fs.rmdir(path.dirname(path.dirname(staged.manifestPath))).catch(() => undefined)
    }

    private stagedFileDeleteRecoveryError(projectId: string): MetahubDomainError {
        return new MetahubDomainError({
            message: 'PlayCanvas project file deletion needs recovery before this project can be used',
            statusCode: 503,
            code: 'SCHEMA_SYNC_FAILED',
            details: { messageCode: 'playcanvas.files.transactionRecoveryRequired', projectId }
        })
    }
}
