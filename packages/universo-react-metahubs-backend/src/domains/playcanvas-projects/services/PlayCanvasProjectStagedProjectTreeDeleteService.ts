import crypto from 'crypto'
import type { Stats } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { generateUuidV7 } from '@universo-react/utils'
import { MetahubDomainError, MetahubValidationError } from '../../shared/domainErrors'
import { syncDirectory } from './playCanvasProjectStagedDeletePrimitives'
import {
    PLAYCANVAS_PROJECT_SCOPE_SEGMENT_PATTERN,
    SHA256_PATTERN,
    STAGED_FILE_DELETE_ID_PATTERN,
    type PlayCanvasProjectFileScope,
    type PlayCanvasProjectStagedDeleteFileOperations,
    type StagedPlayCanvasProjectTreeDelete
} from './playCanvasProjectStagedDeleteTypes'

interface StagedPlayCanvasProjectTreeDeleteManifest {
    version: 1
    id: string
    projectId: string
    checksum: string
}

export class PlayCanvasProjectStagedProjectTreeDeleteService {
    constructor(private readonly operations: PlayCanvasProjectStagedDeleteFileOperations) {}

    async recoverStagedProjectTreeDeletes(
        scope: PlayCanvasProjectFileScope,
        resolveOutcome: (projectId: string) => Promise<'committed' | 'rolled_back' | 'unknown'>
    ): Promise<number> {
        const stagedDirectory = this.stagedProjectTreeDeleteDirectory(scope)
        await this.operations.assertResolvedPathWithinBranch(scope, stagedDirectory, { allowMissing: true })
        const directoryStat = await fs.lstat(stagedDirectory).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!directoryStat) return 0
        if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
            throw new MetahubValidationError('PlayCanvas staged project tree directory is not a regular directory', {
                messageCode: 'playcanvas.files.path.symlinkUnsupported'
            })
        }

        let recoveredCount = 0
        const entries = await fs.readdir(stagedDirectory, { withFileTypes: true })
        const manifestOperationIds = new Set(
            entries.flatMap((entry) => {
                const match = /^([0-9a-f-]{36})\.json$/u.exec(entry.name)
                return match && STAGED_FILE_DELETE_ID_PATTERN.test(match[1]!) ? [match[1]!] : []
            })
        )
        for (const entry of entries) {
            if (!entry.name.endsWith('.stage')) continue
            const match = /^([0-9a-f-]{36})\.stage$/u.exec(entry.name)
            if (!match || !STAGED_FILE_DELETE_ID_PATTERN.test(match[1]!) || !manifestOperationIds.has(match[1]!)) {
                throw this.stagedProjectTreeDeleteRecoveryError('unknown')
            }
        }

        for (const entry of entries) {
            const temporaryMatch = /^([0-9a-f-]{36})\.json\.tmp$/u.exec(entry.name)
            if (temporaryMatch && STAGED_FILE_DELETE_ID_PATTERN.test(temporaryMatch[1]!)) {
                const temporaryPath = path.join(stagedDirectory, entry.name)
                const temporaryStat = await fs.lstat(temporaryPath)
                if (temporaryStat.isSymbolicLink() || !temporaryStat.isFile()) {
                    throw new MetahubValidationError('PlayCanvas staged project tree manifest is not a regular file', {
                        messageCode: 'playcanvas.files.path.symlinkUnsupported'
                    })
                }
                await fs.rm(temporaryPath, { force: true })
                continue
            }
            const match = /^([0-9a-f-]{36})\.json$/u.exec(entry.name)
            if (!match || !STAGED_FILE_DELETE_ID_PATTERN.test(match[1]!)) continue
            const operationId = match[1]!
            const manifestPath = path.join(stagedDirectory, entry.name)
            const stagedRoot = path.join(stagedDirectory, `${operationId}.stage`)
            await this.operations.withPathLocks([manifestPath, stagedRoot], async () => {
                const manifestStat = await fs.lstat(manifestPath)
                if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
                    throw new MetahubValidationError('PlayCanvas staged project tree manifest is not a regular file', {
                        messageCode: 'playcanvas.files.path.symlinkUnsupported'
                    })
                }
                const manifest = this.parseStagedProjectTreeDeleteManifest(await fs.readFile(manifestPath, 'utf8'), operationId)
                const outcome = await resolveOutcome(manifest.projectId)
                if (outcome === 'unknown') throw this.stagedProjectTreeDeleteRecoveryError(manifest.projectId)

                const staged: StagedPlayCanvasProjectTreeDelete = {
                    scope,
                    projectId: manifest.projectId,
                    activeRoot: path.join(this.operations.playCanvasRoot(scope), manifest.projectId),
                    stagedRoot,
                    manifestPath,
                    checksum: manifest.checksum
                }
                await this.reconcileStagedProjectTreeDelete(staged, outcome)
                recoveredCount += 1
            })
        }
        return recoveredCount
    }

    private stagedProjectTreeDeleteDirectory(scope: PlayCanvasProjectFileScope): string {
        return path.join(this.operations.branchRoot(scope), '.trash', 'playcanvas-project-tree-deletes')
    }

    private async writeStagedProjectTreeDeleteManifest(
        temporaryPath: string,
        manifest: StagedPlayCanvasProjectTreeDeleteManifest
    ): Promise<void> {
        const handle = await fs.open(temporaryPath, 'wx', 0o600)
        try {
            await handle.writeFile(`${JSON.stringify(manifest)}\n`, 'utf8')
            await handle.sync()
        } finally {
            await handle.close()
        }
    }

    private parseStagedProjectTreeDeleteManifest(rawManifest: string, expectedId: string): StagedPlayCanvasProjectTreeDeleteManifest {
        let value: unknown
        try {
            value = JSON.parse(rawManifest)
        } catch {
            throw this.stagedProjectTreeDeleteRecoveryError('unknown')
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw this.stagedProjectTreeDeleteRecoveryError('unknown')
        }
        const manifest = value as Partial<StagedPlayCanvasProjectTreeDeleteManifest>
        if (
            manifest.version !== 1 ||
            manifest.id !== expectedId ||
            typeof manifest.projectId !== 'string' ||
            !PLAYCANVAS_PROJECT_SCOPE_SEGMENT_PATTERN.test(manifest.projectId) ||
            typeof manifest.checksum !== 'string' ||
            !SHA256_PATTERN.test(manifest.checksum)
        ) {
            throw this.stagedProjectTreeDeleteRecoveryError(typeof manifest.projectId === 'string' ? manifest.projectId : 'unknown')
        }
        return manifest as StagedPlayCanvasProjectTreeDeleteManifest
    }

    private async reconcileStagedProjectTreeDelete(
        staged: StagedPlayCanvasProjectTreeDelete,
        outcome: 'committed' | 'rolled_back'
    ): Promise<void> {
        await this.operations.assertResolvedPathWithinRoot(staged.activeRoot, { allowMissing: true })
        await this.operations.assertResolvedPathWithinRoot(staged.stagedRoot, { allowMissing: true })
        const [activeStat, stagedStat] = await Promise.all([
            fs.lstat(staged.activeRoot).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null
                throw error
            }),
            fs.lstat(staged.stagedRoot).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null
                throw error
            })
        ])
        if (outcome === 'committed') {
            if (activeStat) throw this.stagedProjectTreeDeleteRecoveryError(staged.projectId)
            if (stagedStat) {
                if (stagedStat.isSymbolicLink() || !stagedStat.isDirectory()) {
                    throw this.stagedProjectTreeDeleteRecoveryError(staged.projectId)
                }
                await this.operations.assertTreeContainsNoSymlinks(staged.stagedRoot)
                // A committed deletion may have been interrupted during the
                // recursive cleanup. The staged tree is already disposable;
                // do not require its original checksum to retry cleanup.
                await fs.rm(staged.stagedRoot, { force: true, recursive: true })
                await syncDirectory(path.dirname(staged.stagedRoot))
            }
        } else {
            const verifyTree = async (root: string, stat: Stats | null): Promise<string | null> => {
                if (!stat) return null
                if (stat.isSymbolicLink() || !stat.isDirectory()) {
                    throw this.stagedProjectTreeDeleteRecoveryError(staged.projectId)
                }
                await this.operations.assertTreeContainsNoSymlinks(root)
                return this.checksumTree(root)
            }
            const [activeChecksum, stagedChecksum] = await Promise.all([
                verifyTree(staged.activeRoot, activeStat),
                verifyTree(staged.stagedRoot, stagedStat)
            ])
            if (activeChecksum !== null && activeChecksum !== staged.checksum) {
                throw this.stagedProjectTreeDeleteRecoveryError(staged.projectId)
            }
            if (stagedChecksum !== null && stagedChecksum !== staged.checksum) {
                throw this.stagedProjectTreeDeleteRecoveryError(staged.projectId)
            }

            if (stagedStat) {
                if (activeStat) {
                    await fs.rm(staged.stagedRoot, { force: true, recursive: true })
                    await syncDirectory(path.dirname(staged.stagedRoot))
                } else {
                    await fs.rename(staged.stagedRoot, staged.activeRoot)
                    await Promise.all([syncDirectory(path.dirname(staged.stagedRoot)), syncDirectory(path.dirname(staged.activeRoot))])
                }
            } else if (!activeStat) {
                throw this.stagedProjectTreeDeleteRecoveryError(staged.projectId)
            }
        }

        await this.removeStagedProjectTreeDeleteManifest(staged.scope, staged.manifestPath)
    }

    private async removeStagedProjectTreeDeleteManifest(scope: PlayCanvasProjectFileScope, manifestPath: string): Promise<void> {
        await this.operations.assertResolvedPathWithinBranch(scope, manifestPath, { allowMissing: true })
        const stat = await fs.lstat(manifestPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!stat) return
        if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new MetahubValidationError('PlayCanvas staged project tree manifest is not a regular file', {
                messageCode: 'playcanvas.files.path.symlinkUnsupported'
            })
        }
        await fs.rm(manifestPath, { force: true })
        const manifestDirectory = path.dirname(manifestPath)
        await syncDirectory(manifestDirectory)
        await fs
            .rmdir(manifestDirectory)
            .then(() => syncDirectory(path.dirname(manifestDirectory)))
            .catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error
            })
    }

    private stagedProjectTreeDeleteRecoveryError(projectId: string): MetahubDomainError {
        return new MetahubDomainError({
            message: 'PlayCanvas project deletion needs recovery before project files can be used',
            statusCode: 503,
            code: 'SCHEMA_SYNC_FAILED',
            details: { messageCode: 'playcanvas.files.transactionRecoveryRequired', projectId }
        })
    }

    async stageDeleteProjectTree(scope: PlayCanvasProjectFileScope, projectId: string): Promise<StagedPlayCanvasProjectTreeDelete | null> {
        const safeProjectId = this.operations.assertSafeScopeSegment(projectId, 'projectId')
        const activeRoot = path.join(this.operations.playCanvasRoot(scope), safeProjectId)
        const operationId = generateUuidV7()
        const trashRoot = this.stagedProjectTreeDeleteDirectory(scope)
        const stagedRoot = path.join(trashRoot, `${operationId}.stage`)
        const manifestPath = path.join(trashRoot, `${operationId}.json`)
        const temporaryManifestPath = `${manifestPath}.tmp`
        return this.operations.withPathLocks([activeRoot, stagedRoot, manifestPath, temporaryManifestPath], async () => {
            await this.operations.assertResolvedPathWithinRoot(activeRoot, { allowMissing: true })
            const activeStat = await fs.lstat(activeRoot).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null
                throw error
            })
            if (!activeStat) return null
            if (activeStat.isSymbolicLink() || !activeStat.isDirectory()) {
                throw new MetahubValidationError('PlayCanvas project file tree must be a regular directory', {
                    messageCode: activeStat.isSymbolicLink()
                        ? 'playcanvas.files.path.symlinkUnsupported'
                        : 'playcanvas.files.path.notDirectory'
                })
            }
            await this.operations.assertTreeContainsNoSymlinks(activeRoot)
            const checksum = await this.checksumTree(activeRoot)
            await fs.mkdir(trashRoot, { recursive: true })
            await this.operations.assertResolvedPathWithinBranch(scope, trashRoot)
            await Promise.all([
                syncDirectory(trashRoot),
                syncDirectory(path.dirname(trashRoot)),
                syncDirectory(path.dirname(path.dirname(trashRoot)))
            ])
            const manifest: StagedPlayCanvasProjectTreeDeleteManifest = {
                version: 1,
                id: operationId,
                projectId: safeProjectId,
                checksum
            }
            await this.writeStagedProjectTreeDeleteManifest(temporaryManifestPath, manifest)
            try {
                // Persist the recovery record before moving the tree. After a
                // process restart, the database project row decides whether
                // the staged tree must be restored or finalized.
                await fs.link(temporaryManifestPath, manifestPath)
                await fs.unlink(temporaryManifestPath)
                await syncDirectory(trashRoot)
                await fs.rename(activeRoot, stagedRoot)
                await Promise.all([syncDirectory(path.dirname(activeRoot)), syncDirectory(trashRoot)])
            } catch (error) {
                const stagedStat = await fs.lstat(stagedRoot).catch((statError: NodeJS.ErrnoException) => {
                    if (statError.code === 'ENOENT') return null
                    throw statError
                })
                if (!stagedStat) {
                    await fs.rm(temporaryManifestPath, { force: true }).catch(() => undefined)
                    await fs.rm(manifestPath, { force: true }).catch(() => undefined)
                    await syncDirectory(trashRoot).catch(() => undefined)
                }
                throw error
            }
            return { scope, projectId: safeProjectId, activeRoot, stagedRoot, manifestPath, checksum }
        })
    }

    async restoreStagedProjectTreeDelete(staged: StagedPlayCanvasProjectTreeDelete): Promise<void> {
        await this.operations.withPathLocks([staged.activeRoot, staged.stagedRoot, staged.manifestPath], async () => {
            await this.reconcileStagedProjectTreeDelete(staged, 'rolled_back')
        })
    }

    async finalizeStagedProjectTreeDelete(staged: StagedPlayCanvasProjectTreeDelete): Promise<void> {
        await this.operations.withPathLocks([staged.activeRoot, staged.stagedRoot, staged.manifestPath], async () => {
            await this.reconcileStagedProjectTreeDelete(staged, 'committed')
        })
    }

    private async checksumTree(root: string): Promise<string> {
        const digest = crypto.createHash('sha256')
        const updateEntry = (kind: 'd' | 'f', relativePath: string, content?: Buffer): void => {
            const pathBytes = Buffer.from(relativePath, 'utf8')
            const pathLength = Buffer.allocUnsafe(4)
            pathLength.writeUInt32BE(pathBytes.byteLength)
            digest.update(kind, 'utf8')
            digest.update(pathLength)
            digest.update(pathBytes)
            if (content !== undefined) {
                const contentLength = Buffer.allocUnsafe(8)
                contentLength.writeBigUInt64BE(BigInt(content.byteLength))
                digest.update(contentLength)
                digest.update(content)
            }
        }
        const visit = async (directory: string, relativeDirectory: string): Promise<void> => {
            const entries = await fs.readdir(directory, { withFileTypes: true })
            entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
            for (const entry of entries) {
                const absolutePath = path.join(directory, entry.name)
                const relativePath = path.posix.join(relativeDirectory, entry.name)
                if (entry.isSymbolicLink()) {
                    throw new MetahubValidationError('PlayCanvas project file tree cannot contain symbolic links', {
                        messageCode: 'playcanvas.files.path.symlinkUnsupported'
                    })
                }
                if (entry.isDirectory()) {
                    updateEntry('d', relativePath)
                    await visit(absolutePath, relativePath)
                } else if (entry.isFile()) {
                    updateEntry('f', relativePath, await fs.readFile(absolutePath))
                } else {
                    throw new MetahubValidationError('PlayCanvas project tree contains an unsupported entry', {
                        messageCode: 'playcanvas.files.path.notFile'
                    })
                }
            }
        }
        await visit(root, '')
        return digest.digest('hex')
    }
}
