/**
 * Project-file operations for the PlayCanvas compatibility API.
 *
 * Database metadata is updated together with physical file writes and all
 * rollback primitives are inherited from the shared service context.
 */

import { type DbExecutor } from '@universo-react/utils/database'
import { MetahubConflictError, MetahubValidationError } from '../../shared/domainErrors'

import {
    markPlayCanvasAssetFileReferenceMissing,
    markPlayCanvasAssetFileReferenceReady,
    markPlayCanvasProjectFileReferenceMissing,
    markPlayCanvasProjectFileReferenceReady
} from './playCanvasProjectsStore'

import { PlayCanvasProjectsServiceBase } from './playCanvasProjectsServiceBase'
import { decodeStrictBase64 } from './playCanvasProjectsServiceHelpers'
import {
    hasReadyPlayCanvasFileReference,
    notReadyFileReference,
    readyFileReference,
    resolvePlayCanvasFileReferenceOutcome,
    stagePlayCanvasFileDeleteWithOutcome,
    writePlayCanvasFileWithOutcome
} from './playCanvasProjectsServiceTransactionOutcomes'

export class PlayCanvasProjectsServiceFileOperations extends PlayCanvasProjectsServiceBase {
    async readProjectFile(
        metahubId: string,
        projectId: string,
        sourcePath: string,
        _userId: string,
        executor: DbExecutor = this.exec
    ): Promise<{ sourcePath: string; checksum: string; size: number; contentBase64: string }> {
        return this.runProjectLifecycleReadLockedWithExecutor(executor, metahubId, projectId, async (lockedExecutor) => {
            const schemaName = await this.resolveSchemaName(metahubId)
            await this.requireProject(schemaName, projectId, lockedExecutor)
            const safePath = await this.requireProjectMetadataFilePath(schemaName, projectId, sourcePath, lockedExecutor)
            const read = await this.fileService.read({ metahubId, branchSlug: schemaName }, safePath)
            return {
                sourcePath: read.sourcePath,
                checksum: read.checksum,
                size: read.size,
                contentBase64: read.content.toString('base64')
            }
        })
    }

    async readAssetFile(
        metahubId: string,
        projectId: string,
        assetId: string,
        sourcePath: string,
        _userId: string
    ): Promise<{ sourcePath: string; checksum: string; size: number; contentBase64: string }> {
        return this.runProjectLifecycleLocked(metahubId, projectId, async (executor) => {
            const schemaName = await this.resolveSchemaName(metahubId)
            const asset = await this.requireAssetFilePath(schemaName, projectId, assetId, sourcePath, executor)
            const read = await this.fileService.read({ metahubId, branchSlug: schemaName }, sourcePath)
            if (asset.file?.hash && asset.file.hash !== read.checksum) {
                throw new MetahubConflictError('PlayCanvas asset file changed outside the metadata store', {
                    messageCode: 'playcanvas.editorCompatibility.assetFileChecksumMismatch',
                    projectId,
                    assetId,
                    expectedCurrentChecksum: asset.file.hash,
                    actualCurrentChecksum: read.checksum
                })
            }
            return {
                sourcePath: read.sourcePath,
                checksum: read.checksum,
                size: read.size,
                contentBase64: read.content.toString('base64')
            }
        })
    }

    async writeProjectFile(
        metahubId: string,
        projectId: string,
        input: {
            sourcePath: string
            contentBase64: string
            expectedChecksum?: string | null
            expectedCurrentChecksum: string | null
            mime?: string | null
        },
        userId: string
    ): Promise<{ sourcePath: string; checksum: string; size: number; mime: string | null }> {
        return this.runProjectLifecycleLocked(metahubId, projectId, (executor) =>
            this.writeProjectFileUnlocked(metahubId, projectId, input, userId, executor)
        )
    }

    protected async writeProjectFileUnlocked(
        metahubId: string,
        projectId: string,
        input: {
            sourcePath: string
            contentBase64: string
            expectedChecksum?: string | null
            expectedCurrentChecksum: string | null
            mime?: string | null
        },
        userId: string,
        executor: DbExecutor
    ): Promise<{ sourcePath: string; checksum: string; size: number; mime: string | null }> {
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId, executor)
        const safePath = await this.requireProjectMetadataFilePath(schemaName, projectId, input.sourcePath, executor)
        const content = decodeStrictBase64(input.contentBase64)
        const scope = { metahubId, branchSlug: schemaName }
        const previous = await this.readFileForRollback(scope, safePath)
        const written = await writePlayCanvasFileWithOutcome({
            executor,
            fileService: this.fileService,
            scope,
            sourcePath: safePath,
            content,
            options: {
                expectedChecksum: input.expectedChecksum,
                expectedCurrentChecksum: input.expectedCurrentChecksum,
                mime: input.mime
            },
            previous,
            operation: 'project-file-write',
            resolveUnknown: (recoveryExecutor, writtenChecksum, beforeImage) =>
                resolvePlayCanvasFileReferenceOutcome(
                    recoveryExecutor,
                    schemaName,
                    projectId,
                    [beforeImage.exists ? readyFileReference(safePath, beforeImage.file.checksum) : notReadyFileReference(safePath)],
                    [readyFileReference(safePath, writtenChecksum)]
                )
        })
        const marked = await markPlayCanvasProjectFileReferenceReady(executor, schemaName, projectId, safePath, written, userId)
        if (!marked) {
            throw this.metadataUpdateError(projectId, safePath)
        }
        return {
            sourcePath: written.sourcePath,
            checksum: written.checksum,
            size: written.size,
            mime: written.mime
        }
    }

    async writeAssetFile(
        metahubId: string,
        projectId: string,
        assetId: string,
        input: {
            sourcePath: string
            contentBase64: string
            expectedChecksum?: string | null
            expectedCurrentChecksum: string | null
            mime?: string | null
        },
        userId: string
    ): Promise<{ sourcePath: string; checksum: string; size: number; mime: string | null }> {
        return this.runProjectLifecycleLocked(metahubId, projectId, (executor) =>
            this.writeAssetFileUnlocked(metahubId, projectId, assetId, input, userId, executor)
        )
    }

    protected async writeAssetFileUnlocked(
        metahubId: string,
        projectId: string,
        assetId: string,
        input: {
            sourcePath: string
            contentBase64: string
            expectedChecksum?: string | null
            expectedCurrentChecksum: string | null
            mime?: string | null
        },
        userId: string,
        executor: DbExecutor
    ): Promise<{ sourcePath: string; checksum: string; size: number; mime: string | null }> {
        const schemaName = await this.resolveSchemaName(metahubId)
        const asset = await this.requireAssetFilePath(schemaName, projectId, assetId, input.sourcePath, executor)
        const content = decodeStrictBase64(input.contentBase64)
        const scope = { metahubId, branchSlug: schemaName }
        const previous = await this.readFileForRollback(scope, input.sourcePath)
        const written = await writePlayCanvasFileWithOutcome({
            executor,
            fileService: this.fileService,
            scope,
            sourcePath: input.sourcePath,
            content,
            options: {
                expectedChecksum: input.expectedChecksum,
                expectedCurrentChecksum: input.expectedCurrentChecksum,
                mime: input.mime
            },
            previous,
            operation: 'asset-file-write',
            resolveUnknown: (recoveryExecutor, writtenChecksum) =>
                resolvePlayCanvasFileReferenceOutcome(
                    recoveryExecutor,
                    schemaName,
                    projectId,
                    [asset.file?.hash ? readyFileReference(input.sourcePath, asset.file.hash) : notReadyFileReference(input.sourcePath)],
                    [readyFileReference(input.sourcePath, writtenChecksum)]
                )
        })
        const marked = await markPlayCanvasAssetFileReferenceReady(
            executor,
            schemaName,
            projectId,
            assetId,
            input.sourcePath,
            written,
            userId
        )
        if (!marked) {
            throw this.metadataUpdateError(projectId, input.sourcePath)
        }
        return {
            sourcePath: written.sourcePath,
            checksum: written.checksum,
            size: written.size,
            mime: written.mime
        }
    }

    async deleteProjectFile(
        metahubId: string,
        projectId: string,
        sourcePath: string,
        expectedCurrentChecksum: string,
        userId: string
    ): Promise<void> {
        return this.runProjectLifecycleLocked(metahubId, projectId, (executor) =>
            this.deleteProjectFileUnlocked(metahubId, projectId, sourcePath, expectedCurrentChecksum, userId, executor)
        )
    }

    protected async deleteProjectFileUnlocked(
        metahubId: string,
        projectId: string,
        sourcePath: string,
        expectedCurrentChecksum: string,
        userId: string,
        executor: DbExecutor
    ): Promise<void> {
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId, executor)
        const safePath = await this.requireProjectMetadataFilePath(schemaName, projectId, sourcePath, executor)
        const scope = { metahubId, branchSlug: schemaName }
        const markedMissing = await markPlayCanvasProjectFileReferenceMissing(executor, schemaName, projectId, safePath, userId)
        if (!markedMissing) {
            throw this.metadataUpdateError(projectId, safePath)
        }
        const staged = await stagePlayCanvasFileDeleteWithOutcome({
            executor,
            fileService: this.fileService,
            scope,
            sourcePath: safePath,
            expectedChecksum: expectedCurrentChecksum,
            operation: 'project-file-delete',
            resolveUnknown: (recoveryExecutor) =>
                resolvePlayCanvasFileReferenceOutcome(
                    recoveryExecutor,
                    schemaName,
                    projectId,
                    [readyFileReference(safePath, expectedCurrentChecksum)],
                    [notReadyFileReference(safePath)]
                )
        })
        if (!staged) {
            throw new MetahubValidationError('Current file checksum does not match', {
                messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                expectedCurrentChecksum,
                sourcePath: safePath
            })
        }
    }

    async deleteAssetFile(
        metahubId: string,
        projectId: string,
        assetId: string,
        sourcePath: string,
        expectedCurrentChecksum: string,
        userId: string
    ): Promise<void> {
        return this.runProjectLifecycleLocked(metahubId, projectId, (executor) =>
            this.deleteAssetFileUnlocked(metahubId, projectId, assetId, sourcePath, expectedCurrentChecksum, userId, executor)
        )
    }

    protected async deleteAssetFileUnlocked(
        metahubId: string,
        projectId: string,
        assetId: string,
        sourcePath: string,
        expectedCurrentChecksum: string,
        userId: string,
        executor: DbExecutor
    ): Promise<void> {
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireAssetFilePath(schemaName, projectId, assetId, sourcePath, executor)
        const scope = { metahubId, branchSlug: schemaName }
        const markedMissing = await markPlayCanvasAssetFileReferenceMissing(executor, schemaName, projectId, assetId, sourcePath, userId)
        if (!markedMissing) {
            throw this.metadataUpdateError(projectId, sourcePath)
        }
        if (await hasReadyPlayCanvasFileReference(executor, schemaName, projectId, sourcePath)) return
        const staged = await stagePlayCanvasFileDeleteWithOutcome({
            executor,
            fileService: this.fileService,
            scope,
            sourcePath,
            expectedChecksum: expectedCurrentChecksum,
            operation: 'asset-file-delete',
            resolveUnknown: (recoveryExecutor) =>
                resolvePlayCanvasFileReferenceOutcome(
                    recoveryExecutor,
                    schemaName,
                    projectId,
                    [readyFileReference(sourcePath, expectedCurrentChecksum)],
                    [notReadyFileReference(sourcePath)]
                )
        })
        if (!staged) {
            throw new MetahubValidationError('Current file checksum does not match', {
                messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                expectedCurrentChecksum,
                sourcePath
            })
        }
    }
}
