/**
 * Durable source-file operations for the PlayCanvas compatibility API.
 *
 * Source files have a separate storage namespace and metadata lifecycle, so
 * their validation and rollback flow is kept separate from generic assets.
 */
import { createHash } from 'node:crypto'
import type {
    PlayCanvasEditorCompatibilitySourceFileDocument,
    PlayCanvasEditorCompatibilitySourceFileSummary,
    PlayCanvasSourceFile
} from '@universo-react/types'
import { PLAYCANVAS_EDITOR_BRIDGE_SESSION_TTL_MS, PLAYCANVAS_PROJECT_FILE_ROOT } from '@universo-react/types'

import { type DbExecutor } from '@universo-react/utils/database'
import { generateUuidV7 } from '@universo-react/utils'
import { MetahubConflictError, MetahubDomainError, MetahubValidationError } from '../../shared/domainErrors'

import { PlayCanvasEditorBridgeSessionService } from './PlayCanvasEditorBridgeSessionService'
import {
    findPlayCanvasSourceFileByStableId,
    findPlayCanvasSourceFileByStableIdIncludingDeleted,
    listPlayCanvasSourceFiles,
    upsertPlayCanvasSourceFile,
    softDeletePlayCanvasSourceFileByStableId
} from './playCanvasProjectsStore'

import { PlayCanvasProjectsServicePublication } from './playCanvasProjectsServicePublication'
import { assertEditorAssetName } from './playCanvasProjectsServiceAssetHelpers'
import {
    deletePlayCanvasSourceFileScriptAssets,
    persistPlayCanvasSourceFileScriptWrite,
    preparePlayCanvasSourceFileScriptWrite,
    writePlayCanvasSourceLinkedAssetFiles,
    type WrittenPlayCanvasSourceLinkedAsset
} from './playCanvasProjectsServiceSourceFileScripts'
import {
    hasReadyPlayCanvasFileReference,
    notReadyFileReference,
    readyFileReference,
    resolvePlayCanvasFileReferenceOutcome,
    stagePlayCanvasFileDeleteWithOutcome,
    writePlayCanvasFileWithOutcome
} from './playCanvasProjectsServiceTransactionOutcomes'
import {
    COMPATIBILITY_SOURCEFILE_WRITE_COMMAND_TYPE,
    COMPATIBILITY_SOURCEFILE_DELETE_COMMAND_TYPE,
    normalizeEditorSourceFilePath,
    normalizeEditorSourceFileStableId,
    getEditorSourceFileName,
    hashEditorCompatibilityReplayFingerprint,
    compatibilitySourceFileSessionId,
    isEditorCompatibilitySourceFileDocument,
    isEditorCompatibilitySourceFileDeleteResult
} from './playCanvasProjectsServiceHelpers'

export class PlayCanvasProjectsServiceSourceFiles extends PlayCanvasProjectsServicePublication {
    async listEditorCompatibilitySourceFiles(
        metahubId: string,
        projectId: string,
        _userId: string
    ): Promise<PlayCanvasEditorCompatibilitySourceFileSummary[]> {
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId)
        const sourceFiles = await listPlayCanvasSourceFiles(this.exec, schemaName, projectId)
        return sourceFiles.map((sourceFile) => ({
            id: sourceFile.stableSourceFileId,
            path: sourceFile.file.path,
            filename: sourceFile.name,
            name: sourceFile.name,
            hash: sourceFile.file.hash ?? sourceFile.checksum ?? null,
            size: sourceFile.file.size ?? null,
            mime: sourceFile.file.mime ?? 'text/javascript',
            updatedAt: null
        }))
    }

    async readEditorCompatibilitySourceFile(
        metahubId: string,
        projectId: string,
        sourceFileId: string,
        _userId: string
    ): Promise<PlayCanvasEditorCompatibilitySourceFileDocument> {
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId)
        const stableSourceFileId = normalizeEditorSourceFileStableId(sourceFileId)
        const sourceFile = await findPlayCanvasSourceFileByStableId(this.exec, schemaName, projectId, stableSourceFileId)
        if (!sourceFile) {
            throw new MetahubValidationError('PlayCanvas sourcefile was not found', {
                messageCode: 'playcanvas.sourcefiles.notFound',
                sourceFileId
            })
        }
        const sourcePath = this.assertSourceFileReference(projectId, sourceFile.file)?.path
        if (!sourcePath) {
            throw new MetahubValidationError('PlayCanvas sourcefile metadata does not reference a source file', {
                messageCode: 'playcanvas.files.role.sourcefileMismatch',
                sourceFileId
            })
        }
        const read = await this.fileService.read({ metahubId, branchSlug: schemaName }, sourcePath)
        const content = read.content.toString('utf8')
        return {
            id: sourceFile.stableSourceFileId,
            path: sourcePath,
            name: sourceFile.name,
            content,
            hash: read.checksum,
            size: read.size,
            mime: sourceFile.file.mime ?? 'text/javascript',
            updatedAt: null
        }
    }

    async writeEditorCompatibilitySourceFile(
        metahubId: string,
        projectId: string,
        sourceFileId: string,
        input: {
            requestId: string
            path: string
            name?: string
            content: string
            expectedCurrentChecksum?: string | null
        },
        userId: string
    ): Promise<PlayCanvasEditorCompatibilitySourceFileDocument> {
        const writtenLinkedAssets: WrittenPlayCanvasSourceLinkedAsset[] = []
        const result = await this.runProjectLifecycleLocked(metahubId, projectId, (executor) =>
            this.writeEditorCompatibilitySourceFileUnlocked(
                metahubId,
                projectId,
                sourceFileId,
                input,
                userId,
                executor,
                writtenLinkedAssets
            )
        )
        return result
    }

    protected async writeEditorCompatibilitySourceFileUnlocked(
        metahubId: string,
        projectId: string,
        sourceFileId: string,
        input: {
            requestId: string
            path: string
            name?: string
            content: string
            expectedCurrentChecksum?: string | null
        },
        userId: string,
        executor: DbExecutor,
        writtenLinkedAssets: WrittenPlayCanvasSourceLinkedAsset[]
    ): Promise<PlayCanvasEditorCompatibilitySourceFileDocument> {
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId, executor)
        const stableSourceFileId = normalizeEditorSourceFileStableId(sourceFileId)
        const sourcePath = normalizeEditorSourceFilePath(projectId, stableSourceFileId, input.path, this.fileService)
        const sessionService = new PlayCanvasEditorBridgeSessionService()
        const replayInput = {
            sessionId: compatibilitySourceFileSessionId({ metahubId, projectId, sourceFileId: stableSourceFileId, userId }),
            metahubId,
            projectId,
            requestId: input.requestId,
            commandType: COMPATIBILITY_SOURCEFILE_WRITE_COMMAND_TYPE,
            fingerprint: hashEditorCompatibilityReplayFingerprint({
                path: sourcePath,
                name: input.name ?? null,
                content: input.content,
                expectedCurrentChecksum: input.expectedCurrentChecksum
            }),
            expiresAt: Date.now() + PLAYCANVAS_EDITOR_BRIDGE_SESSION_TTL_MS,
            userId
        }
        const claimed = await sessionService.claimReplay(executor, schemaName, replayInput)
        if (!claimed) {
            const storedResponse = await sessionService.readReplayResponse(executor, schemaName, replayInput)
            if (storedResponse?.status === 'completed' && isEditorCompatibilitySourceFileDocument(storedResponse.response)) {
                return storedResponse.response
            }
            if (storedResponse && sessionService.isReplayClaimRecoverable(storedResponse)) {
                const existing = await findPlayCanvasSourceFileByStableId(executor, schemaName, projectId, stableSourceFileId)
                const currentPath = existing?.file?.path
                if (existing && currentPath === sourcePath && existing.file.hash) {
                    const currentFile = await this.fileService.read({ metahubId, branchSlug: schemaName }, sourcePath).catch(() => null)
                    const expectedContent = Buffer.from(input.content, 'utf8')
                    const expectedChecksum = createHash('sha256').update(expectedContent).digest('hex')
                    if (
                        currentFile &&
                        currentFile.checksum === expectedChecksum &&
                        currentFile.content.equals(expectedContent) &&
                        existing.file.hash === expectedChecksum
                    ) {
                        const response = {
                            id: stableSourceFileId,
                            path: sourcePath,
                            name: existing.name,
                            content: input.content,
                            hash: expectedChecksum,
                            size: expectedContent.length,
                            mime: existing.file.mime ?? 'text/javascript',
                            updatedAt: null
                        } satisfies PlayCanvasEditorCompatibilitySourceFileDocument
                        const completed = await sessionService.completeReplay(executor, schemaName, {
                            ...replayInput,
                            response,
                            userId
                        })
                        if (!completed) {
                            throw new MetahubDomainError({
                                message: 'PlayCanvas Editor compatibility sourcefile write replay response could not be recorded',
                                statusCode: 503,
                                code: 'SCHEMA_SYNC_FAILED',
                                details: {
                                    messageCode: 'playcanvas.editorCompatibility.replayCompletionFailed',
                                    requestId: input.requestId
                                }
                            })
                        }
                        return response
                    }
                }
            }
            throw new MetahubConflictError('PlayCanvas Editor compatibility sourcefile write replay is already in progress', {
                messageCode: 'playcanvas.editorCompatibility.replayRejected',
                requestId: input.requestId
            })
        }

        let mutationCommitted = false
        let replayClaimReleased = false
        let preparedMetadataVersion: number | null = null
        let previousSourceFile: PlayCanvasSourceFile | null = null
        const scope = { metahubId, branchSlug: schemaName }
        const releaseReplayClaim = async () => {
            if (replayClaimReleased) return
            replayClaimReleased = true
            await sessionService.releaseReplay(executor, schemaName, replayInput).catch(() => undefined)
        }
        try {
            const existing = await findPlayCanvasSourceFileByStableId(executor, schemaName, projectId, stableSourceFileId)
            previousSourceFile = existing
            const existingSourcePath = existing ? this.assertSourceFileReference(projectId, existing.file)?.path ?? null : null
            const requestedName = input.name?.trim() ? assertEditorAssetName(input.name) : null
            const name =
                existing && existingSourcePath === sourcePath
                    ? requestedName ?? existing.name
                    : requestedName ?? getEditorSourceFileName(stableSourceFileId, sourcePath)
            const prepared = await preparePlayCanvasSourceFileScriptWrite({
                executor,
                schemaName,
                projectId,
                stableSourceFileId,
                sourcePath,
                content: input.content,
                scope,
                fileService: this.fileService
            })
            const sourceFileIdForStorage = existing?.id ?? generateUuidV7()
            // During a rename the durable row keeps pointing at the old path
            // until the new bytes are written and committed. A crash therefore
            // leaves either the old complete file or a safe orphaned new file,
            // never a metadata row whose only file path is missing.
            const metadataSourcePath = existing && existingSourcePath && existingSourcePath !== sourcePath ? existingSourcePath : sourcePath
            const initialFile = {
                provider: 'local',
                root: PLAYCANVAS_PROJECT_FILE_ROOT,
                path: metadataSourcePath,
                hash: existing?.file.hash ?? input.expectedCurrentChecksum ?? null,
                size: existing?.file.size ?? null,
                mime: existing?.file.mime ?? 'text/javascript',
                status: existing?.file.status ?? 'missing'
            } satisfies PlayCanvasSourceFile['file']
            this.assertSourceFileReference(projectId, initialFile)
            const metadata = await upsertPlayCanvasSourceFile(
                executor,
                schemaName,
                projectId,
                {
                    id: sourceFileIdForStorage,
                    stableSourceFileId,
                    name,
                    virtualPath: [name],
                    file: initialFile,
                    scriptKind: existing?.scriptKind ?? 'esm',
                    checksum: initialFile.hash ?? null,
                    parsedAttributes: prepared.parsed.parsedAttributes,
                    parseStatus: 'missing',
                    parseDiagnostics: prepared.parsed.parseDiagnostics,
                    publish: existing?.publish ?? true,
                    expectedVersion: existing?.version
                },
                userId
            )
            if (!metadata) {
                throw this.metadataUpdateError(projectId, sourcePath)
            }
            preparedMetadataVersion = metadata.version
            const previous = await this.readFileForRollback(scope, sourcePath)
            let finalMime = initialFile.mime ?? 'text/javascript'
            let oldSourceFileChecksum: string | null = null
            let written: { sourcePath: string; checksum: string; size: number; mime: string | null }
            if (existing && existingSourcePath && existingSourcePath !== sourcePath) {
                if (input.expectedCurrentChecksum === null) {
                    throw new MetahubValidationError('Current file checksum does not match', {
                        messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                        expectedCurrentChecksum: null,
                        actualCurrentChecksum: existing.file.hash,
                        sourceFileId: stableSourceFileId
                    })
                }
                const previousSource = await this.readFileForRollback(scope, existingSourcePath)
                const expectedChecksum = input.expectedCurrentChecksum ?? existing.file.hash
                if (!previousSource.exists || !expectedChecksum || previousSource.file.checksum !== expectedChecksum) {
                    throw new MetahubValidationError('Current file checksum does not match', {
                        messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                        expectedCurrentChecksum: expectedChecksum ?? null,
                        actualCurrentChecksum: previousSource.exists ? previousSource.file.checksum : null,
                        sourceFileId: stableSourceFileId
                    })
                }
                oldSourceFileChecksum = previousSource.file.checksum
                // Keep the old path intact until the new metadata is durable.
                written = await writePlayCanvasFileWithOutcome({
                    executor,
                    fileService: this.fileService,
                    scope,
                    sourcePath,
                    content: Buffer.from(input.content, 'utf8'),
                    options: { expectedChecksum: null, expectedCurrentChecksum: null, mime: 'text/javascript' },
                    previous,
                    operation: 'sourcefile-path-write',
                    resolveUnknown: (recoveryExecutor, writtenChecksum) =>
                        resolvePlayCanvasFileReferenceOutcome(
                            recoveryExecutor,
                            schemaName,
                            projectId,
                            [readyFileReference(existingSourcePath, previousSource.file.checksum), notReadyFileReference(sourcePath)],
                            [notReadyFileReference(existingSourcePath), readyFileReference(sourcePath, writtenChecksum)]
                        )
                })
            } else {
                written = await writePlayCanvasFileWithOutcome({
                    executor,
                    fileService: this.fileService,
                    scope,
                    sourcePath,
                    content: Buffer.from(input.content, 'utf8'),
                    options: {
                        expectedChecksum: null,
                        expectedCurrentChecksum: input.expectedCurrentChecksum ?? null,
                        mime: 'text/javascript'
                    },
                    previous,
                    operation: 'sourcefile-write',
                    resolveUnknown: (recoveryExecutor, writtenChecksum, beforeImage) =>
                        resolvePlayCanvasFileReferenceOutcome(
                            recoveryExecutor,
                            schemaName,
                            projectId,
                            [
                                beforeImage.exists
                                    ? readyFileReference(sourcePath, beforeImage.file.checksum)
                                    : notReadyFileReference(sourcePath)
                            ],
                            [readyFileReference(sourcePath, writtenChecksum)]
                        )
                })
            }
            finalMime = written.mime ?? 'text/javascript'
            await writePlayCanvasSourceLinkedAssetFiles({
                executor,
                schemaName,
                projectId,
                content: input.content,
                scope,
                fileService: this.fileService,
                assetWrites: prepared.assetWrites,
                writtenAssets: writtenLinkedAssets
            })
            const finalFile = {
                ...initialFile,
                path: sourcePath,
                hash: written.checksum,
                size: written.size,
                mime: finalMime,
                status: 'ready'
            } satisfies PlayCanvasSourceFile['file']
            const finalized = await upsertPlayCanvasSourceFile(
                executor,
                schemaName,
                projectId,
                {
                    id: metadata.id,
                    stableSourceFileId,
                    name,
                    virtualPath: [name],
                    file: finalFile,
                    scriptKind: metadata.scriptKind,
                    checksum: written.checksum,
                    parsedAttributes: prepared.parsed.parsedAttributes,
                    parseStatus: prepared.parsed.parseStatus,
                    parseDiagnostics: prepared.parsed.parseDiagnostics,
                    publish: metadata.publish,
                    expectedVersion: metadata.version
                },
                userId
            )
            if (!finalized) {
                throw this.metadataUpdateError(projectId, sourcePath)
            }
            preparedMetadataVersion = finalized.version
            await persistPlayCanvasSourceFileScriptWrite({
                executor,
                schemaName,
                projectId,
                prepared,
                writtenAssets: writtenLinkedAssets,
                userId
            })
            if (existingSourcePath && existingSourcePath !== sourcePath && oldSourceFileChecksum) {
                const oldFileStillReferenced = await hasReadyPlayCanvasFileReference(executor, schemaName, projectId, existingSourcePath)
                if (!oldFileStillReferenced) {
                    const staged = await stagePlayCanvasFileDeleteWithOutcome({
                        executor,
                        fileService: this.fileService,
                        scope,
                        sourcePath: existingSourcePath,
                        expectedChecksum: oldSourceFileChecksum,
                        operation: 'sourcefile-old-path-delete',
                        resolveUnknown: (recoveryExecutor) =>
                            resolvePlayCanvasFileReferenceOutcome(
                                recoveryExecutor,
                                schemaName,
                                projectId,
                                [readyFileReference(existingSourcePath, oldSourceFileChecksum!)],
                                [notReadyFileReference(existingSourcePath)]
                            )
                    })
                    if (!staged) {
                        throw new MetahubValidationError('PlayCanvas sourcefile old path changed before cleanup', {
                            messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                            sourceFileId: stableSourceFileId
                        })
                    }
                }
            }
            mutationCommitted = true
            const response = {
                id: stableSourceFileId,
                path: written.sourcePath,
                name,
                content: input.content,
                hash: written.checksum,
                size: written.size,
                mime: written.mime ?? 'text/javascript',
                updatedAt: null
            } satisfies PlayCanvasEditorCompatibilitySourceFileDocument
            let completed: boolean
            try {
                completed = await sessionService.completeReplay(executor, schemaName, {
                    ...replayInput,
                    response,
                    userId
                })
            } catch (error) {
                if (typeof this.exec.transaction === 'function') {
                    mutationCommitted = false
                }
                throw error
            }
            if (!completed) {
                if (typeof this.exec.transaction === 'function') {
                    mutationCommitted = false
                }
                throw new MetahubDomainError({
                    message: 'PlayCanvas Editor compatibility sourcefile write replay response could not be recorded',
                    statusCode: 503,
                    code: 'SCHEMA_SYNC_FAILED',
                    details: {
                        messageCode: 'playcanvas.editorCompatibility.replayCompletionFailed',
                        requestId: input.requestId
                    }
                })
            }
            return response
        } catch (error) {
            if (!mutationCommitted) {
                try {
                    if (preparedMetadataVersion !== null) {
                        await this.markSourceFileMetadataMissingAfterWriteFailure(
                            schemaName,
                            projectId,
                            sourcePath,
                            stableSourceFileId,
                            userId,
                            previousSourceFile,
                            preparedMetadataVersion,
                            executor
                        ).catch(() => undefined)
                    }
                } finally {
                    await releaseReplayClaim()
                }
            }
            throw error
        }
    }

    async deleteEditorCompatibilitySourceFile(
        metahubId: string,
        projectId: string,
        sourceFileId: string,
        input: { requestId: string; expectedCurrentChecksum?: string | null },
        userId: string
    ): Promise<{ id: string; deleted: true }> {
        return this.runProjectLifecycleLocked(metahubId, projectId, (executor) =>
            this.deleteEditorCompatibilitySourceFileUnlocked(metahubId, projectId, sourceFileId, input, userId, executor)
        )
    }

    protected async deleteEditorCompatibilitySourceFileUnlocked(
        metahubId: string,
        projectId: string,
        sourceFileId: string,
        input: { requestId: string; expectedCurrentChecksum?: string | null },
        userId: string,
        executor: DbExecutor
    ): Promise<{ id: string; deleted: true }> {
        if (!input.expectedCurrentChecksum) {
            throw new MetahubValidationError('Current file checksum is required', {
                messageCode: 'playcanvas.files.path.currentChecksumRequired',
                sourceFileId
            })
        }
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId, executor)
        if (typeof executor.transaction !== 'function') {
            throw new MetahubDomainError({
                message: 'PlayCanvas Editor sourcefile deletion requires a transactional database executor',
                statusCode: 503,
                code: 'SCHEMA_SYNC_FAILED',
                details: { messageCode: 'playcanvas.editorCompatibility.sourcefileDeleteTransactionRequired', projectId }
            })
        }
        const stableSourceFileId = normalizeEditorSourceFileStableId(sourceFileId)
        const sessionService = new PlayCanvasEditorBridgeSessionService()
        const replayInput = {
            sessionId: compatibilitySourceFileSessionId({ metahubId, projectId, sourceFileId: stableSourceFileId, userId }),
            metahubId,
            projectId,
            requestId: input.requestId,
            commandType: COMPATIBILITY_SOURCEFILE_DELETE_COMMAND_TYPE,
            fingerprint: hashEditorCompatibilityReplayFingerprint({
                expectedCurrentChecksum: input.expectedCurrentChecksum
            }),
            expiresAt: Date.now() + PLAYCANVAS_EDITOR_BRIDGE_SESSION_TTL_MS,
            userId
        }
        const claimed = await sessionService.claimReplay(executor, schemaName, replayInput)
        if (!claimed) {
            const storedResponse = await sessionService.readReplayResponse(executor, schemaName, replayInput)
            if (storedResponse?.status === 'completed' && isEditorCompatibilitySourceFileDeleteResult(storedResponse.response)) {
                return storedResponse.response
            }
            if (storedResponse && sessionService.isReplayClaimRecoverable(storedResponse)) {
                const existing = await findPlayCanvasSourceFileByStableIdIncludingDeleted(
                    executor,
                    schemaName,
                    projectId,
                    stableSourceFileId
                )
                if (existing?.isDeleted && existing.isMetahubDeleted) {
                    const response = { id: stableSourceFileId, deleted: true } as const
                    const completed = await sessionService.completeReplay(executor, schemaName, {
                        ...replayInput,
                        response,
                        userId
                    })
                    if (!completed) {
                        throw new MetahubDomainError({
                            message: 'PlayCanvas Editor compatibility sourcefile delete replay response could not be recorded',
                            statusCode: 503,
                            code: 'SCHEMA_SYNC_FAILED',
                            details: {
                                messageCode: 'playcanvas.editorCompatibility.replayCompletionFailed',
                                requestId: input.requestId
                            }
                        })
                    }
                    return response
                }
            }
            throw new MetahubConflictError('PlayCanvas Editor compatibility sourcefile delete replay is already in progress', {
                messageCode: 'playcanvas.editorCompatibility.replayRejected',
                requestId: input.requestId
            })
        }

        let mutationCommitted = false
        let replayClaimReleased = false
        const releaseReplayClaim = async () => {
            if (replayClaimReleased) return
            replayClaimReleased = true
            await sessionService.releaseReplay(executor, schemaName, replayInput).catch(() => undefined)
        }
        try {
            const sourceFile = await findPlayCanvasSourceFileByStableId(executor, schemaName, projectId, stableSourceFileId)
            if (!sourceFile) {
                throw new MetahubValidationError('PlayCanvas sourcefile was not found', {
                    messageCode: 'playcanvas.sourcefiles.notFound',
                    sourceFileId
                })
            }
            const sourcePath = sourceFile.file.path
            const safePath = this.assertSourceFileReference(projectId, sourceFile.file)?.path ?? null
            if (!safePath) {
                throw new MetahubValidationError('PlayCanvas sourcefile metadata does not reference a source file', {
                    messageCode: 'playcanvas.files.role.sourcefileMismatch',
                    sourceFileId
                })
            }
            const scope = { metahubId, branchSlug: schemaName }
            const previous = await this.readFileForRollback(scope, safePath)
            if (!previous.exists || previous.file.checksum !== input.expectedCurrentChecksum) {
                throw new MetahubValidationError('Current file checksum does not match', {
                    messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                    expectedCurrentChecksum: input.expectedCurrentChecksum,
                    sourcePath: safePath
                })
            }
            const deleted = await softDeletePlayCanvasSourceFileByStableId(
                executor,
                schemaName,
                projectId,
                stableSourceFileId,
                userId,
                sourceFile.version
            )
            if (!deleted) {
                throw this.metadataUpdateError(projectId, sourcePath)
            }
            await deletePlayCanvasSourceFileScriptAssets({
                executor,
                schemaName,
                projectId,
                stableSourceFileId,
                userId,
                scope,
                fileService: this.fileService
            })
            if (!(await hasReadyPlayCanvasFileReference(executor, schemaName, projectId, safePath))) {
                const staged = await stagePlayCanvasFileDeleteWithOutcome({
                    executor,
                    fileService: this.fileService,
                    scope,
                    sourcePath: safePath,
                    expectedChecksum: input.expectedCurrentChecksum,
                    operation: 'sourcefile-delete',
                    resolveUnknown: (recoveryExecutor) =>
                        resolvePlayCanvasFileReferenceOutcome(
                            recoveryExecutor,
                            schemaName,
                            projectId,
                            [readyFileReference(safePath, input.expectedCurrentChecksum!)],
                            [notReadyFileReference(safePath)]
                        )
                })
                if (!staged) {
                    throw new MetahubValidationError('PlayCanvas sourcefile checksum changed before deletion', {
                        messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                        sourceFileId: stableSourceFileId
                    })
                }
            }
            mutationCommitted = true
            const response = { id: stableSourceFileId, deleted: true } as const
            let completed: boolean
            try {
                completed = await sessionService.completeReplay(executor, schemaName, {
                    ...replayInput,
                    response,
                    userId
                })
            } catch (error) {
                if (typeof this.exec.transaction === 'function') {
                    mutationCommitted = false
                }
                throw error
            }
            if (!completed) {
                if (typeof this.exec.transaction === 'function') {
                    mutationCommitted = false
                }
                throw new MetahubDomainError({
                    message: 'PlayCanvas Editor compatibility sourcefile delete replay response could not be recorded',
                    statusCode: 503,
                    code: 'SCHEMA_SYNC_FAILED',
                    details: {
                        messageCode: 'playcanvas.editorCompatibility.replayCompletionFailed',
                        requestId: input.requestId
                    }
                })
            }
            return response
        } catch (error) {
            if (!mutationCommitted) {
                await releaseReplayClaim()
            }
            throw error
        }
    }
}
