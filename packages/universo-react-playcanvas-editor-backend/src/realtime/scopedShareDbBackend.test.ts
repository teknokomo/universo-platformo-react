import ShareDB from 'sharedb'
import { describe, expect, it, vi } from 'vitest'
import { createPlayCanvasEditorCompatibilityTokenService } from '../tokens/index'
import { createPlayCanvasEditorNumericIds } from '../config/index'
import {
    createScopedShareDbBackend,
    getShareDbSeedWriteKeys,
    registerRealtimeSceneDocumentSeeder,
    revokeRealtimeAssetDocuments,
    seedShareDbDocument,
    synchronizeRealtimeSceneDocument,
    type PlayCanvasEditorRealtimeDocumentPort,
    type ScopedShareDbBackendOptions
} from './index'

const tokenService = createPlayCanvasEditorCompatibilityTokenService()
const claims = tokenService.create({
    metahubId: 'metahub-1',
    projectId: '019e9146-fd1b-7d1d-a858-d1e96485d901',
    sceneId: '019e9147-16c4-738c-ab0f-b98c443ee676',
    userId: 'user-1',
    packageSlug: 'playcanvas-editor',
    mode: 'universo-full-upstream-ui',
    origin: 'https://editor-assets.example.test',
    sessionId: 'session-1',
    nonce: 'nonce-1',
    now: Date.now()
}).claims
const sceneDocumentId = String(
    createPlayCanvasEditorNumericIds({
        metahubId: claims.metahubId,
        projectId: claims.projectId,
        sceneId: claims.sceneId,
        userId: claims.userId
    }).sceneId
)

const createPort = (persistDocument: PlayCanvasEditorRealtimeDocumentPort['persistDocument'] = vi.fn(async () => undefined)) => {
    const loadDocument = vi.fn(async ({ collection, documentId }: Parameters<PlayCanvasEditorRealtimeDocumentPort['loadDocument']>[0]) => ({
        collection,
        id: documentId,
        data: { name: 'durable scene' },
        version: 0,
        checksum: 'durable-checksum',
        revision: 'durable-revision'
    }))
    return { loadDocument, persistDocument }
}

const submitBackendOperation = (backend: ShareDB, version?: number, op?: unknown[]): Promise<Error | null> =>
    new Promise((resolve) => {
        backend.submit(
            { custom: {} },
            'scenes',
            sceneDocumentId,
            {
                ...(version === undefined ? {} : { v: version }),
                op: op ?? [{ p: ['name'], od: 'durable scene', oi: 'rejected scene' }]
            },
            null,
            (error) => resolve(error ?? null)
        )
    })

type ReadSnapshotsTestRequest = {
    collection: string
    snapshots: Array<{ id: string }>
    rejectSnapshotReadSilent: (snapshot: { id: string }, reason: string) => void
}

const triggerReadSnapshots = (backend: ShareDB, request: ReadSnapshotsTestRequest): Promise<void> =>
    new Promise((resolve, reject) => {
        const trigger = (
            backend as unknown as {
                trigger: (action: string, agent: unknown, context: ReadSnapshotsTestRequest, callback: (error?: Error) => void) => void
            }
        ).trigger.bind(backend)
        trigger('readSnapshots', { custom: {} }, request, (error) => (error ? reject(error) : resolve()))
    })

describe('scoped ShareDB backend authorization', () => {
    it('holds the host scene lifecycle read lock through durable ShareDB snapshot seeding', async () => {
        let lockHeld = false
        const loadDocument = vi.fn(
            async ({ collection, documentId }: Parameters<PlayCanvasEditorRealtimeDocumentPort['loadDocument']>[0]) => {
                expect(lockHeld).toBe(true)
                return {
                    collection,
                    id: documentId,
                    data: { name: 'durable scene' },
                    version: 1,
                    checksum: 'durable-checksum',
                    revision: 'durable-revision'
                }
            }
        )
        const withSceneDocumentReadLock = vi.fn(
            async <T>(
                _input: { metahubId: string; projectId: string; sceneId: string; userId: string },
                work: () => Promise<T>
            ): Promise<T> => {
                lockHeld = true
                try {
                    return await work()
                } finally {
                    lockHeld = false
                }
            }
        )
        const port: PlayCanvasEditorRealtimeDocumentPort = {
            ...createPort(),
            loadDocument,
            withSceneDocumentReadLock
        }
        const backend = createScopedShareDbBackend(claims, port, { revalidate: async () => true })

        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        expect(withSceneDocumentReadLock).toHaveBeenCalledWith(
            {
                metahubId: claims.metahubId,
                projectId: claims.projectId,
                sceneId: claims.sceneId,
                userId: claims.userId
            },
            expect.any(Function)
        )
        expect(loadDocument).toHaveBeenCalledTimes(1)
        expect(lockHeld).toBe(false)
        backend.close()
    })

    it('checks durable asset availability by requested ids without loading the full project index', async () => {
        const allowedDocumentIds = [800111, 800112]
        const assetClaims = tokenService.create({
            metahubId: claims.metahubId,
            projectId: claims.projectId,
            sceneId: claims.sceneId,
            userId: claims.userId,
            packageSlug: claims.packageSlug,
            mode: claims.mode,
            origin: claims.origin,
            sessionId: claims.sessionId,
            nonce: claims.nonce,
            assetDocumentIds: allowedDocumentIds,
            now: Date.now()
        }).claims
        const listExistingAssetDocumentIds = vi.fn(async ({ documentIds }: { documentIds: readonly number[] }) =>
            documentIds.filter((documentId) => documentId !== allowedDocumentIds[1])
        )
        const listAssetDocuments = vi.fn(async () => [])
        const backend = createScopedShareDbBackend(
            assetClaims,
            { ...createPort(), listExistingAssetDocumentIds, listAssetDocuments },
            { revalidate: async () => true }
        )
        const rejectedSnapshots: Array<{ id: string; reason: string }> = []

        await triggerReadSnapshots(backend, {
            collection: 'assets',
            snapshots: allowedDocumentIds.map((id) => ({ id: String(id) })),
            rejectSnapshotReadSilent: (snapshot, reason) => rejectedSnapshots.push({ id: snapshot.id, reason })
        })

        expect(listExistingAssetDocumentIds).toHaveBeenCalledWith({
            metahubId: assetClaims.metahubId,
            projectId: assetClaims.projectId,
            sceneId: assetClaims.sceneId,
            userId: assetClaims.userId,
            documentIds: allowedDocumentIds
        })
        expect(listAssetDocuments).not.toHaveBeenCalled()
        expect(rejectedSnapshots).toEqual([{ id: String(allowedDocumentIds[1]), reason: 'playcanvasEditor.fullBoot.assetNotFound' }])
        backend.close()
    })

    it('rejects all requested snapshots when the targeted asset lookup returns an out-of-scope id', async () => {
        const allowedDocumentIds = [800121, 800122]
        const assetClaims = tokenService.create({
            metahubId: claims.metahubId,
            projectId: claims.projectId,
            sceneId: claims.sceneId,
            userId: claims.userId,
            packageSlug: claims.packageSlug,
            mode: claims.mode,
            origin: claims.origin,
            sessionId: claims.sessionId,
            nonce: claims.nonce,
            assetDocumentIds: allowedDocumentIds,
            now: Date.now()
        }).claims
        const listExistingAssetDocumentIds = vi.fn(async () => [999999])
        const backend = createScopedShareDbBackend(
            assetClaims,
            { ...createPort(), listExistingAssetDocumentIds },
            { revalidate: async () => true }
        )
        const rejectedSnapshots: Array<{ id: string; reason: string }> = []

        await triggerReadSnapshots(backend, {
            collection: 'assets',
            snapshots: allowedDocumentIds.map((id) => ({ id: String(id) })),
            rejectSnapshotReadSilent: (snapshot, reason) => rejectedSnapshots.push({ id: snapshot.id, reason })
        })

        expect(rejectedSnapshots).toEqual(
            allowedDocumentIds.map((id) => ({ id: String(id), reason: 'playcanvasEditor.fullBoot.assetAvailabilityCheckFailed' }))
        )
        backend.close()
    })

    it('refreshes an already loaded scene from its latest durable snapshot without persisting the seed operation', async () => {
        let durableName = 'durable scene'
        let durablePosition = [0, 0, 0]
        let durableChildren: string[] = []
        let checksum = 'first-checksum'
        let revision = 'first-revision'
        const persistDocument = vi.fn(async () => undefined)
        const port: PlayCanvasEditorRealtimeDocumentPort = {
            loadDocument: vi.fn(async ({ collection, documentId }) => ({
                collection,
                id: documentId,
                data: { entities: { root: { name: durableName, position: durablePosition, children: durableChildren } } },
                version: 1,
                checksum,
                revision
            })),
            persistDocument
        }
        const backend = createScopedShareDbBackend(claims, port, { revalidate: async () => true })
        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })
        const connection = backend.connect()
        const doc = connection.get('scenes', sceneDocumentId)

        await new Promise<void>((resolve, reject) => doc.subscribe((error) => (error ? reject(error) : resolve())))
        expect(doc.data).toEqual({
            entities: { root: { name: 'durable scene', position: [0, 0, 0], children: [] } }
        })

        durableName = 'latest durable scene'
        durablePosition = [1, 2, 3]
        durableChildren = ['child-a', 'child-b']
        checksum = 'second-checksum'
        revision = 'second-revision'
        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        expect(doc.data).toEqual({
            entities: { root: { name: 'latest durable scene', position: [1, 2, 3], children: ['child-a', 'child-b'] } }
        })
        expect(persistDocument).not.toHaveBeenCalled()
        expect(getShareDbSeedWriteKeys(backend).has(`scenes:${sceneDocumentId}`)).toBe(false)

        const staleClientError = await submitBackendOperation(backend, 1, [{ p: ['entities', 'root', 'children', 0], li: 'new-child' }])
        expect(staleClientError).toBeNull()
        expect(persistDocument.mock.calls.at(-1)?.[0].data).toEqual({
            entities: { root: { name: 'latest durable scene', position: [1, 2, 3], children: ['new-child', 'child-a', 'child-b'] } }
        })
        expect(persistDocument).toHaveBeenCalledTimes(1)

        connection.close()
        backend.close()
    })

    it('retries scene reseeding after a failed submit without retaining the failed snapshot metadata', async () => {
        let durableName = 'first durable scene'
        let checksum = 'first-checksum'
        let revision = 'first-revision'
        const persistDocument = vi.fn(async () => undefined)
        const port: PlayCanvasEditorRealtimeDocumentPort = {
            loadDocument: vi.fn(async ({ collection, documentId }) => ({
                collection,
                id: documentId,
                data: { name: durableName },
                version: 1,
                checksum,
                revision
            })),
            persistDocument
        }
        const backend = createScopedShareDbBackend(claims, port, { revalidate: async () => true })
        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })
        const connection = backend.connect()
        const doc = connection.get('scenes', sceneDocumentId)
        await new Promise<void>((resolve, reject) => doc.subscribe((error) => (error ? reject(error) : resolve())))

        let rejectNextSeedSubmit = true
        backend.use('submit', (context, next) => {
            if (rejectNextSeedSubmit && context.collection === 'scenes' && context.id === sceneDocumentId) {
                rejectNextSeedSubmit = false
                next(new Error('injected ShareDB submit failure'))
                return
            }
            next()
        })

        durableName = 'second durable scene'
        checksum = 'second-checksum'
        revision = 'second-revision'
        await expect(
            seedShareDbDocument(backend, {
                port,
                claims,
                collection: 'scenes',
                documentId: sceneDocumentId
            })
        ).rejects.toThrow('injected ShareDB submit failure')
        expect(doc.data).toEqual({ name: 'first durable scene' })

        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        expect(doc.data).toEqual({ name: 'second durable scene' })
        expect(persistDocument).not.toHaveBeenCalled()
        connection.close()
        backend.close()
    })

    it('dispatches canonical scene refreshes only within the registered project scope', async () => {
        const seeder = vi.fn(async () => undefined)
        const unregister = registerRealtimeSceneDocumentSeeder(claims.metahubId, claims.projectId, seeder)

        await synchronizeRealtimeSceneDocument(claims.metahubId, claims.projectId, claims.sceneId ?? claims.projectId)
        await synchronizeRealtimeSceneDocument(claims.metahubId, 'another-project', claims.sceneId ?? claims.projectId)

        expect(seeder).toHaveBeenCalledTimes(1)
        expect(seeder).toHaveBeenCalledWith(claims.sceneId)
        unregister()
        await synchronizeRealtimeSceneDocument(claims.metahubId, claims.projectId, claims.sceneId ?? claims.projectId)
        expect(seeder).toHaveBeenCalledTimes(1)
    })

    it('rejects a session revoked before ShareDB commit without publishing or persisting the operation', async () => {
        let phase: 'seed' | 'submit' | 'commit' | 'revoked' = 'seed'
        const revalidate = vi.fn(async () => {
            if (phase === 'seed') return true
            if (phase === 'submit') {
                phase = 'commit'
                return true
            }
            if (phase === 'commit') {
                phase = 'revoked'
                return false
            }
            return false
        })
        const persistDocument = vi.fn(async () => undefined)
        const port = createPort(persistDocument)
        const authorizationFailure = vi.fn()
        const options: ScopedShareDbBackendOptions = {
            revalidate,
            onAuthorizationFailure: authorizationFailure
        }
        const backend = createScopedShareDbBackend(claims, port, options)

        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        expect(getShareDbSeedWriteKeys(backend).has(`scenes:${sceneDocumentId}`)).toBe(false)
        phase = 'submit'
        // The first operation check succeeds and transitions to the commit
        // phase; revoke the role at that boundary, after OT has produced the
        // candidate snapshot but before ShareDB can call its durable DB adapter.
        const error = await submitBackendOperation(backend)

        expect(error).toEqual(expect.any(Error))
        expect(error?.message).toBe('playcanvasEditor.fullBoot.accessDenied')
        expect(persistDocument).not.toHaveBeenCalled()
        expect(authorizationFailure).toHaveBeenCalledTimes(1)
        expect(revalidate.mock.calls.length).toBeGreaterThanOrEqual(2)
        backend.close()
    })

    it('does not roll back an operation authorized at commit when the session is revoked afterwards', async () => {
        let phase: 'seed' | 'submit' | 'commit' | 'afterWrite' = 'seed'
        const revalidate = vi.fn(async () => {
            if (phase === 'seed') return true
            if (phase === 'submit') {
                phase = 'commit'
                return true
            }
            if (phase === 'commit') {
                phase = 'afterWrite'
                return true
            }
            return false
        })
        const persistDocument = vi.fn(async () => undefined)
        const port = createPort(persistDocument)
        const backend = createScopedShareDbBackend(claims, port, { revalidate })

        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        phase = 'submit'
        const error = await submitBackendOperation(backend)

        expect(error).toBeNull()
        expect(persistDocument).toHaveBeenCalledTimes(1)
        backend.close()
    })

    it('publishes an operation only after durable persistence succeeds', async () => {
        let releasePersistence!: () => void
        let persistenceStarted!: () => void
        const persistenceReady = new Promise<void>((resolve) => {
            persistenceStarted = resolve
        })
        const persistenceReleased = new Promise<void>((resolve) => {
            releasePersistence = resolve
        })
        const persistDocument = vi.fn(async () => {
            persistenceStarted()
            await persistenceReleased
        })
        const port = createPort(persistDocument)
        const backend = createScopedShareDbBackend(claims, port, { revalidate: async () => true })

        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        const publish = vi.spyOn(backend.pubsub, 'publish')
        const submitted = submitBackendOperation(backend)
        await persistenceReady
        expect(publish).not.toHaveBeenCalled()

        releasePersistence()
        await expect(submitted).resolves.toBeNull()
        expect(publish).toHaveBeenCalledTimes(1)
        backend.close()
    })

    it('returns the durable write error without publishing the rejected operation', async () => {
        const persistError = new Error('durable storage rejected')
        const port = createPort(
            vi.fn(async () => {
                throw persistError
            })
        )
        const backend = createScopedShareDbBackend(claims, port, { revalidate: async () => true })

        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        const publish = vi.spyOn(backend.pubsub, 'publish')
        const error = await submitBackendOperation(backend)

        expect(error).toBe(persistError)
        const rejectedOperationPublished = publish.mock.calls.some(
            ([, operation]) =>
                Array.isArray(operation?.op) &&
                operation.op.some(
                    (component: unknown) =>
                        component !== null &&
                        typeof component === 'object' &&
                        'oi' in component &&
                        (component as { oi?: unknown }).oi === 'rejected scene'
                )
        )
        expect(rejectedOperationPublished).toBe(false)
        backend.close()
    })

    it('recovers directly when a seed is queued behind the current document lock', async () => {
        let blockLoads = false
        let releaseLoads!: () => void
        const loadsReleased = new Promise<void>((resolve) => {
            releaseLoads = resolve
        })
        let persistenceStarted!: () => void
        const persistenceReady = new Promise<void>((resolve) => {
            persistenceStarted = resolve
        })
        const persistError = new Error('durable storage rejected')
        const loadDocument = vi.fn(
            async ({ collection, documentId }: Parameters<PlayCanvasEditorRealtimeDocumentPort['loadDocument']>[0]) => {
                if (blockLoads) await loadsReleased
                return {
                    collection,
                    id: documentId,
                    data: { name: 'durable scene' },
                    version: 0,
                    checksum: 'durable-checksum',
                    revision: 'durable-revision'
                }
            }
        )
        const persistDocument = vi.fn(async () => {
            persistenceStarted()
            throw persistError
        })
        const port = { loadDocument, persistDocument }
        const backend = createScopedShareDbBackend(claims, port, { revalidate: async () => true })

        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        blockLoads = true
        const submitted = submitBackendOperation(backend)
        await persistenceReady
        const pendingSeed = seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })
        await Promise.resolve()
        releaseLoads()

        await expect(submitted).resolves.toBe(persistError)
        await expect(pendingSeed).resolves.toBeUndefined()
        backend.close()
    })

    it('clears a blocked document after a later durable seed succeeds', async () => {
        let durableLoadAvailable = true
        let failPersistence = true
        const persistError = new Error('durable storage rejected')
        const loadDocument = vi.fn(
            async ({ collection, documentId }: Parameters<PlayCanvasEditorRealtimeDocumentPort['loadDocument']>[0]) => {
                if (!durableLoadAvailable) throw new Error('durable source unavailable')
                return {
                    collection,
                    id: documentId,
                    data: { name: 'durable scene' },
                    version: 0,
                    checksum: 'durable-checksum',
                    revision: 'durable-revision'
                }
            }
        )
        const persistDocument = vi.fn(async () => {
            if (failPersistence) throw persistError
            return { checksum: 'durable-checksum', revision: 'durable-revision' }
        })
        const port = { loadDocument, persistDocument }
        const backend = createScopedShareDbBackend(claims, port, { revalidate: async () => true })

        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })

        durableLoadAvailable = false
        await expect(submitBackendOperation(backend)).resolves.toEqual(expect.any(Error))

        durableLoadAvailable = true
        failPersistence = false
        await seedShareDbDocument(backend, {
            port,
            claims,
            collection: 'scenes',
            documentId: sceneDocumentId
        })
        await expect(submitBackendOperation(backend)).resolves.toBeNull()
        backend.close()
    })

    it('checks asset snapshots with one bounded authorized asset index', async () => {
        const allowedDocumentIds = Array.from({ length: 144 }, (_, index) => 700111 + index)
        const unrelatedDocumentId = 800001
        const assetClaims = tokenService.create({
            metahubId: claims.metahubId,
            projectId: claims.projectId,
            sceneId: claims.sceneId,
            userId: claims.userId,
            packageSlug: claims.packageSlug,
            mode: claims.mode,
            origin: claims.origin,
            sessionId: claims.sessionId,
            nonce: claims.nonce,
            assetDocumentIds: allowedDocumentIds,
            now: Date.now()
        }).claims
        const loadDocument = vi.fn(
            async ({ collection, documentId }: Parameters<PlayCanvasEditorRealtimeDocumentPort['loadDocument']>[0]) => ({
                collection,
                id: documentId,
                data: { item_id: Number(documentId), name: 'Material', type: 'material', data: {} },
                version: 0
            })
        )
        const listAssetDocuments = vi.fn(async () =>
            [...allowedDocumentIds.filter((id) => id !== allowedDocumentIds[1]), unrelatedDocumentId].map((id) => ({
                id,
                branchId: 99,
                source: false,
                status: 'complete',
                type: 'material',
                sourceAssetId: '0',
                createdAt: null
            }))
        )
        const backend = createScopedShareDbBackend(
            assetClaims,
            { loadDocument, persistDocument: vi.fn(async () => undefined), listAssetDocuments },
            { revalidate: async () => true }
        )
        const rejectedSnapshots: Array<{ id: string; reason: string }> = []
        const request: ReadSnapshotsTestRequest = {
            collection: 'assets',
            snapshots: [...allowedDocumentIds.map((id) => ({ id: String(id) })), { id: String(unrelatedDocumentId) }],
            rejectSnapshotReadSilent: (snapshot: { id: string }, reason: string) => {
                rejectedSnapshots.push({ id: snapshot.id, reason })
            }
        }

        await triggerReadSnapshots(backend, request)

        expect(listAssetDocuments).toHaveBeenCalledTimes(1)
        expect(loadDocument).not.toHaveBeenCalled()
        expect(rejectedSnapshots).toEqual(
            expect.arrayContaining([
                { id: String(allowedDocumentIds[1]), reason: 'playcanvasEditor.fullBoot.assetNotFound' },
                { id: String(unrelatedDocumentId), reason: 'playcanvasEditor.fullBoot.documentNotAllowed' }
            ])
        )
        expect(rejectedSnapshots).toHaveLength(2)
        backend.close()
    })

    it('shares only an in-flight asset index read across separate snapshots and rechecks revocation', async () => {
        const allowedDocumentIds = [900111, 900112]
        const projectId = '019e9146-fd1b-7d1d-a858-d1e96485d902'
        const assetClaims = tokenService.create({
            metahubId: claims.metahubId,
            projectId,
            sceneId: claims.sceneId,
            userId: claims.userId,
            packageSlug: claims.packageSlug,
            mode: claims.mode,
            origin: claims.origin,
            sessionId: claims.sessionId,
            nonce: claims.nonce,
            assetDocumentIds: allowedDocumentIds,
            now: Date.now()
        }).claims
        const assetDocuments = allowedDocumentIds.map((id) => ({
            id,
            branchId: 99,
            source: false,
            status: 'complete',
            type: 'material',
            sourceAssetId: '0',
            createdAt: null
        }))
        let resolveAssetDocuments!: (documents: typeof assetDocuments) => void
        let listCalls = 0
        const listAssetDocuments = vi.fn(() => {
            listCalls += 1
            if (listCalls === 1) {
                return new Promise<typeof assetDocuments>((resolve) => {
                    resolveAssetDocuments = resolve
                })
            }
            return Promise.resolve(assetDocuments)
        })
        const revalidate = vi.fn(async () => true)
        const backend = createScopedShareDbBackend(assetClaims, { ...createPort(), listAssetDocuments }, { revalidate })
        const firstRejected: Array<{ id: string; reason: string }> = []
        const secondRejected: Array<{ id: string; reason: string }> = []

        const firstRead = triggerReadSnapshots(backend, {
            collection: 'assets',
            snapshots: [{ id: String(allowedDocumentIds[0]) }],
            rejectSnapshotReadSilent: (snapshot, reason) => firstRejected.push({ id: snapshot.id, reason })
        })
        const secondRead = triggerReadSnapshots(backend, {
            collection: 'assets',
            snapshots: [{ id: String(allowedDocumentIds[1]) }],
            rejectSnapshotReadSilent: (snapshot, reason) => secondRejected.push({ id: snapshot.id, reason })
        })
        await Promise.resolve()
        await Promise.resolve()

        expect(listAssetDocuments).toHaveBeenCalledTimes(1)
        expect(revalidate).toHaveBeenCalledTimes(2)
        expect(revokeRealtimeAssetDocuments(assetClaims.metahubId, projectId, [allowedDocumentIds[0]])).toEqual([allowedDocumentIds[0]])

        resolveAssetDocuments(assetDocuments)
        await Promise.all([firstRead, secondRead])

        expect(firstRejected).toEqual([{ id: String(allowedDocumentIds[0]), reason: 'playcanvasEditor.fullBoot.documentNotAllowed' }])
        expect(secondRejected).toEqual([])
        expect(revalidate).toHaveBeenCalledTimes(4)

        const sequentialRejected: Array<{ id: string; reason: string }> = []
        await triggerReadSnapshots(backend, {
            collection: 'assets',
            snapshots: [{ id: String(allowedDocumentIds[1]) }],
            rejectSnapshotReadSilent: (snapshot, reason) => sequentialRejected.push({ id: snapshot.id, reason })
        })
        expect(listAssetDocuments).toHaveBeenCalledTimes(2)
        expect(sequentialRejected).toEqual([])
        backend.close()
    })

    it('rejects every authorized snapshot when the durable asset index is unavailable', async () => {
        const assetDocumentId = 700111
        const assetClaims = tokenService.create({
            metahubId: claims.metahubId,
            projectId: claims.projectId,
            sceneId: claims.sceneId,
            userId: claims.userId,
            packageSlug: claims.packageSlug,
            mode: claims.mode,
            origin: claims.origin,
            sessionId: claims.sessionId,
            nonce: claims.nonce,
            assetDocumentIds: [assetDocumentId],
            now: Date.now()
        }).claims
        const loadDocument = vi.fn()
        let assetIndexAvailable = false
        const listAssetDocuments = vi.fn(async () => {
            if (!assetIndexAvailable) throw new Error('asset index unavailable')
            return [
                {
                    id: assetDocumentId,
                    branchId: 99,
                    source: false,
                    status: 'complete',
                    type: 'material',
                    sourceAssetId: '0',
                    createdAt: null
                }
            ]
        })
        const backend = createScopedShareDbBackend(
            assetClaims,
            { loadDocument, persistDocument: vi.fn(async () => undefined), listAssetDocuments },
            { revalidate: async () => true }
        )
        const rejectedSnapshots: Array<{ id: string; reason: string }> = []

        await triggerReadSnapshots(backend, {
            collection: 'assets',
            snapshots: [{ id: String(assetDocumentId) }],
            rejectSnapshotReadSilent: (snapshot, reason) => rejectedSnapshots.push({ id: snapshot.id, reason })
        })

        expect(listAssetDocuments).toHaveBeenCalledTimes(1)
        expect(loadDocument).not.toHaveBeenCalled()
        expect(rejectedSnapshots).toEqual([
            { id: String(assetDocumentId), reason: 'playcanvasEditor.fullBoot.assetAvailabilityCheckFailed' }
        ])

        assetIndexAvailable = true
        rejectedSnapshots.length = 0
        await triggerReadSnapshots(backend, {
            collection: 'assets',
            snapshots: [{ id: String(assetDocumentId) }],
            rejectSnapshotReadSilent: (snapshot, reason) => rejectedSnapshots.push({ id: snapshot.id, reason })
        })
        expect(listAssetDocuments).toHaveBeenCalledTimes(2)
        expect(rejectedSnapshots).toEqual([])
        backend.close()
    })

    it('limits durable reads for host ports without a bulk asset index', async () => {
        const assetDocumentIds = [700111, 700112, 700113]
        const assetClaims = tokenService.create({
            metahubId: claims.metahubId,
            projectId: claims.projectId,
            sceneId: claims.sceneId,
            userId: claims.userId,
            packageSlug: claims.packageSlug,
            mode: claims.mode,
            origin: claims.origin,
            sessionId: claims.sessionId,
            nonce: claims.nonce,
            assetDocumentIds,
            now: Date.now()
        }).claims
        let activeReads = 0
        let maxConcurrentReads = 0
        const loadDocument = vi.fn(
            async ({ collection, documentId }: Parameters<PlayCanvasEditorRealtimeDocumentPort['loadDocument']>[0]) => {
                activeReads += 1
                maxConcurrentReads = Math.max(maxConcurrentReads, activeReads)
                await Promise.resolve()
                activeReads -= 1
                return {
                    collection,
                    id: documentId,
                    data: { item_id: Number(documentId), name: 'Material', type: 'material', data: {} },
                    version: 0
                }
            }
        )
        const backend = createScopedShareDbBackend(
            assetClaims,
            { loadDocument, persistDocument: vi.fn(async () => undefined) },
            { revalidate: async () => true }
        )
        const rejectedSnapshots: Array<{ id: string; reason: string }> = []

        await triggerReadSnapshots(backend, {
            collection: 'assets',
            snapshots: assetDocumentIds.map((id) => ({ id: String(id) })),
            rejectSnapshotReadSilent: (snapshot, reason) => rejectedSnapshots.push({ id: snapshot.id, reason })
        })

        expect(loadDocument).toHaveBeenCalledTimes(assetDocumentIds.length)
        expect(maxConcurrentReads).toBe(1)
        expect(rejectedSnapshots).toEqual([])
        backend.close()
    })

    it('deletes a stale in-memory asset when its durable row is gone', async () => {
        let durableAssetAvailable = true
        const assetDocumentId = '700111'
        const assetClaims = tokenService.create({
            metahubId: claims.metahubId,
            projectId: claims.projectId,
            sceneId: claims.sceneId,
            userId: claims.userId,
            packageSlug: claims.packageSlug,
            mode: claims.mode,
            origin: claims.origin,
            sessionId: claims.sessionId,
            nonce: claims.nonce,
            assetDocumentIds: [Number(assetDocumentId)],
            now: Date.now()
        }).claims
        const loadDocument = vi.fn(
            async ({ collection, documentId }: Parameters<PlayCanvasEditorRealtimeDocumentPort['loadDocument']>[0]) => {
                if (collection === 'assets' && !durableAssetAvailable) return null
                return {
                    collection,
                    id: documentId,
                    data: { item_id: Number(documentId), name: 'Material', type: 'material', data: {} },
                    version: 0,
                    checksum: 'asset-checksum',
                    revision: 'asset-revision'
                }
            }
        )
        const port = { loadDocument, persistDocument: vi.fn(async () => undefined) }
        const backend = createScopedShareDbBackend(assetClaims, port, { revalidate: async () => true })

        await seedShareDbDocument(backend, {
            port,
            claims: assetClaims,
            collection: 'assets',
            documentId: assetDocumentId
        })
        durableAssetAvailable = false
        await seedShareDbDocument(backend, {
            port,
            claims: assetClaims,
            collection: 'assets',
            documentId: assetDocumentId
        })

        const connection = backend.connect()
        try {
            const document = connection.get('assets', assetDocumentId)
            await new Promise<void>((resolve, reject) => {
                document.fetch((error) => (error ? reject(error) : resolve()))
            })
            expect(document.type).toBeNull()
            expect(document.data).toBeUndefined()
        } finally {
            connection.close()
            backend.close()
        }
    })

    it('fails closed when a runtime bypasses the required authorization option', async () => {
        const port = createPort()
        const backend = createScopedShareDbBackend(claims, port, undefined as unknown as ScopedShareDbBackendOptions)
        const connection = backend.connect()
        try {
            const doc = connection.get('scenes', sceneDocumentId) as ShareDB.Doc
            const error = await new Promise<Error | null>((resolve) => {
                doc.create({ name: 'should be rejected' }, (createError) => resolve(createError ?? null))
            })

            expect(error).toEqual(expect.any(Error))
            expect(error?.message).toBe('playcanvasEditor.fullBoot.accessDenied')
            expect(port.persistDocument).not.toHaveBeenCalled()
        } finally {
            connection.close()
            backend.close()
        }
    })
})
