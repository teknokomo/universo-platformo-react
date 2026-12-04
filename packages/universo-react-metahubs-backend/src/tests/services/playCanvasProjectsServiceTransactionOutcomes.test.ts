import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { DbExecutor, DbTransactionOutcome, DbTransactionOutcomeHook } from '@universo-react/utils/database'
import { PlayCanvasProjectFileService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectFileService'
import {
    notReadyFileReference,
    readyFileReference,
    resolvePlayCanvasFileReferenceOutcome,
    stagePlayCanvasFileDeleteWithOutcome,
    stagePlayCanvasProjectTreeDeleteWithOutcome,
    writePlayCanvasFileWithOutcome
} from '../../domains/playcanvas-projects/services/playCanvasProjectsServiceTransactionOutcomes'

type ReferenceState = { state: 'ready' | 'missing'; checksum: string | null }
const schemaName = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'

const createExecutor = (rows: () => ReferenceState[] = () => []): { executor: DbExecutor; hooks: DbTransactionOutcomeHook[] } => {
    const hooks: DbTransactionOutcomeHook[] = []
    const executor = {
        query: async <T = unknown>() => rows() as T[],
        transaction: async <T>(callback: (transactionExecutor: DbExecutor) => Promise<T>) => callback(executor as DbExecutor),
        isReleased: () => false,
        registerTransactionOutcomeHook: (hook: DbTransactionOutcomeHook) => hooks.push(hook)
    } as unknown as DbExecutor
    return { executor, hooks }
}

const finalize = async (hooks: readonly DbTransactionOutcomeHook[], outcome: DbTransactionOutcome): Promise<void> => {
    for (const hook of hooks) await hook(outcome)
}

describe('PlayCanvas filesystem transaction outcomes', () => {
    let root: string
    let fileService: PlayCanvasProjectFileService
    const scope = { metahubId: 'metahub-1', branchSlug: 'main' }
    const sourcePath = 'playcanvas-projects/project/sourcefiles/main.mjs'

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'upl-playcanvas-outcome-'))
        fileService = new PlayCanvasProjectFileService(root)
    })

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true })
    })

    const resolveSourceFileOutcome = (
        recoveryExecutor: DbExecutor,
        beforeChecksum: string | null,
        afterChecksum: string
    ): Promise<'committed' | 'rolled_back' | 'unknown'> =>
        resolvePlayCanvasFileReferenceOutcome(
            recoveryExecutor,
            schemaName,
            'project',
            [beforeChecksum ? readyFileReference(sourcePath, beforeChecksum) : notReadyFileReference(sourcePath)],
            [readyFileReference(sourcePath, afterChecksum)]
        )

    it('restores a write after the service returned but the outer RLS commit failed', async () => {
        const previous = await fileService.write(scope, sourcePath, 'before')
        const { executor, hooks } = createExecutor()

        await writePlayCanvasFileWithOutcome({
            executor,
            fileService,
            scope,
            sourcePath,
            content: 'after',
            options: { expectedCurrentChecksum: previous.checksum },
            operation: 'test-sourcefile-write',
            resolveUnknown: (recovery, checksum, before) =>
                resolveSourceFileOutcome(recovery, before.exists ? before.file.checksum : null, checksum)
        })

        await expect(fileService.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('after') })
        expect(hooks).toHaveLength(1)
        await finalize(hooks, { status: 'rolled_back', error: new Error('outer COMMIT failed') })
        await expect(fileService.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('before') })
    })

    it('keeps a write after commit and waits for the outer outcome', async () => {
        const { executor, hooks } = createExecutor()
        await writePlayCanvasFileWithOutcome({
            executor,
            fileService,
            scope,
            sourcePath,
            content: 'committed',
            options: { expectedCurrentChecksum: null },
            operation: 'test-sourcefile-create',
            resolveUnknown: (recovery, checksum, before) =>
                resolveSourceFileOutcome(recovery, before.exists ? before.file.checksum : null, checksum)
        })

        expect(hooks).toHaveLength(1)
        await finalize(hooks, { status: 'committed' })
        await expect(fileService.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('committed') })
    })

    it('reconciles an unknown write only when recovery metadata proves the prior state', async () => {
        const previous = await fileService.write(scope, sourcePath, 'before')
        let recoveredRows: ReferenceState[] = [{ state: 'ready', checksum: previous.checksum }]
        const recovery = createExecutor(() => recoveredRows).executor
        const { executor, hooks } = createExecutor()
        await writePlayCanvasFileWithOutcome({
            executor,
            fileService,
            scope,
            sourcePath,
            content: 'after',
            options: { expectedCurrentChecksum: previous.checksum },
            operation: 'test-unknown-sourcefile-write',
            resolveUnknown: (recoveryExecutor, checksum, before) =>
                resolveSourceFileOutcome(recoveryExecutor, before.exists ? before.file.checksum : null, checksum)
        })

        await finalize(hooks, { status: 'unknown', recoveryExecutor: recovery })
        await expect(fileService.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('before') })

        recoveredRows = [{ state: 'ready', checksum: 'unrelated-checksum' }]
        const secondHooks: DbTransactionOutcomeHook[] = []
        const secondExecutor = createExecutor().executor
        secondExecutor.registerTransactionOutcomeHook = (hook) => {
            secondHooks.push(hook)
        }
        await writePlayCanvasFileWithOutcome({
            executor: secondExecutor,
            fileService,
            scope,
            sourcePath,
            content: 'uncertain',
            options: { expectedCurrentChecksum: previous.checksum },
            operation: 'test-ambiguous-sourcefile-write',
            resolveUnknown: (recoveryExecutor, checksum, before) =>
                resolveSourceFileOutcome(recoveryExecutor, before.exists ? before.file.checksum : null, checksum)
        })
        await finalize(secondHooks, { status: 'unknown', recoveryExecutor: recovery })
        await expect(fileService.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('uncertain') })
    })

    it('resolves file outcomes before scene resynchronization and notifies on ambiguous outcomes', async () => {
        const events: string[] = []
        const { executor, hooks } = createExecutor()
        await writePlayCanvasFileWithOutcome({
            executor,
            fileService,
            scope,
            sourcePath,
            content: 'committed scene',
            options: { expectedCurrentChecksum: null },
            operation: 'test-scene-save',
            resolveUnknown: async () => {
                events.push('resolve-commit')
                return 'committed'
            },
            onCommit: async () => events.push('reseed-committed'),
            onUnknown: async () => events.push('reseed-ambiguous')
        })

        await finalize(hooks, { status: 'unknown', recoveryExecutor: createExecutor().executor })
        expect(events).toEqual(['resolve-commit', 'reseed-committed'])

        const currentSceneFile = await fileService.stat(scope, sourcePath)
        expect(currentSceneFile.exists).toBe(true)
        if (!currentSceneFile.exists) throw new Error('Committed scene file was not found')
        const unresolvedHooks: DbTransactionOutcomeHook[] = []
        const unresolvedExecutor = createExecutor().executor
        unresolvedExecutor.registerTransactionOutcomeHook = (hook) => unresolvedHooks.push(hook)
        await writePlayCanvasFileWithOutcome({
            executor: unresolvedExecutor,
            fileService,
            scope,
            sourcePath,
            content: 'ambiguous scene',
            options: { expectedCurrentChecksum: currentSceneFile.checksum },
            operation: 'test-ambiguous-scene-save',
            resolveUnknown: async () => {
                events.push('resolve-ambiguous')
                return 'unknown'
            },
            onCommit: async () => events.push('unexpected-reseed'),
            onUnknown: async () => events.push('reseed-ambiguous')
        })

        await finalize(unresolvedHooks, { status: 'unknown', recoveryExecutor: createExecutor().executor })
        expect(events).toEqual(['resolve-commit', 'reseed-committed', 'resolve-ambiguous', 'reseed-ambiguous'])
    })

    it('stages deletes until commit and restores them on rollback', async () => {
        const previous = await fileService.write(scope, sourcePath, 'preserve me')
        const { executor, hooks } = createExecutor()
        const resolvedDelete = (recovery: DbExecutor) =>
            resolvePlayCanvasFileReferenceOutcome(
                recovery,
                schemaName,
                'project',
                [readyFileReference(sourcePath, previous.checksum)],
                [notReadyFileReference(sourcePath)]
            )

        await stagePlayCanvasFileDeleteWithOutcome({
            executor,
            fileService,
            scope,
            sourcePath,
            expectedChecksum: previous.checksum,
            operation: 'test-sourcefile-delete',
            resolveUnknown: resolvedDelete
        })
        await expect(fileService.stat(scope, sourcePath)).resolves.toMatchObject({ exists: false })
        await finalize(hooks, { status: 'rolled_back' })
        await expect(fileService.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('preserve me') })
    })

    it('removes staged bytes only after the outer commit', async () => {
        const previous = await fileService.write(scope, sourcePath, 'delete on commit')
        const { executor, hooks } = createExecutor()
        await stagePlayCanvasFileDeleteWithOutcome({
            executor,
            fileService,
            scope,
            sourcePath,
            expectedChecksum: previous.checksum,
            operation: 'test-committed-delete',
            resolveUnknown: async () => 'unknown'
        })

        await finalize(hooks, { status: 'committed' })
        await expect(fs.readdir(path.join(fileService.branchRoot(scope), '.trash', 'playcanvas-project-files'))).rejects.toMatchObject({
            code: 'ENOENT'
        })
        await expect(fileService.stat(scope, sourcePath)).resolves.toMatchObject({ exists: false })
    })

    it('preserves both staged and competing bytes on a delete checksum race', async () => {
        const previous = await fileService.write(scope, sourcePath, 'staged')
        const { executor, hooks } = createExecutor()
        await stagePlayCanvasFileDeleteWithOutcome({
            executor,
            fileService,
            scope,
            sourcePath,
            expectedChecksum: previous.checksum,
            operation: 'test-delete-race',
            resolveUnknown: async () => 'unknown'
        })
        await fileService.write(scope, sourcePath, 'concurrent writer')

        await finalize(hooks, { status: 'rolled_back' })

        await expect(fileService.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('concurrent writer') })
        const stagedPath = path.join(fileService.branchRoot(scope), '.trash', 'playcanvas-project-files', 'project')
        const stagedFile = (await fs.readdir(stagedPath)).find((name) => name.endsWith('.stage'))
        expect(stagedFile).toBeDefined()
        await expect(fs.readFile(path.join(stagedPath, stagedFile!))).resolves.toEqual(Buffer.from('staged'))
    })

    it('restores or finalizes project-tree removal on the actual transaction outcome', async () => {
        const scenePath = 'playcanvas-projects/project/scenes/main.json'
        await fileService.write(scope, scenePath, '{"scene":true}')
        const { executor, hooks } = createExecutor()
        await stagePlayCanvasProjectTreeDeleteWithOutcome({
            executor,
            fileService,
            scope,
            projectId: 'project',
            operation: 'test-project-tree-delete',
            resolveUnknown: async () => 'unknown'
        })
        await finalize(hooks, { status: 'rolled_back' })
        await expect(fileService.read(scope, scenePath)).resolves.toMatchObject({ content: Buffer.from('{"scene":true}') })
    })
})
