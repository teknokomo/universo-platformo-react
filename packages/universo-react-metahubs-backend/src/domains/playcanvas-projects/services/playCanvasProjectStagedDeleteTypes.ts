export interface PlayCanvasProjectFileScope {
    metahubId: string
    branchSlug: string
}

export interface StagedPlayCanvasFileDelete {
    scope: PlayCanvasProjectFileScope
    sourcePath: string
    stagedPath: string
    manifestPath: string
    checksum: string
}

export interface StagedPlayCanvasProjectTreeDelete {
    scope: PlayCanvasProjectFileScope
    projectId: string
    activeRoot: string
    stagedRoot: string
    manifestPath: string
    checksum: string
}

export interface PlayCanvasFileReferenceState {
    state: 'ready' | 'missing'
    checksum: string | null
}

export interface StagedPlayCanvasSnapshotRestoreWrite {
    operationId: string
    sourcePath: string
    projectId: string
    beforeChecksum: string | null
    beforeContent: Buffer | null
}

type PathCheckOptions = { allowMissing?: boolean }

type SourcePathCheckOptions = { allowMissingLeaf?: boolean }

export interface PlayCanvasProjectStagedDeleteFileOperations {
    assertSafeRelativePath(value: string): string
    assertSafeScopeSegment(value: string, label: string): string
    branchRoot(scope: PlayCanvasProjectFileScope): string
    playCanvasRoot(scope: PlayCanvasProjectFileScope): string
    resolveTargetPath(scope: PlayCanvasProjectFileScope, sourcePath: string): string
    read(scope: PlayCanvasProjectFileScope, sourcePath: string): Promise<{ content: Buffer; checksum: string }>
    stat(scope: PlayCanvasProjectFileScope, sourcePath: string): Promise<{ exists: boolean; checksum: string | null }>
    computeChecksum(content: Buffer | string): string
    write(
        scope: PlayCanvasProjectFileScope,
        sourcePath: string,
        content: Buffer,
        options: { expectedChecksum: string; expectedCurrentChecksum: string | null; durable: true }
    ): Promise<unknown>
    deleteIfCurrentChecksum(scope: PlayCanvasProjectFileScope, sourcePath: string, checksum: string): Promise<boolean>
    assertResolvedPathWithinBranch(scope: PlayCanvasProjectFileScope, absolutePath: string, options?: PathCheckOptions): Promise<void>
    assertResolvedPathWithinRoot(absolutePath: string, options?: PathCheckOptions): Promise<void>
    assertParentWithinRoot(scope: PlayCanvasProjectFileScope, absolutePath: string): Promise<void>
    assertSourcePathContainsNoSymlinks(
        scope: PlayCanvasProjectFileScope,
        sourcePath: string,
        options?: SourcePathCheckOptions
    ): Promise<void>
    assertTreeContainsNoSymlinks(absolutePath: string): Promise<void>
    withPathLocks<T>(absolutePaths: readonly string[], work: () => Promise<T>): Promise<T>
}

export const PLAYCANVAS_PROJECT_SCOPE_SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/

export const STAGED_FILE_DELETE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export const SHA256_PATTERN = /^[0-9a-f]{64}$/
