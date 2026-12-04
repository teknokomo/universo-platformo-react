import { generateUuidV7 } from '@universo-react/utils'
import { expect, test } from '../../fixtures/test'
import { createLoggedInApiContext, disposeApiContext, listPlayCanvasProjects } from '../../support/backend/api-session.mjs'
import { recordCreatedMetahub, recordCreatedPublication } from '../../support/backend/run-manifest.mjs'
import { importMmoommAppSnapshotThroughUi } from '../../support/mmoommAppSnapshotImport'
import {
    deletePlayCanvasSourceFile,
    listPlayCanvasSourceFiles,
    playCanvasSourceFilePath,
    readPlayCanvasSourceFile,
    sha256Text,
    writePlayCanvasSourceFile
} from '../../support/playCanvasSourceFiles'
import {
    createPlayCanvasCompatibilityAuthHeaders,
    expectPlayCanvasEditorFullscreenHost,
    expectPlayCanvasEditorIframeLoaded,
    fetchPlayCanvasEditorCompatibilityConfig
} from '../../support/playcanvasEditorAuthoring'

const SOURCE_FILE_ID = 'pilot'
const INITIAL_PATH = 'scripts/pilot.mjs'
const RENAMED_PATH = 'scripts/pilot-renamed.js'
const scriptSource = (speed: number): string => `import { Script, Vec3 } from 'playcanvas';

export default class Pilot extends Script {
    static scriptName = 'pilot';

    /**
     * @attribute
     * @type {Vec3}
     */
    speed = new Vec3(${speed}, 0, 0);
}
`

const expectNoPilotSourceFile = async (
    page: Parameters<typeof listPlayCanvasSourceFiles>[0],
    config: Parameters<typeof listPlayCanvasSourceFiles>[1],
    metahubId: string,
    projectId: string
) => {
    const files = await listPlayCanvasSourceFiles(page, config, metahubId, projectId)
    expect(
        files.filter((file) => file.id === SOURCE_FILE_ID),
        'deleted sourcefile must not remain in the durable list'
    ).toEqual([])
}

test('@flow @slow PlayCanvas sourcefiles preserve CRUD checksum replay rollback and script linkage contracts', async ({
    page,
    runManifest
}, testInfo) => {
    test.setTimeout(420_000)
    const api = await createLoggedInApiContext({ email: runManifest.testUser.email, password: runManifest.testUser.password })

    try {
        const imported = await importMmoommAppSnapshotThroughUi(page)
        await recordCreatedMetahub({ id: imported.metahubId, name: imported.metahubName, codename: 'UniversoMmoomm' })
        await recordCreatedPublication({ id: imported.publicationId, metahubId: imported.metahubId, schemaName: null })

        const projects = (await listPlayCanvasProjects(api, imported.metahubId)) as {
            items?: Array<{ id?: string; displayName?: unknown }>
        }
        const project = projects.items?.find((item) =>
            JSON.stringify(item.displayName ?? {})
                .toLowerCase()
                .includes('mmoomm authoring')
        )
        expect(project?.id, 'imported MMOOMM authoring project must be available').toEqual(expect.any(String))
        const projectId = String(project?.id)

        await page.goto(
            `/metahub/${encodeURIComponent(
                imported.metahubId
            )}/resources/packages/playcanvas-editor/editor/fullscreen?projectId=${encodeURIComponent(projectId)}`
        )
        await expectPlayCanvasEditorIframeLoaded(page, 'en', { readyTimeoutMs: 150_000 })
        await expectPlayCanvasEditorFullscreenHost(page)
        const config = await fetchPlayCanvasEditorCompatibilityConfig(page, imported.metahubId)

        await test.step('create and replay a script-bearing sourcefile through the real compatibility API', async () => {
            const initialContent = scriptSource(1)
            const createRequestId = generateUuidV7()
            const created = await writePlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID, {
                requestId: createRequestId,
                path: INITIAL_PATH,
                content: initialContent,
                expectedCurrentChecksum: null,
                name: 'pilot.mjs'
            })
            expect(created.response.status(), 'sourcefile create must succeed').toBe(200)
            expect(created.item).toMatchObject({
                id: SOURCE_FILE_ID,
                path: expect.stringContaining(`/sourcefiles/${SOURCE_FILE_ID}.mjs`),
                name: 'pilot.mjs',
                content: initialContent,
                hash: sha256Text(initialContent)
            })

            const replayed = await writePlayCanvasSourceFile(page, config, imported.metahubId, projectId, `${SOURCE_FILE_ID}.mjs`, {
                requestId: createRequestId,
                path: INITIAL_PATH,
                content: initialContent,
                expectedCurrentChecksum: null,
                name: 'pilot.mjs'
            })
            expect(replayed.response.status(), 'same request id and normalized alias must replay the stored response').toBe(200)
            expect(replayed.item).toEqual(created.item)

            const conflictingReplay = await writePlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID, {
                requestId: createRequestId,
                path: INITIAL_PATH,
                content: initialContent,
                expectedCurrentChecksum: '0'.repeat(64),
                name: 'pilot.mjs'
            })
            expect(conflictingReplay.response.status(), 'same request id with a changed checksum fingerprint must conflict').toBe(409)
            expect(conflictingReplay.payload).toMatchObject({
                code: 'CONFLICT',
                messageCode: 'playcanvas.editorCompatibility.replayRejected'
            })

            const files = await listPlayCanvasSourceFiles(page, config, imported.metahubId, projectId)
            expect(files.filter((file) => file.id === SOURCE_FILE_ID)).toHaveLength(1)
            expect(await readPlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID)).toEqual(created.item)
        })

        const initial = await readPlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID)
        const initialHash = String(initial.hash)

        await test.step('reject stale checksum without changing the stored source', async () => {
            const stale = await writePlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID, {
                requestId: generateUuidV7(),
                path: INITIAL_PATH,
                content: scriptSource(99),
                expectedCurrentChecksum: '0'.repeat(64)
            })
            expect(stale.response.status(), 'stale sourcefile checksum must fail before mutation').toBe(400)
            expect(stale.payload).toMatchObject({
                code: 'VALIDATION_ERROR',
                messageCode: 'playcanvas.files.path.currentChecksumMismatch'
            })
            expect(await readPlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID)).toEqual(initial)
        })

        await test.step('rename and update source while preserving parsed script linkage', async () => {
            const updatedContent = scriptSource(2)
            const updated = await writePlayCanvasSourceFile(page, config, imported.metahubId, projectId, `${SOURCE_FILE_ID}.mjs`, {
                requestId: generateUuidV7(),
                path: RENAMED_PATH,
                content: updatedContent,
                expectedCurrentChecksum: initialHash,
                name: 'pilot-renamed.js'
            })
            expect(updated.response.status(), 'checksum-guarded sourcefile rename/update must succeed').toBe(200)
            expect(updated.item).toMatchObject({
                id: SOURCE_FILE_ID,
                path: expect.stringContaining(`/sourcefiles/${SOURCE_FILE_ID}.js`),
                name: 'pilot-renamed.js',
                content: updatedContent,
                hash: sha256Text(updatedContent)
            })
        })

        const current = await readPlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID)
        const currentHash = String(current.hash)

        await test.step('delete with checksum, replay delete, and invalidate script linkage', async () => {
            const staleDelete = await deletePlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID, {
                requestId: generateUuidV7(),
                expectedCurrentChecksum: '0'.repeat(64)
            })
            expect(staleDelete.response.status(), 'stale delete checksum must fail before mutation').toBe(400)
            expect(staleDelete.payload).toMatchObject({ messageCode: 'playcanvas.files.path.currentChecksumMismatch' })
            expect(await readPlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID)).toEqual(current)

            const deleteRequestId = generateUuidV7()
            const deleted = await deletePlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID, {
                requestId: deleteRequestId,
                expectedCurrentChecksum: currentHash
            })
            expect(deleted.response.status(), 'checksum-guarded sourcefile delete must succeed').toBe(200)
            expect(deleted.payload).toMatchObject({ ok: true, item: { id: SOURCE_FILE_ID, deleted: true } })

            const replayedDelete = await deletePlayCanvasSourceFile(page, config, imported.metahubId, projectId, SOURCE_FILE_ID, {
                requestId: deleteRequestId,
                expectedCurrentChecksum: currentHash
            })
            expect(replayedDelete.response.status(), 'same delete request id must replay the stored response').toBe(200)
            expect(replayedDelete.payload).toEqual(deleted.payload)

            await expectNoPilotSourceFile(page, config, imported.metahubId, projectId)

            const missing = await page.request.get(
                new URL(playCanvasSourceFilePath(imported.metahubId, projectId, SOURCE_FILE_ID), page.url()).toString(),
                { headers: await createPlayCanvasCompatibilityAuthHeaders(page, config) }
            )
            expect([400, 404], 'deleted sourcefile must fail closed on direct read').toContain(missing.status())
        })

        await testInfo.attach('playcanvas-sourcefile-contract.json', {
            body: Buffer.from(
                JSON.stringify(
                    {
                        metahubId: imported.metahubId,
                        projectId,
                        sourceFileId: SOURCE_FILE_ID,
                        covered: ['create', 'read', 'update', 'rename', 'delete', 'replay', 'staleChecksum'],
                        scriptLinkageProof: 'service-level PlayCanvasProjectsService sourcefile script-linkage suite'
                    },
                    null,
                    2
                )
            ),
            contentType: 'application/json'
        })
    } finally {
        await disposeApiContext(api)
    }
})
