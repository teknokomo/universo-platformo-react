/**
 * Scene aggregate operations for the PlayCanvas compatibility service.
 *
 * This layer owns scene persistence and the Editor scene payload contract;
 * project lifecycle and physical file primitives come from its ancestors.
 */
import type { PlayCanvasFileReference, PlayCanvasEditorScenePayload, PlayCanvasScene } from '@universo-react/types'
import {
    CodenameVLCSchema,
    PLAYCANVAS_EDITOR_BRIDGE_SESSION_TTL_MS,
    PLAYCANVAS_PROJECT_FILE_ROOT,
    playCanvasEditorCompatibilityLocalizedStringSchema
} from '@universo-react/types'

import { playCanvasEditorScenePayloadSchema } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils/database'
import { createCodenameVLC, createLocalizedContent, generateUuidV7, isUuidV7 } from '@universo-react/utils'
import { MetahubConflictError, MetahubDomainError, MetahubValidationError } from '../../shared/domainErrors'
import { assertPlayCanvasProjectMimeForPath } from './PlayCanvasProjectFileService'
import { PlayCanvasEditorBridgeSessionService } from './PlayCanvasEditorBridgeSessionService'
import {
    findPlayCanvasScene,
    listPlayCanvasScenes,
    listPlayCanvasSceneScriptBindings,
    listPlayCanvasScriptAssetsWithSource,
    markPlayCanvasProjectFileReferenceReady,
    markPlayCanvasPublicationManifestsStale,
    softDeletePlayCanvasSceneScriptBinding,
    upsertPlayCanvasScene,
    upsertPlayCanvasSceneScriptBinding
} from './playCanvasProjectsStore'

import { PlayCanvasProjectsServiceProject } from './playCanvasProjectsServiceProject'
import { parseNativeSceneScriptBindings } from './playCanvasProjectsServiceSceneBindings'
import { isCurrentChecksumMismatch, log } from './playCanvasProjectsServiceCommon'
import {
    notReadyFileReference,
    readyFileReference,
    resolvePlayCanvasFileReferenceOutcome,
    writePlayCanvasFileWithOutcome
} from './playCanvasProjectsServiceTransactionOutcomes'
import {
    COMPATIBILITY_SCENE_SAVE_COMMAND_TYPE,
    assertPlayCanvasProjectPayload,
    areEditorSceneMetadataEqual,
    areEditorScenePayloadsEqual,
    normalizeEditorCompatibilityScenePayloadForSave,
    hashEditorCompatibilityReplayFingerprint,
    compatibilitySceneSaveSessionId,
    isEditorCompatibilitySceneSaveResult
} from './playCanvasProjectsServiceHelpers'

type EditorSceneMetadataInput = {
    codename?: PlayCanvasScene['codename']
    displayName?: PlayCanvasScene['displayName']
}

export interface EditorSceneBindingReconcileContext {
    /** Direct binding writes may supply their stable route id to the canonical reconciliation. */
    preferredBindingIds?: ReadonlyMap<string, string>
    /** Relational-only entity links are preserved alongside the canonical executable fields. */
    platformoEntityIds?: ReadonlyMap<string, string | null>
}

const normalizeEditorSceneMetadataInput = (input: EditorSceneMetadataInput): EditorSceneMetadataInput => ({
    ...(input.codename === undefined ? {} : { codename: CodenameVLCSchema.parse(input.codename) }),
    ...(input.displayName === undefined ? {} : { displayName: playCanvasEditorCompatibilityLocalizedStringSchema.parse(input.displayName) })
})

export class PlayCanvasProjectsServiceScenes extends PlayCanvasProjectsServiceProject {
    async listScenes(
        metahubId: string,
        projectId: string,
        _userId: string,
        executor: DbExecutor = this.exec
    ): Promise<(PlayCanvasScene & { version: number })[]> {
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId, executor)
        return listPlayCanvasScenes(executor, schemaName, projectId)
    }

    async getScene(
        metahubId: string,
        projectId: string,
        sceneId: string,
        _userId: string,
        executor: DbExecutor = this.exec
    ): Promise<PlayCanvasScene & { version: number }> {
        const schemaName = await this.resolveSchemaName(metahubId)
        const scene = await findPlayCanvasScene(executor, schemaName, projectId, sceneId)
        if (!scene) {
            throw new MetahubValidationError('PlayCanvas scene was not found', {
                messageCode: 'playcanvas.scenes.notFound',
                sceneId
            })
        }
        return scene
    }

    async readEditorScene(
        metahubId: string,
        projectId: string,
        sceneId: string,
        userId: string,
        executor: DbExecutor = this.exec
    ): Promise<{ scene: PlayCanvasScene & { version: number }; payload: PlayCanvasEditorScenePayload | null }> {
        return this.runProjectLifecycleReadLockedWithExecutor(executor, metahubId, projectId, async (lockedExecutor) => {
            const scene = await this.getScene(metahubId, projectId, sceneId, userId, lockedExecutor)
            if (!scene.payloadFile?.path) {
                if (!scene.payload) {
                    return { scene, payload: null }
                }
                const parsed = playCanvasEditorScenePayloadSchema.safeParse(scene.payload)
                if (!parsed.success) {
                    throw new MetahubValidationError('PlayCanvas editor scene payload is not supported', {
                        messageCode: 'playcanvas.editor.scenePayloadUnsupported'
                    })
                }
                return { scene, payload: parsed.data }
            }

            const file = await this.readProjectFile(metahubId, projectId, scene.payloadFile.path, userId, lockedExecutor)
            const persistedChecksums = [scene.checksum, scene.payloadFile.hash].filter(
                (checksum): checksum is string => typeof checksum === 'string' && checksum.length > 0
            )
            if (persistedChecksums.length === 0 || persistedChecksums.some((checksum) => checksum !== file.checksum)) {
                throw new MetahubValidationError('Current file checksum does not match', {
                    messageCode: 'playcanvas.files.path.currentChecksumMismatch'
                })
            }

            let raw: unknown
            try {
                raw = JSON.parse(Buffer.from(file.contentBase64, 'base64').toString('utf8')) as unknown
            } catch {
                throw new MetahubValidationError('PlayCanvas editor scene payload is not supported', {
                    messageCode: 'playcanvas.editor.scenePayloadUnsupported'
                })
            }
            const parsed = playCanvasEditorScenePayloadSchema.safeParse(raw)
            if (!parsed.success) {
                throw new MetahubValidationError('PlayCanvas editor scene payload is not supported', {
                    messageCode: 'playcanvas.editor.scenePayloadUnsupported'
                })
            }
            return { scene: { ...scene, checksum: file.checksum }, payload: parsed.data }
        })
    }

    async writeScene(
        metahubId: string,
        projectId: string,
        input: Omit<PlayCanvasScene, 'projectId'> & { expectedVersion?: number },
        userId: string
    ): Promise<PlayCanvasScene & { version: number }> {
        return this.runProjectLifecycleLocked(metahubId, projectId, (executor) =>
            this.writeSceneUnlocked(metahubId, projectId, input, userId, executor)
        )
    }

    protected async writeSceneUnlocked(
        metahubId: string,
        projectId: string,
        input: Omit<PlayCanvasScene, 'projectId'> & { expectedVersion?: number },
        userId: string,
        executor: DbExecutor
    ): Promise<PlayCanvasScene & { version: number }> {
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId, executor)
        const existingScene = await findPlayCanvasScene(executor, schemaName, projectId, input.id)
        if (!existingScene && !isUuidV7(input.id)) {
            throw new MetahubValidationError('New PlayCanvas scene IDs must use UUID v7')
        }
        const payloadFile = this.assertScenePayloadFileReference(projectId, input.payloadFile)
        const payload = input.payload == null ? null : assertPlayCanvasProjectPayload(input.payload)
        const scene = await upsertPlayCanvasScene(executor, schemaName, projectId, { ...input, payload, payloadFile }, userId)
        if (!scene) {
            throw this.optimisticError(input.id, input.expectedVersion)
        }
        return scene
    }

    async saveEditorScene(
        metahubId: string,
        projectId: string,
        sceneId: string,
        input: EditorSceneMetadataInput & {
            payload: PlayCanvasEditorScenePayload
            expectedCurrentChecksum?: string | null
            synchronizeRealtimeScene?: () => Promise<void>
        },
        userId: string,
        executor?: DbExecutor
    ): Promise<{ scene: PlayCanvasScene & { version: number }; checksum: string | null }> {
        if (executor) {
            return this.saveEditorSceneUnlocked(metahubId, projectId, sceneId, input, userId, executor)
        }
        if (typeof this.exec.transaction !== 'function') {
            return this.saveEditorSceneUnlocked(metahubId, projectId, sceneId, input, userId, this.exec)
        }
        return this.runProjectLifecycleLocked(metahubId, projectId, (tx) =>
            this.saveEditorSceneUnlocked(metahubId, projectId, sceneId, input, userId, tx)
        )
    }

    protected async reconcileEditorSceneScriptBindings(
        schemaName: string,
        projectId: string,
        sceneId: string,
        payload: PlayCanvasEditorScenePayload,
        userId: string,
        executor: DbExecutor,
        context: EditorSceneBindingReconcileContext = {}
    ): Promise<void> {
        const parsed = parseNativeSceneScriptBindings(payload, sceneId)
        const preferredBindingIds = context.preferredBindingIds ?? new Map<string, string>()
        if (new Set(preferredBindingIds.values()).size !== preferredBindingIds.size) {
            throw new MetahubValidationError('PlayCanvas scene contains duplicate binding ids', {
                messageCode: 'playcanvas.runtime.duplicateScriptBinding',
                projectId,
                sceneId
            })
        }
        const existingBindings = await listPlayCanvasSceneScriptBindings(executor, schemaName, projectId, sceneId)
        const existingByScriptAssetId = new Map<string, (typeof existingBindings)[number]>()
        for (const binding of existingBindings) {
            const existing = existingByScriptAssetId.get(binding.scriptAssetId)
            if (existing && existing.id !== binding.id) {
                throw new MetahubValidationError('PlayCanvas scene contains duplicate script bindings', {
                    messageCode: 'playcanvas.runtime.duplicateScriptBinding',
                    projectId,
                    sceneId,
                    scriptAssetId: binding.scriptAssetId
                })
            }
            existingByScriptAssetId.set(binding.scriptAssetId, binding)
        }

        const desiredScriptAssetIds = new Set<string>()
        if (parsed.bindings.length > 0) {
            const scriptAssets = await listPlayCanvasScriptAssetsWithSource(executor, schemaName, projectId)
            const scriptAssetsByName = new Map<string, (typeof scriptAssets)[number]>()
            for (const scriptAsset of scriptAssets) {
                const existing = scriptAssetsByName.get(scriptAsset.scriptName)
                if (existing && existing.id !== scriptAsset.id) {
                    throw new MetahubValidationError('PlayCanvas project contains duplicate script asset names', {
                        messageCode: 'playcanvas.runtime.duplicateScriptBinding',
                        projectId,
                        scriptName: scriptAsset.scriptName
                    })
                }
                scriptAssetsByName.set(scriptAsset.scriptName, scriptAsset)
            }

            for (const seed of parsed.bindings) {
                const scriptAsset = scriptAssetsByName.get(seed.scriptName)
                if (!scriptAsset) {
                    throw new MetahubValidationError('PlayCanvas scene references a script asset that is not available', {
                        messageCode: 'playcanvas.runtime.scriptBindingRequired',
                        projectId,
                        sceneId,
                        scriptName: seed.scriptName
                    })
                }
                desiredScriptAssetIds.add(scriptAsset.id)
                const existing = existingByScriptAssetId.get(scriptAsset.id)
                const saved = await upsertPlayCanvasSceneScriptBinding(
                    executor,
                    schemaName,
                    projectId,
                    {
                        id: existing?.id ?? preferredBindingIds.get(scriptAsset.id) ?? generateUuidV7(),
                        sceneId,
                        sceneEntityStableId: seed.sceneEntityStableId,
                        scriptAssetId: scriptAsset.id,
                        scriptName: scriptAsset.scriptName,
                        attributeValues: seed.attributeValues,
                        bindingSchemaVersion: existing?.bindingSchemaVersion ?? '1',
                        platformoEntityId: context.platformoEntityIds?.has(scriptAsset.id)
                            ? context.platformoEntityIds.get(scriptAsset.id) ?? null
                            : existing?.platformoEntityId ?? null,
                        sortOrder: seed.sortOrder,
                        enabled: seed.enabled,
                        expectedVersion: existing?.version
                    },
                    userId
                )
                if (!saved) {
                    throw new MetahubConflictError('PlayCanvas scene script binding changed during save', {
                        messageCode: 'playcanvas.editorCompatibility.replayRejected',
                        projectId,
                        sceneId,
                        scriptAssetId: scriptAsset.id
                    })
                }
            }
        }

        for (const binding of existingBindings) {
            if (desiredScriptAssetIds.has(binding.scriptAssetId)) continue
            const deleted = await softDeletePlayCanvasSceneScriptBinding(
                executor,
                schemaName,
                projectId,
                sceneId,
                binding.id,
                binding.version,
                userId
            )
            if (!deleted) {
                throw new MetahubConflictError('PlayCanvas scene script binding changed during save', {
                    messageCode: 'playcanvas.editorCompatibility.replayRejected',
                    projectId,
                    sceneId,
                    scriptAssetId: binding.scriptAssetId
                })
            }
        }

        await markPlayCanvasPublicationManifestsStale(executor, schemaName, projectId, userId)
    }

    protected async saveEditorSceneUnlocked(
        metahubId: string,
        projectId: string,
        sceneId: string,
        input: EditorSceneMetadataInput & {
            payload: PlayCanvasEditorScenePayload
            expectedCurrentChecksum?: string | null
            synchronizeRealtimeScene?: () => Promise<void>
        },
        userId: string,
        executor: DbExecutor,
        bindingContext: EditorSceneBindingReconcileContext = {}
    ): Promise<{ scene: PlayCanvasScene & { version: number }; checksum: string | null }> {
        if (input.synchronizeRealtimeScene && typeof executor.registerTransactionOutcomeHook !== 'function') {
            throw new MetahubDomainError({
                message: 'PlayCanvas Editor scene synchronization requires a transaction outcome hook',
                statusCode: 503,
                code: 'SCHEMA_SYNC_FAILED',
                details: { messageCode: 'playcanvas.editorRealtime.transactionOutcomeHookRequired' }
            })
        }
        const metadataInput = normalizeEditorSceneMetadataInput(input)
        const schemaName = await this.resolveSchemaName(metahubId)
        await this.requireProject(schemaName, projectId, executor)
        const payload = normalizeEditorCompatibilityScenePayloadForSave(input.payload, this.projectEditorSceneMetadata)
        const existing = await findPlayCanvasScene(executor, schemaName, projectId, sceneId)
        if (!existing && !isUuidV7(sceneId)) {
            throw new MetahubValidationError('New PlayCanvas scene IDs must use UUID v7')
        }
        const existingPayloadFile = this.assertScenePayloadFileReference(projectId, existing?.payloadFile)
        const payloadFilePath = existingPayloadFile?.path ?? this.fileService.buildDefaultScenePath(projectId, sceneId)
        const safePath = this.assertEditorScenePayloadPath(projectId, sceneId, payloadFilePath)
        assertPlayCanvasProjectMimeForPath(safePath, 'application/json')
        const scope = { metahubId, branchSlug: schemaName }
        const previous = await this.readFileForRollback(scope, safePath)
        const preparedPayloadFile: PlayCanvasFileReference = {
            provider: existingPayloadFile?.provider ?? 'local',
            root: existingPayloadFile?.root ?? PLAYCANVAS_PROJECT_FILE_ROOT,
            path: safePath,
            mime: 'application/json',
            hash: existingPayloadFile?.hash ?? null,
            size: existingPayloadFile?.size ?? null,
            status: 'missing'
        }
        let prepared: (PlayCanvasScene & { version: number }) | null = null
        let written: { sourcePath: string; checksum: string; size: number; mime: string | null } | null = null
        try {
            prepared = await upsertPlayCanvasScene(
                executor,
                schemaName,
                projectId,
                {
                    id: sceneId,
                    codename: metadataInput.codename ?? existing?.codename ?? createCodenameVLC('en', `scene-${sceneId.slice(0, 8)}`),
                    displayName: metadataInput.displayName ?? existing?.displayName ?? createLocalizedContent('en', 'PlayCanvas Scene'),
                    payloadSchemaVersion: payload.schemaVersion,
                    payload: null,
                    payloadFile: preparedPayloadFile,
                    checksum: existing?.checksum ?? null,
                    sortOrder: existing?.sortOrder ?? 0,
                    publish: existing?.publish ?? true,
                    expectedVersion: existing?.version
                },
                userId
            )
            if (!prepared) {
                throw this.metadataUpdateError(projectId, safePath)
            }
            written = await writePlayCanvasFileWithOutcome({
                executor,
                fileService: this.fileService,
                scope,
                sourcePath: safePath,
                content: Buffer.from(JSON.stringify(payload), 'utf8'),
                options: {
                    expectedCurrentChecksum:
                        input.expectedCurrentChecksum !== undefined
                            ? input.expectedCurrentChecksum
                            : previous.exists
                            ? previous.file.checksum
                            : null,
                    mime: 'application/json'
                },
                previous,
                operation: 'scene-payload-write',
                ...(input.synchronizeRealtimeScene
                    ? { onCommit: input.synchronizeRealtimeScene, onUnknown: input.synchronizeRealtimeScene }
                    : {}),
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
            const metadata = await findPlayCanvasScene(executor, schemaName, projectId, sceneId)
            if (!metadata) {
                throw this.metadataUpdateError(projectId, safePath)
            }
            await this.reconcileEditorSceneScriptBindings(schemaName, projectId, sceneId, payload, userId, executor, bindingContext)
            return {
                scene: metadata,
                checksum: written.checksum
            }
        } catch (error) {
            if (prepared) {
                await this.rollbackEditorSceneMetadata(schemaName, projectId, sceneId, existing, prepared.version, userId, executor).catch(
                    (rollbackError) => {
                        log.warn('Failed to rollback PlayCanvas editor scene metadata after save failure', {
                            metahubId,
                            schemaName,
                            projectId,
                            sceneId,
                            sourcePath: safePath,
                            rollbackError
                        })
                    }
                )
            }
            if (isCurrentChecksumMismatch(error)) {
                throw new MetahubConflictError('PlayCanvas Editor scene changed since it was loaded', {
                    messageCode: 'playcanvas.editorCompatibility.sceneSaveConflict',
                    projectId,
                    sceneId
                })
            }
            throw error
        }
    }

    async saveEditorCompatibilityScene(
        metahubId: string,
        projectId: string,
        sceneId: string,
        input: EditorSceneMetadataInput & {
            requestId: string
            payload: PlayCanvasEditorScenePayload
            expectedCurrentChecksum?: string | null
            synchronizeRealtimeScene?: () => Promise<void>
        },
        userId: string,
        executor?: DbExecutor
    ): Promise<{ scene: PlayCanvasScene & { version: number }; payload: PlayCanvasEditorScenePayload | null; checksum: string | null }> {
        const metadataInput = normalizeEditorSceneMetadataInput(input)
        const replayExecutor = executor ?? this.exec
        const schemaName = await this.resolveSchemaName(metahubId)
        const sessionService = new PlayCanvasEditorBridgeSessionService()
        const payload = normalizeEditorCompatibilityScenePayloadForSave(input.payload, this.projectEditorSceneMetadata)
        const replayInput = {
            sessionId: compatibilitySceneSaveSessionId({ metahubId, projectId, sceneId, userId }),
            metahubId,
            projectId,
            requestId: input.requestId,
            commandType: COMPATIBILITY_SCENE_SAVE_COMMAND_TYPE,
            fingerprint: hashEditorCompatibilityReplayFingerprint({
                payload,
                ...metadataInput,
                expectedCurrentChecksum: input.expectedCurrentChecksum
            }),
            expiresAt: Date.now() + PLAYCANVAS_EDITOR_BRIDGE_SESSION_TTL_MS,
            userId
        }
        const claimed = await sessionService.claimReplay(replayExecutor, schemaName, replayInput)
        if (!claimed) {
            const storedResponse = await sessionService.readReplayResponse(replayExecutor, schemaName, replayInput)
            if (storedResponse?.status === 'completed' && isEditorCompatibilitySceneSaveResult(storedResponse.response)) {
                return storedResponse.response
            }
            if (storedResponse && sessionService.isReplayClaimRecoverable(storedResponse)) {
                const current = executor
                    ? await this.readEditorScene(metahubId, projectId, sceneId, userId, executor)
                    : await this.runProjectLifecycleLocked(metahubId, projectId, (lockedExecutor) =>
                          this.readEditorScene(metahubId, projectId, sceneId, userId, lockedExecutor)
                      )
                if (areEditorScenePayloadsEqual(current.payload, payload) && areEditorSceneMetadataEqual(current.scene, metadataInput)) {
                    const response = {
                        scene: current.scene,
                        payload: current.payload,
                        checksum: current.scene.checksum ?? null
                    }
                    const completed = await sessionService.completeReplay(replayExecutor, schemaName, {
                        ...replayInput,
                        response,
                        userId
                    })
                    if (!completed) {
                        throw new MetahubDomainError({
                            message: 'PlayCanvas Editor compatibility replay response could not be recorded',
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
            throw new MetahubConflictError('PlayCanvas Editor compatibility scene save replay is already in progress', {
                messageCode: 'playcanvas.editorCompatibility.replayRejected',
                requestId: input.requestId
            })
        }

        let mutationCommitted = false
        let replayClaimReleased = false
        const releaseReplayClaim = async () => {
            if (replayClaimReleased) return
            replayClaimReleased = true
            await sessionService.releaseReplay(replayExecutor, schemaName, replayInput).catch(() => undefined)
        }
        try {
            const saveWork = (lockedExecutor: DbExecutor) => {
                if (input.synchronizeRealtimeScene) {
                    if (typeof lockedExecutor.registerTransactionOutcomeHook !== 'function') {
                        throw new MetahubDomainError({
                            message: 'PlayCanvas Editor scene synchronization requires a transaction outcome hook',
                            statusCode: 503,
                            code: 'SCHEMA_SYNC_FAILED',
                            details: { messageCode: 'playcanvas.editorRealtime.transactionOutcomeHookRequired' }
                        })
                    }
                }
                const sceneInput = {
                    payload,
                    ...metadataInput,
                    expectedCurrentChecksum: input.expectedCurrentChecksum,
                    ...(input.synchronizeRealtimeScene ? { synchronizeRealtimeScene: input.synchronizeRealtimeScene } : {})
                }
                // Keep the no-transaction adapter seam overrideable for unit tests and
                // host integrations, while the real request executor stays inside the
                // lifecycle transaction and uses the unlocked implementation.
                if (lockedExecutor === this.exec && typeof this.exec.transaction !== 'function') {
                    return this.saveEditorScene(metahubId, projectId, sceneId, sceneInput, userId)
                }
                return this.saveEditorSceneUnlocked(metahubId, projectId, sceneId, sceneInput, userId, lockedExecutor)
            }
            const saved = executor ? await saveWork(executor) : await this.runProjectLifecycleLocked(metahubId, projectId, saveWork)
            mutationCommitted = true
            const read = await this.readEditorScene(metahubId, projectId, sceneId, userId, replayExecutor)
            const response = { ...saved, payload: read.payload }
            const completed = await sessionService.completeReplay(replayExecutor, schemaName, {
                ...replayInput,
                response,
                userId
            })
            if (!completed) {
                throw new MetahubDomainError({
                    message: 'PlayCanvas Editor compatibility replay response could not be recorded',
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
