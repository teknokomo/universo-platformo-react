import type { PlayCanvasAsset, PlayCanvasEditorScenePayload, PlayCanvasFileReference } from '@universo-react/types'
import { createHash } from 'node:crypto'
import {
    PLAYCANVAS_PROJECT_FILE_ROOT,
    PLAYCANVAS_SCRIPT_SOURCEFILE_METADATA_KEY,
    isPlayCanvasGeneratedArtifactFileReference,
    isPlayCanvasScenePayloadFileReference,
    isPlayCanvasScriptFileReference,
    playCanvasEditorScenePayloadSchema
} from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'

import { MetahubConflictError, MetahubValidationError } from '../../shared/domainErrors'

import {
    assertSafeRelativePlayCanvasProjectPath,
    type PlayCanvasProjectFileReadResult,
    type PlayCanvasProjectFileScope,
    type PlayCanvasProjectFileService
} from './PlayCanvasProjectFileService'
import {
    hasReadyPlayCanvasFileReference,
    notReadyFileReference,
    readyFileReference,
    resolvePlayCanvasFileReferenceOutcome,
    stagePlayCanvasFileDeleteWithOutcome,
    writePlayCanvasFileWithOutcome
} from './playCanvasProjectsServiceTransactionOutcomes'
import {
    deletePlayCanvasAssetsByIds,
    invalidatePlayCanvasGeneratedArtifactsForScripts,
    listPlayCanvasGeneratedArtifactFilesForScriptAssetIds,
    listPlayCanvasScenes,
    listPlayCanvasScriptAssetsBySourceFileId,
    markPlayCanvasPublicationManifestsStale,
    updatePlayCanvasAssetFileState,
    upsertPlayCanvasScriptAsset,
    type PlayCanvasScriptAssetSourceLink
} from './playCanvasProjectsStore'
import { parseNativeSceneScriptBindings } from './playCanvasProjectsServiceSceneBindings'
import {
    parsePlayCanvasSourceFileAttributes,
    type ParsedPlayCanvasSourceFile,
    type ParsedPlayCanvasSourceFileScript
} from './playCanvasScriptSourceParser'

export type PlayCanvasSourceLinkedAssetWrite = {
    assetId: string
    file: PlayCanvasFileReference
    expectedVersion: number
    previous: { exists: true; file: PlayCanvasProjectFileReadResult } | { exists: false }
}

export type WrittenPlayCanvasSourceLinkedAsset = PlayCanvasSourceLinkedAssetWrite & {
    expectedWrittenChecksum: string
    expectedWrittenSize: number
    expectedWrittenMime: string | null
}

export type PlayCanvasScriptAssetDependency = {
    scriptAssetId: string
    assetId: string
    scriptName: string
}

export type PreparedPlayCanvasSourceFileScriptWrite = {
    links: PlayCanvasScriptAssetSourceLink[]
    parsed: ParsedPlayCanvasSourceFile
    assetWrites: PlayCanvasSourceLinkedAssetWrite[]
}

const emptyParsedSourceFile = (): ParsedPlayCanvasSourceFile => ({
    scripts: {},
    parsedAttributes: {},
    parseStatus: 'ready',
    parseDiagnostics: null
})

const uniqueLinkedAssets = (links: readonly PlayCanvasScriptAssetSourceLink[]): Array<PlayCanvasAsset & { version: number }> => {
    const assets = new Map<string, PlayCanvasAsset & { version: number }>()
    for (const link of links) assets.set(link.sourceAsset.id, link.sourceAsset)
    return [...assets.values()]
}

const linkedAssetFile = (projectId: string, stableSourceFileId: string, asset: PlayCanvasAsset): PlayCanvasFileReference | null => {
    const metadata = asset.metadata as Record<string, unknown>
    if (asset.type !== 'script' || metadata[PLAYCANVAS_SCRIPT_SOURCEFILE_METADATA_KEY] !== stableSourceFileId) {
        throw new MetahubValidationError('PlayCanvas sourcefile script asset link is incomplete', {
            messageCode: 'playcanvas.scriptAssets.sourceFileLinkInvalid',
            assetId: asset.id,
            sourceFileId: stableSourceFileId
        })
    }
    if (!asset.file) return null
    const file = asset.file
    const safePath = assertSafeRelativePlayCanvasProjectPath(file.path)
    if (
        !safePath.startsWith(`${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/assets/`) ||
        !isPlayCanvasScriptFileReference({ path: safePath, mime: file.mime })
    ) {
        throw new MetahubValidationError('PlayCanvas linked script asset must reference a JavaScript asset file', {
            messageCode: 'playcanvas.files.role.assetScriptMismatch',
            assetId: asset.id
        })
    }
    return { ...file, path: safePath }
}

export const preparePlayCanvasSourceFileScriptWrite = async (input: {
    executor: DbExecutor
    schemaName: string
    projectId: string
    stableSourceFileId: string
    sourcePath: string
    content: string
    scope: PlayCanvasProjectFileScope
    fileService: PlayCanvasProjectFileService
}): Promise<PreparedPlayCanvasSourceFileScriptWrite> => {
    const links = await listPlayCanvasScriptAssetsBySourceFileId(
        input.executor,
        input.schemaName,
        input.projectId,
        input.stableSourceFileId
    )
    if (links.length === 0) {
        return { links: [], parsed: emptyParsedSourceFile(), assetWrites: [] }
    }

    const parsed = await parsePlayCanvasSourceFileAttributes(input.content, input.sourcePath)
    const assetWrites: PlayCanvasSourceLinkedAssetWrite[] = []
    for (const asset of uniqueLinkedAssets(links)) {
        const file = linkedAssetFile(input.projectId, input.stableSourceFileId, asset)
        if (!file) {
            throw new MetahubValidationError('PlayCanvas sourcefile script asset link is incomplete', {
                messageCode: 'playcanvas.scriptAssets.sourceFileLinkInvalid',
                assetId: asset.id,
                sourceFileId: input.stableSourceFileId
            })
        }
        const stat = await input.fileService.stat(input.scope, file.path)
        if (file.hash) {
            if (!stat.exists || stat.checksum !== file.hash) {
                throw new MetahubValidationError('PlayCanvas linked script asset source checksum mismatch', {
                    messageCode: 'playcanvas.publish.scriptSourceChecksumMismatch',
                    projectId: input.projectId,
                    assetId: asset.id
                })
            }
        } else if (stat.exists) {
            throw new MetahubValidationError('PlayCanvas linked script asset source checksum is missing', {
                messageCode: 'playcanvas.publish.scriptSourceChecksumMismatch',
                projectId: input.projectId,
                assetId: asset.id
            })
        }
        const previous = stat.exists
            ? { exists: true as const, file: await input.fileService.read(input.scope, file.path) }
            : { exists: false as const }
        assetWrites.push({ assetId: asset.id, file, expectedVersion: asset.version, previous })
    }
    return { links, parsed, assetWrites }
}

export const writePlayCanvasSourceLinkedAssetFiles = async (input: {
    executor: DbExecutor
    schemaName: string
    projectId: string
    content: string
    scope: PlayCanvasProjectFileScope
    fileService: PlayCanvasProjectFileService
    assetWrites: readonly PlayCanvasSourceLinkedAssetWrite[]
    writtenAssets: WrittenPlayCanvasSourceLinkedAsset[]
}): Promise<void> => {
    const content = Buffer.from(input.content, 'utf8')
    const expectedWrittenChecksum = createHash('sha256').update(content).digest('hex')
    for (const assetWrite of input.assetWrites) {
        const expectedWrittenMime = assetWrite.file.mime ?? 'text/javascript'
        // Journal before invoking the filesystem: write() can replace the
        // target and then fail while reading or verifying the completed file.
        input.writtenAssets.push({
            ...assetWrite,
            expectedWrittenChecksum,
            expectedWrittenSize: content.byteLength,
            expectedWrittenMime
        })
        await writePlayCanvasFileWithOutcome({
            executor: input.executor,
            fileService: input.fileService,
            scope: input.scope,
            sourcePath: assetWrite.file.path,
            content,
            options: {
                expectedChecksum: null,
                expectedCurrentChecksum: assetWrite.previous.exists ? assetWrite.previous.file.checksum : null,
                mime: expectedWrittenMime
            },
            previous: assetWrite.previous,
            operation: 'source-linked-script-asset-write',
            resolveUnknown: (recoveryExecutor, writtenChecksum, beforeImage) =>
                resolvePlayCanvasFileReferenceOutcome(
                    recoveryExecutor,
                    input.schemaName,
                    input.projectId,
                    [
                        beforeImage.exists
                            ? readyFileReference(assetWrite.file.path, beforeImage.file.checksum)
                            : notReadyFileReference(assetWrite.file.path)
                    ],
                    [readyFileReference(assetWrite.file.path, writtenChecksum)]
                )
        })
    }
}

const sceneDependencyCheckFailed = (input: { projectId: string; sceneId: string; sourcePath?: string | null; reason: string }): never => {
    throw new MetahubConflictError('Cannot verify PlayCanvas script dependencies in canonical scene data', {
        messageCode: 'playcanvas.scriptAssets.sceneDependencyCheckFailed',
        projectId: input.projectId,
        sceneId: input.sceneId,
        sourcePath: input.sourcePath ?? null,
        reason: input.reason
    })
}

const readCanonicalScenePayload = async (input: {
    scene: { id: string; payload?: Record<string, unknown> | null; payloadFile?: PlayCanvasFileReference | null }
    projectId: string
    scope: PlayCanvasProjectFileScope
    fileService: PlayCanvasProjectFileService
}): Promise<PlayCanvasEditorScenePayload | null> => {
    let rawPayload: unknown = input.scene.payload ?? null
    const fileReference = input.scene.payloadFile
    if (fileReference) {
        const sourcePath = fileReference.path
        if (
            !sourcePath ||
            !sourcePath.startsWith(`${PLAYCANVAS_PROJECT_FILE_ROOT}/${input.projectId}/scenes/`) ||
            !isPlayCanvasScenePayloadFileReference(fileReference)
        ) {
            sceneDependencyCheckFailed({
                projectId: input.projectId,
                sceneId: input.scene.id,
                sourcePath: sourcePath ?? null,
                reason: 'invalidSceneFileReference'
            })
        }
        let file: PlayCanvasProjectFileReadResult
        try {
            file = await input.fileService.read(input.scope, sourcePath)
        } catch {
            return sceneDependencyCheckFailed({
                projectId: input.projectId,
                sceneId: input.scene.id,
                sourcePath,
                reason: 'sceneFileUnavailable'
            })
        }
        if (fileReference.hash && fileReference.hash !== file.checksum) {
            sceneDependencyCheckFailed({
                projectId: input.projectId,
                sceneId: input.scene.id,
                sourcePath,
                reason: 'sceneFileChecksumMismatch'
            })
        }
        try {
            rawPayload = JSON.parse(file.content.toString('utf8')) as unknown
        } catch {
            sceneDependencyCheckFailed({
                projectId: input.projectId,
                sceneId: input.scene.id,
                sourcePath,
                reason: 'invalidSceneJson'
            })
        }
    }
    if (rawPayload === null) return null
    const parsed = playCanvasEditorScenePayloadSchema.safeParse(rawPayload)
    if (parsed.success === false) {
        return sceneDependencyCheckFailed({
            projectId: input.projectId,
            sceneId: input.scene.id,
            sourcePath: fileReference?.path,
            reason: 'unsupportedScenePayload'
        })
    }
    return parsed.data
}

/** Fails closed when canonical scene JSON still references a script asset being removed. */
export const assertPlayCanvasScriptAssetsNotReferencedByScenes = async (input: {
    executor: DbExecutor
    schemaName: string
    projectId: string
    scope: PlayCanvasProjectFileScope
    fileService: PlayCanvasProjectFileService
    scriptAssets: readonly PlayCanvasScriptAssetDependency[]
}): Promise<void> => {
    if (input.scriptAssets.length === 0) return
    const assetIdsByName = new Map<string, string[]>()
    for (const asset of input.scriptAssets) {
        const assetIds = assetIdsByName.get(asset.scriptName) ?? []
        assetIds.push(asset.scriptAssetId)
        assetIdsByName.set(asset.scriptName, assetIds)
    }
    const scenes = await listPlayCanvasScenes(input.executor, input.schemaName, input.projectId)
    for (const scene of scenes) {
        const payload = await readCanonicalScenePayload({ ...input, scene })
        if (!payload) continue
        let bindings: ReturnType<typeof parseNativeSceneScriptBindings>['bindings'] = []
        try {
            bindings = parseNativeSceneScriptBindings(payload, scene.id).bindings
        } catch {
            sceneDependencyCheckFailed({
                projectId: input.projectId,
                sceneId: scene.id,
                sourcePath: scene.payloadFile?.path,
                reason: 'unsupportedSceneScriptBindings'
            })
        }
        const dependencies = bindings.flatMap((binding) => {
            const scriptAssetIds = assetIdsByName.get(binding.scriptName)
            return scriptAssetIds
                ? [{ sceneId: scene.id, sceneEntityStableId: binding.sceneEntityStableId, scriptName: binding.scriptName, scriptAssetIds }]
                : []
        })
        if (dependencies.length > 0) {
            throw new MetahubConflictError('PlayCanvas script assets are still referenced by canonical scene JSON', {
                messageCode: 'playcanvas.scriptAssets.sceneDependencyExists',
                projectId: input.projectId,
                dependencies
            })
        }
    }
}

const parsedScriptForLink = (
    parsed: ParsedPlayCanvasSourceFile,
    link: PlayCanvasScriptAssetSourceLink
): {
    script: ParsedPlayCanvasSourceFileScript | null
    parseStatus: 'ready' | 'publishBlocking'
    diagnostics: Record<string, unknown> | null
} => {
    const script = parsed.scripts[link.scriptName] ?? null
    if (!script) {
        return {
            script: null,
            parseStatus: 'publishBlocking',
            diagnostics: {
                ...(parsed.parseDiagnostics ?? {}),
                missingScript: true,
                sourceFileId: link.sourceAsset.metadata[PLAYCANVAS_SCRIPT_SOURCEFILE_METADATA_KEY]
            }
        }
    }
    return {
        script,
        parseStatus: parsed.parseStatus === 'ready' && script.attributesInvalid.length === 0 ? 'ready' : 'publishBlocking',
        diagnostics: parsed.parseDiagnostics
    }
}

export const persistPlayCanvasSourceFileScriptWrite = async (input: {
    executor: DbExecutor
    schemaName: string
    projectId: string
    prepared: PreparedPlayCanvasSourceFileScriptWrite
    writtenAssets: readonly WrittenPlayCanvasSourceLinkedAsset[]
    userId: string
}): Promise<void> => {
    for (const assetWrite of input.writtenAssets) {
        const updated = await updatePlayCanvasAssetFileState(
            input.executor,
            input.schemaName,
            input.projectId,
            assetWrite.assetId,
            {
                file: {
                    ...assetWrite.file,
                    hash: assetWrite.expectedWrittenChecksum,
                    size: assetWrite.expectedWrittenSize,
                    mime: assetWrite.expectedWrittenMime,
                    status: 'ready'
                },
                status: 'ready',
                expectedVersion: assetWrite.expectedVersion
            },
            input.userId
        )
        if (!updated) {
            throw new MetahubConflictError('PlayCanvas linked script asset changed during sourcefile write', {
                messageCode: 'playcanvas.editorCompatibility.replayRejected',
                projectId: input.projectId,
                assetId: assetWrite.assetId
            })
        }
    }

    for (const link of input.prepared.links) {
        const parsedScript = parsedScriptForLink(input.prepared.parsed, link)
        const saved = await upsertPlayCanvasScriptAsset(
            input.executor,
            input.schemaName,
            input.projectId,
            {
                id: link.id,
                assetId: link.assetId,
                moduleId: link.moduleId ?? null,
                moduleCodename: link.moduleCodename ?? null,
                moduleSourcePath: link.moduleSourcePath ?? null,
                scriptName: link.scriptName,
                scriptKind: link.scriptKind,
                parsedAttributes: parsedScript.script?.attributes ?? {},
                parseStatus: parsedScript.parseStatus,
                parseDiagnostics: parsedScript.diagnostics,
                expectedVersion: link.version
            },
            input.userId
        )
        if (!saved) {
            throw new MetahubConflictError('PlayCanvas linked script asset changed during sourcefile write', {
                messageCode: 'playcanvas.editorCompatibility.replayRejected',
                projectId: input.projectId,
                scriptAssetId: link.id
            })
        }
    }

    await invalidatePlayCanvasGeneratedArtifactsForScripts(
        input.executor,
        input.schemaName,
        input.projectId,
        input.prepared.links.map((link) => link.id),
        input.userId
    )
    if (input.prepared.links.length > 0) {
        await markPlayCanvasPublicationManifestsStale(input.executor, input.schemaName, input.projectId, input.userId)
    }
}

export const deletePlayCanvasSourceFileScriptAssets = async (input: {
    executor: DbExecutor
    schemaName: string
    projectId: string
    stableSourceFileId: string
    userId: string
    scope: PlayCanvasProjectFileScope
    fileService: PlayCanvasProjectFileService
}): Promise<void> => {
    const links = await listPlayCanvasScriptAssetsBySourceFileId(
        input.executor,
        input.schemaName,
        input.projectId,
        input.stableSourceFileId
    )
    if (links.length > 0) {
        await assertPlayCanvasScriptAssetsNotReferencedByScenes({
            executor: input.executor,
            schemaName: input.schemaName,
            projectId: input.projectId,
            scope: input.scope,
            fileService: input.fileService,
            scriptAssets: links.map((link) => ({ scriptAssetId: link.id, assetId: link.assetId, scriptName: link.scriptName }))
        })
    }
    const filesToDelete = new Map<string, PlayCanvasFileReference>()
    for (const asset of uniqueLinkedAssets(links)) {
        const file = linkedAssetFile(input.projectId, input.stableSourceFileId, asset)
        if (file) filesToDelete.set(file.path, file)
    }
    const generatedArtifacts = await listPlayCanvasGeneratedArtifactFilesForScriptAssetIds(
        input.executor,
        input.schemaName,
        input.projectId,
        links.map((link) => link.id)
    )
    for (const artifact of generatedArtifacts) {
        const file = artifact.outputFile
        const safePath = assertSafeRelativePlayCanvasProjectPath(file.path)
        if (
            !safePath.startsWith(`${PLAYCANVAS_PROJECT_FILE_ROOT}/${input.projectId}/generated/`) ||
            !isPlayCanvasGeneratedArtifactFileReference({ path: safePath, mime: file.mime })
        ) {
            throw new MetahubValidationError('PlayCanvas generated artifact path is not owned by the sourcefile project', {
                messageCode: 'playcanvas.files.role.generatedArtifactMismatch',
                projectId: input.projectId,
                sourceFileId: input.stableSourceFileId
            })
        }
        filesToDelete.set(safePath, { ...file, path: safePath })
    }

    for (const file of filesToDelete.values()) {
        const previous = await input.fileService.read(input.scope, file.path).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!previous) continue
        const expectedChecksum = file.hash ?? previous.checksum
        if (previous.checksum !== expectedChecksum) {
            throw new MetahubValidationError('PlayCanvas source-linked file current checksum does not match', {
                messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                projectId: input.projectId,
                sourceFileId: input.stableSourceFileId,
                sourcePath: file.path
            })
        }
    }

    const linkedAssets = uniqueLinkedAssets(links)
    if (linkedAssets.length === 0) return
    const deletedAssets = await deletePlayCanvasAssetsByIds(
        input.executor,
        input.schemaName,
        input.projectId,
        linkedAssets.map((asset) => asset.id),
        input.userId,
        linkedAssets.map((asset) => ({ id: asset.id, version: asset.version }))
    )
    if (deletedAssets.length !== linkedAssets.length) {
        throw new MetahubConflictError('PlayCanvas linked script asset changed during sourcefile delete', {
            messageCode: 'playcanvas.editorCompatibility.replayRejected',
            projectId: input.projectId,
            sourceFileId: input.stableSourceFileId
        })
    }

    for (const file of filesToDelete.values()) {
        const previous = await input.fileService.read(input.scope, file.path).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!previous || (await hasReadyPlayCanvasFileReference(input.executor, input.schemaName, input.projectId, file.path))) continue
        const expectedChecksum = file.hash ?? previous.checksum
        const staged = await stagePlayCanvasFileDeleteWithOutcome({
            executor: input.executor,
            fileService: input.fileService,
            scope: input.scope,
            sourcePath: file.path,
            expectedChecksum,
            operation: 'source-linked-script-file-delete',
            resolveUnknown: (recoveryExecutor) =>
                resolvePlayCanvasFileReferenceOutcome(
                    recoveryExecutor,
                    input.schemaName,
                    input.projectId,
                    [readyFileReference(file.path, expectedChecksum)],
                    [notReadyFileReference(file.path)]
                )
        })
        if (!staged) {
            throw new MetahubValidationError('PlayCanvas source-linked file checksum changed before deletion', {
                messageCode: 'playcanvas.files.path.currentChecksumMismatch',
                projectId: input.projectId,
                sourceFileId: input.stableSourceFileId
            })
        }
    }
}
