import { PlayCanvasProjectStagedFileRecoveryService } from './PlayCanvasProjectStagedFileRecoveryService'
import { PlayCanvasProjectStagedProjectTreeDeleteService } from './PlayCanvasProjectStagedProjectTreeDeleteService'
import type {
    PlayCanvasFileReferenceState,
    PlayCanvasProjectFileScope,
    PlayCanvasProjectStagedDeleteFileOperations,
    StagedPlayCanvasFileDelete,
    StagedPlayCanvasProjectTreeDelete,
    StagedPlayCanvasSnapshotRestoreWrite
} from './playCanvasProjectStagedDeleteTypes'

export type {
    PlayCanvasFileReferenceState,
    PlayCanvasProjectFileScope,
    PlayCanvasProjectStagedDeleteFileOperations,
    StagedPlayCanvasFileDelete,
    StagedPlayCanvasProjectTreeDelete,
    StagedPlayCanvasSnapshotRestoreWrite
} from './playCanvasProjectStagedDeleteTypes'

export class PlayCanvasProjectStagedDeleteService {
    private readonly operations: PlayCanvasProjectStagedDeleteFileOperations
    private readonly fileRecovery: PlayCanvasProjectStagedFileRecoveryService
    private readonly projectTreeDelete: PlayCanvasProjectStagedProjectTreeDeleteService

    constructor(operations: PlayCanvasProjectStagedDeleteFileOperations) {
        this.operations = operations
        this.fileRecovery = new PlayCanvasProjectStagedFileRecoveryService(this.operations)
        this.projectTreeDelete = new PlayCanvasProjectStagedProjectTreeDeleteService(this.operations)
    }

    async stageSnapshotRestoreWrite(
        scope: PlayCanvasProjectFileScope,
        sourcePath: string,
        intendedContent: Buffer,
        beforeReferences: readonly PlayCanvasFileReferenceState[]
    ): Promise<StagedPlayCanvasSnapshotRestoreWrite> {
        return this.fileRecovery.stageSnapshotRestoreWrite(scope, sourcePath, intendedContent, beforeReferences)
    }

    async recoverSnapshotRestoreWrites(
        scope: PlayCanvasProjectFileScope,
        resolveReferences: (sourcePath: string) => Promise<readonly PlayCanvasFileReferenceState[]>,
        expectedOperationIds: readonly string[] = []
    ): Promise<number> {
        return this.fileRecovery.recoverSnapshotRestoreWrites(scope, resolveReferences, expectedOperationIds)
    }

    stageDeleteIfCurrentChecksum(
        scope: PlayCanvasProjectFileScope,
        sourcePath: string,
        expectedCurrentChecksum: string
    ): Promise<StagedPlayCanvasFileDelete | null> {
        return this.fileRecovery.stageDeleteIfCurrentChecksum(scope, sourcePath, expectedCurrentChecksum)
    }

    recoverStagedDeletes(
        scope: PlayCanvasProjectFileScope,
        projectId: string,
        resolveOutcome: (sourcePath: string, checksum: string) => Promise<'committed' | 'rolled_back' | 'unknown'>
    ): Promise<number> {
        return this.fileRecovery.recoverStagedDeletes(scope, projectId, resolveOutcome)
    }

    recoverStagedProjectTreeDeletes(
        scope: PlayCanvasProjectFileScope,
        resolveOutcome: (projectId: string) => Promise<'committed' | 'rolled_back' | 'unknown'>
    ): Promise<number> {
        return this.projectTreeDelete.recoverStagedProjectTreeDeletes(scope, resolveOutcome)
    }

    restoreStagedDelete(staged: StagedPlayCanvasFileDelete): Promise<void> {
        return this.fileRecovery.restoreStagedDelete(staged)
    }

    finalizeStagedDelete(staged: StagedPlayCanvasFileDelete): Promise<void> {
        return this.fileRecovery.finalizeStagedDelete(staged)
    }

    stageDeleteProjectTree(scope: PlayCanvasProjectFileScope, projectId: string): Promise<StagedPlayCanvasProjectTreeDelete | null> {
        return this.projectTreeDelete.stageDeleteProjectTree(scope, projectId)
    }

    restoreStagedProjectTreeDelete(staged: StagedPlayCanvasProjectTreeDelete): Promise<void> {
        return this.projectTreeDelete.restoreStagedProjectTreeDelete(staged)
    }

    finalizeStagedProjectTreeDelete(staged: StagedPlayCanvasProjectTreeDelete): Promise<void> {
        return this.projectTreeDelete.finalizeStagedProjectTreeDelete(staged)
    }
}
