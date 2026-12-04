import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import {
    assertSafeRelativePlayCanvasProjectPath,
    computePlayCanvasProjectFileChecksum,
    PlayCanvasProjectFileService
} from '../../domains/playcanvas-projects/services/PlayCanvasProjectFileService'

describe('PlayCanvasProjectFileService', () => {
    let root: string
    let service: PlayCanvasProjectFileService
    const scope = { metahubId: 'metahub-1', branchSlug: 'main' }

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'upl-playcanvas-files-'))
        service = new PlayCanvasProjectFileService(root)
    })

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true })
    })

    it('accepts only playcanvas-projects scoped JSON, JS, shader, and small image asset paths', () => {
        expect(assertSafeRelativePlayCanvasProjectPath('playcanvas-projects/project/scenes/main.json')).toBe(
            'playcanvas-projects/project/scenes/main.json'
        )
        expect(assertSafeRelativePlayCanvasProjectPath('playcanvas-projects/project/generated/script.mjs')).toBe(
            'playcanvas-projects/project/generated/script.mjs'
        )
        expect(assertSafeRelativePlayCanvasProjectPath('playcanvas-projects/project/sourcefiles/script.mjs')).toBe(
            'playcanvas-projects/project/sourcefiles/script.mjs'
        )
        expect(assertSafeRelativePlayCanvasProjectPath('playcanvas-projects/project/assets/texture.png')).toBe(
            'playcanvas-projects/project/assets/texture.png'
        )
        expect(assertSafeRelativePlayCanvasProjectPath('playcanvas-projects/project/assets/material.glsl')).toBe(
            'playcanvas-projects/project/assets/material.glsl'
        )
        expect(() => assertSafeRelativePlayCanvasProjectPath('modules/project/main.ts')).toThrow('playcanvas-projects/')
        expect(() => assertSafeRelativePlayCanvasProjectPath('playcanvas-projects/../main.json')).toThrow('hidden or parent')
        expect(() => assertSafeRelativePlayCanvasProjectPath('playcanvas-projects/project/.secret.json')).toThrow('hidden or parent')
        expect(() => assertSafeRelativePlayCanvasProjectPath('playcanvas-projects/project/assets/texture.svg')).toThrow('not supported')
    })

    it('writes and reads files with checksum validation', async () => {
        const content = JSON.stringify({ entities: [] })
        const checksum = computePlayCanvasProjectFileChecksum(content)
        const written = await service.write(scope, 'playcanvas-projects/project/scenes/main.json', content, {
            expectedChecksum: checksum,
            mime: 'application/json'
        })

        expect(written.checksum).toBe(checksum)
        expect(written.mime).toBe('application/json')

        const read = await service.read(scope, 'playcanvas-projects/project/scenes/main.json')
        expect(read.content.toString('utf8')).toBe(content)
        expect(read.absolutePath).toContain(path.join('metahubs', 'metahub-1', 'branches', 'main'))
    })

    it('writes and reads image assets with extension-bound MIME validation', async () => {
        const image = Buffer.from([0x89, 0x50, 0x4e, 0x47])
        const written = await service.write(scope, 'playcanvas-projects/project/assets/crosshair.png', image, {
            mime: 'image/png'
        })

        expect(written.mime).toBe('image/png')
        expect(written.size).toBe(image.length)

        await expect(
            service.write(scope, 'playcanvas-projects/project/assets/crosshair.png', image, {
                mime: 'image/jpeg'
            })
        ).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.mime.extensionMismatch' })
        })
    })

    it('writes shader source files using the upstream glsl extension', async () => {
        const source = '#version 300 es\nvoid main() {}\n'
        const written = await service.write(scope, 'playcanvas-projects/project/assets/new.glsl', source, {
            mime: 'text/plain'
        })

        expect(written.mime).toBe('text/plain')
        await expect(service.read(scope, 'playcanvas-projects/project/assets/new.glsl')).resolves.toMatchObject({
            content: Buffer.from(source),
            checksum: computePlayCanvasProjectFileChecksum(source)
        })
    })

    it('rejects checksum mismatches', async () => {
        await expect(
            service.write(scope, 'playcanvas-projects/project/scenes/main.json', '{}', { expectedChecksum: 'wrong' })
        ).rejects.toThrow('checksum')
    })

    it('guards writes with the current stored checksum', async () => {
        const path = 'playcanvas-projects/project/scenes/main.json'
        const initial = await service.write(scope, path, '{"version":1}')

        await expect(service.write(scope, path, '{"version":2}', { expectedCurrentChecksum: null })).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.path.currentChecksumMismatch' })
        })
        await expect(
            service.write(scope, path, '{"version":2}', { expectedCurrentChecksum: computePlayCanvasProjectFileChecksum('stale') })
        ).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.path.currentChecksumMismatch' })
        })

        const updated = await service.write(scope, path, '{"version":2}', { expectedCurrentChecksum: initial.checksum })
        expect(updated.checksum).toBe(computePlayCanvasProjectFileChecksum('{"version":2}'))
    })

    it('serializes checksum-guarded concurrent writes for the same path', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        const initial = await service.write(scope, sourcePath, '{"version":1}')

        const results = await Promise.allSettled([
            service.write(scope, sourcePath, '{"version":2}', { expectedCurrentChecksum: initial.checksum }),
            service.write(scope, sourcePath, '{"version":3}', { expectedCurrentChecksum: initial.checksum })
        ])

        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
        expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    })

    it('serializes project-tree deletion with a concurrent child-file write', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        const initial = await service.write(scope, sourcePath, '{"version":1}')
        let writeStarted!: () => void
        let releaseWrite!: () => void
        const writeStartedPromise = new Promise<void>((resolve) => {
            writeStarted = resolve
        })
        const writeGate = new Promise<void>((resolve) => {
            releaseWrite = resolve
        })
        const originalWriteFile = fs.writeFile
        const writeFileSpy = jest.spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
            const target = String(args[0])
            if (target.includes(`${path.sep}main.json.`) && target.endsWith('.tmp')) {
                writeStarted()
                await writeGate
            }
            return originalWriteFile(...args)
        })

        try {
            const writePromise = service.write(scope, sourcePath, '{"version":2}', { expectedCurrentChecksum: initial.checksum })
            await writeStartedPromise

            let deletionFinished = false
            const deletionPromise = service.stageDeleteProjectTree(scope, 'project').then(async (staged) => {
                if (staged) await service.finalizeStagedProjectTreeDelete(staged)
                deletionFinished = true
            })
            await Promise.resolve()
            expect(deletionFinished).toBe(false)

            releaseWrite()
            await Promise.all([writePromise, deletionPromise])
            await expect(service.stat(scope, sourcePath)).resolves.toMatchObject({ exists: false })
        } finally {
            writeFileSpy.mockRestore()
        }
    })

    it('allows creating a new file only when the current checksum expectation is null', async () => {
        const path = 'playcanvas-projects/project/scenes/new.json'
        const written = await service.write(scope, path, '{"created":true}', { expectedCurrentChecksum: null })

        expect(written.checksum).toBe(computePlayCanvasProjectFileChecksum('{"created":true}'))
    })

    it('skips checksum-guarded deletes when newer content replaced the rollback candidate', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        const rollbackCandidate = await service.write(scope, sourcePath, '{"version":1}')
        const newer = await service.write(scope, sourcePath, '{"version":2}', {
            expectedCurrentChecksum: rollbackCandidate.checksum
        })

        await expect(service.deleteIfCurrentChecksum(scope, sourcePath, rollbackCandidate.checksum)).resolves.toBe(false)

        const current = await service.read(scope, sourcePath)
        expect(current.checksum).toBe(newer.checksum)
        expect(current.content.toString('utf8')).toBe('{"version":2}')
    })

    it('deletes only when the current checksum still matches the rollback candidate', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        const rollbackCandidate = await service.write(scope, sourcePath, '{"version":1}')

        await expect(service.deleteIfCurrentChecksum(scope, sourcePath, rollbackCandidate.checksum)).resolves.toBe(true)

        await expect(service.stat(scope, sourcePath)).resolves.toMatchObject({ exists: false })
    })

    it('restores staged delete bytes after restart when metadata still references them', async () => {
        const sourcePath = 'playcanvas-projects/project/sourcefiles/main.mjs'
        const original = await service.write(scope, sourcePath, 'export default 1')
        const staged = await service.stageDeleteIfCurrentChecksum(scope, sourcePath, original.checksum)
        expect(staged).not.toBeNull()
        expect(path.basename(staged!.manifestPath)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/)

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(restartedService.recoverStagedDeletes(scope, 'project', async () => 'rolled_back')).resolves.toBe(1)

        await expect(restartedService.read(scope, sourcePath)).resolves.toMatchObject({
            checksum: original.checksum,
            content: Buffer.from('export default 1')
        })
        await expect(fs.stat(staged!.manifestPath)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('finalizes staged delete bytes after restart when metadata no longer references them', async () => {
        const sourcePath = 'playcanvas-projects/project/assets/unused.json'
        const original = await service.write(scope, sourcePath, '{"unused":true}')
        const staged = await service.stageDeleteIfCurrentChecksum(scope, sourcePath, original.checksum)
        expect(staged).not.toBeNull()

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(restartedService.recoverStagedDeletes(scope, 'project', async () => 'committed')).resolves.toBe(1)

        await expect(restartedService.stat(scope, sourcePath)).resolves.toMatchObject({ exists: false })
        await expect(fs.stat(staged!.stagedPath)).rejects.toMatchObject({ code: 'ENOENT' })
        await expect(fs.stat(staged!.manifestPath)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('treats a staged-delete directory removed before enumeration as an already completed recovery pass', async () => {
        const sourcePath = 'playcanvas-projects/project/assets/raced.json'
        const original = await service.write(scope, sourcePath, '{"raced":true}')
        const staged = await service.stageDeleteIfCurrentChecksum(scope, sourcePath, original.checksum)
        expect(staged).not.toBeNull()

        const readdirSpy = jest
            .spyOn(fs, 'readdir')
            .mockRejectedValueOnce(Object.assign(new Error('staged-delete directory disappeared'), { code: 'ENOENT' }))

        try {
            await expect(service.recoverStagedDeletes(scope, 'project', async () => 'rolled_back')).resolves.toBe(0)
        } finally {
            readdirSpy.mockRestore()
        }

        await expect(service.recoverStagedDeletes(scope, 'project', async () => 'rolled_back')).resolves.toBe(1)
        await expect(service.read(scope, sourcePath)).resolves.toMatchObject({
            checksum: original.checksum,
            content: Buffer.from('{"raced":true}')
        })
    })

    it('preserves staged delete bytes when database outcome cannot be determined after restart', async () => {
        const sourcePath = 'playcanvas-projects/project/sourcefiles/ambiguous.mjs'
        const original = await service.write(scope, sourcePath, 'export default 2')
        const staged = await service.stageDeleteIfCurrentChecksum(scope, sourcePath, original.checksum)
        expect(staged).not.toBeNull()

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(restartedService.recoverStagedDeletes(scope, 'project', async () => 'unknown')).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.transactionRecoveryRequired' })
        })

        await expect(fs.readFile(staged!.stagedPath)).resolves.toEqual(Buffer.from('export default 2'))
        await expect(fs.stat(staged!.manifestPath)).resolves.toBeDefined()
    })

    it('persists private before and intended images and restores the before image after a rollback on restart', async () => {
        const sourcePath = 'playcanvas-projects/project/sourcefiles/main.mjs'
        const before = await service.write(scope, sourcePath, 'export default 1')
        const intended = 'export default 2'
        const writtenChecksum = computePlayCanvasProjectFileChecksum(intended)
        const result = await service.writeSnapshotRestoreFile(scope, sourcePath, intended, { expectedChecksum: writtenChecksum }, [
            { state: 'ready', checksum: before.checksum }
        ])
        const journalRoot = path.join(service.branchRoot(scope), '.trash', 'playcanvas-project-file-restores')
        const beforeStat = await fs.stat(path.join(journalRoot, `${result.recoveryOperationId}.before`))
        const intentStat = await fs.stat(path.join(journalRoot, `${result.recoveryOperationId}.intent`))
        const manifestStat = await fs.stat(path.join(journalRoot, `${result.recoveryOperationId}.json`))
        const directoryStat = await fs.stat(journalRoot)

        expect(directoryStat.mode & 0o777).toBe(0o700)
        expect(beforeStat.mode & 0o777).toBe(0o600)
        expect(intentStat.mode & 0o777).toBe(0o600)
        expect(manifestStat.mode & 0o777).toBe(0o600)

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(
            restartedService.recoverSnapshotRestoreWrites(scope, async () => [{ state: 'ready', checksum: before.checksum }], [
                result.recoveryOperationId
            ])
        ).resolves.toBe(1)
        await expect(restartedService.read(scope, sourcePath)).resolves.toMatchObject({
            checksum: before.checksum,
            content: Buffer.from('export default 1')
        })
        await expect(fs.stat(path.join(journalRoot, `${result.recoveryOperationId}.json`))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('keeps committed intended bytes and removes its journal after restart', async () => {
        const sourcePath = 'playcanvas-projects/project/assets/committed.json'
        const before = await service.write(scope, sourcePath, '{"before":true}')
        const intended = '{"committed":true}'
        const writtenChecksum = computePlayCanvasProjectFileChecksum(intended)
        const result = await service.writeSnapshotRestoreFile(scope, sourcePath, intended, { expectedChecksum: writtenChecksum }, [
            { state: 'ready', checksum: before.checksum }
        ])
        const restartedService = new PlayCanvasProjectFileService(root)

        await expect(
            restartedService.recoverSnapshotRestoreWrites(scope, async () => [{ state: 'ready', checksum: writtenChecksum }], [
                result.recoveryOperationId
            ])
        ).resolves.toBe(1)
        await expect(restartedService.read(scope, sourcePath)).resolves.toMatchObject({
            checksum: writtenChecksum,
            content: Buffer.from(intended)
        })
        await expect(
            fs.stat(
                path.join(service.branchRoot(scope), '.trash', 'playcanvas-project-file-restores', `${result.recoveryOperationId}.json`)
            )
        ).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('replays persisted intended bytes if a crash occurs after commit but before the target write', async () => {
        const sourcePath = 'playcanvas-projects/project/sourcefiles/replay.mjs'
        const before = await service.write(scope, sourcePath, 'export default "before"')
        const intended = 'export default "committed"'
        const writtenChecksum = computePlayCanvasProjectFileChecksum(intended)
        const writeSpy = jest.spyOn(service, 'write').mockRejectedValueOnce(new Error('simulated process stop'))

        await expect(
            service.writeSnapshotRestoreFile(scope, sourcePath, intended, { expectedChecksum: writtenChecksum }, [
                { state: 'ready', checksum: before.checksum }
            ])
        ).rejects.toThrow('simulated process stop')
        writeSpy.mockRestore()

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(
            restartedService.recoverSnapshotRestoreWrites(scope, async () => [{ state: 'ready', checksum: writtenChecksum }])
        ).resolves.toBe(1)
        await expect(restartedService.read(scope, sourcePath)).resolves.toMatchObject({
            checksum: writtenChecksum,
            content: Buffer.from(intended)
        })
    })

    it('preserves the journal and current file when durable references are ambiguous', async () => {
        const sourcePath = 'playcanvas-projects/project/assets/ambiguous.json'
        const before = await service.write(scope, sourcePath, '{"before":true}')
        const intended = '{"intended":true}'
        const result = await service.writeSnapshotRestoreFile(
            scope,
            sourcePath,
            intended,
            { expectedChecksum: computePlayCanvasProjectFileChecksum(intended) },
            [{ state: 'ready', checksum: before.checksum }]
        )
        const restartedService = new PlayCanvasProjectFileService(root)

        await expect(
            restartedService.recoverSnapshotRestoreWrites(scope, async () => [
                { state: 'ready', checksum: computePlayCanvasProjectFileChecksum('{"different":true}') }
            ])
        ).rejects.toMatchObject({ details: expect.objectContaining({ messageCode: 'playcanvas.files.transactionRecoveryRequired' }) })
        await expect(restartedService.read(scope, sourcePath)).resolves.toMatchObject({
            checksum: computePlayCanvasProjectFileChecksum(intended),
            content: Buffer.from(intended)
        })
        await expect(
            fs.stat(
                path.join(service.branchRoot(scope), '.trash', 'playcanvas-project-file-restores', `${result.recoveryOperationId}.json`)
            )
        ).resolves.toBeDefined()
    })

    it('fails closed when the snapshot restore journal directory is a symlink', async () => {
        const branchRoot = service.branchRoot(scope)
        const journalRoot = path.join(branchRoot, '.trash', 'playcanvas-project-file-restores')
        const symlinkTarget = path.join(branchRoot, 'journal-target')
        await fs.mkdir(path.dirname(journalRoot), { recursive: true })
        await fs.mkdir(symlinkTarget, { recursive: true })
        await fs.symlink(symlinkTarget, journalRoot, 'dir')

        await expect(service.recoverSnapshotRestoreWrites(scope, async () => [])).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.transactionRecoveryRequired' })
        })
    })

    it('renames files while preserving checksum and refusing to clobber the target', async () => {
        const sourcePath = 'playcanvas-projects/project/assets/source.mjs'
        const targetPath = 'playcanvas-projects/project/assets/renamed.mjs'
        const source = await service.write(scope, sourcePath, 'export default 1')

        const moved = await service.rename(scope, sourcePath, targetPath, { expectedChecksum: source.checksum })

        expect(moved.checksum).toBe(source.checksum)
        await expect(service.stat(scope, sourcePath)).resolves.toMatchObject({ exists: false })
        await expect(service.stat(scope, targetPath)).resolves.toMatchObject({ exists: true, checksum: source.checksum })

        const replacementPath = 'playcanvas-projects/project/assets/replacement.mjs'
        const replacement = await service.write(scope, replacementPath, 'export default 2')
        await expect(service.rename(scope, targetPath, replacementPath)).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.path.targetAlreadyExists' })
        })
        await expect(service.read(scope, replacementPath)).resolves.toMatchObject({ checksum: replacement.checksum })
        await expect(service.read(scope, targetPath)).resolves.toMatchObject({ checksum: source.checksum })
    })

    it('rejects symlink escapes', async () => {
        const outsideRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'upl-playcanvas-outside-'))
        const branchRoot = service.branchRoot(scope)
        await fs.mkdir(path.join(branchRoot, 'playcanvas-projects', 'project'), { recursive: true })
        await fs.symlink(outsideRoot, path.join(branchRoot, 'playcanvas-projects', 'project', 'linked'))

        await expect(service.write(scope, 'playcanvas-projects/project/linked/main.json', '{}')).rejects.toThrow()
        await fs.rm(outsideRoot, { recursive: true, force: true })
    })

    it('rejects symlinked files that still resolve inside the branch root', async () => {
        const branchRoot = service.branchRoot(scope)
        const projectRoot = path.join(branchRoot, 'playcanvas-projects', 'project')
        await fs.mkdir(path.join(projectRoot, 'scenes'), { recursive: true })
        await fs.writeFile(path.join(projectRoot, 'scenes', 'target.json'), '{}')
        await fs.symlink(path.join(projectRoot, 'scenes', 'target.json'), path.join(projectRoot, 'scenes', 'link.json'))

        await expect(service.read(scope, 'playcanvas-projects/project/scenes/link.json')).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.path.symlinkUnsupported' })
        })
        await expect(service.write(scope, 'playcanvas-projects/project/scenes/link.json', '{"next":true}')).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.path.symlinkUnsupported' })
        })
        await expect(service.delete(scope, 'playcanvas-projects/project/scenes/link.json')).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.path.symlinkUnsupported' })
        })
    })

    it('deletes metahub project trees safely', async () => {
        const targetScope = { metahubId: 'metahub-2', branchSlug: 'main' }
        await service.write(targetScope, 'playcanvas-projects/project/scenes/main.json', '{}')
        await service.deleteMetahubTree('metahub-2')
        const stat = await service.stat(targetScope, 'playcanvas-projects/project/scenes/main.json')
        expect(stat.exists).toBe(false)
    })

    it('keeps deleted project bytes staged until the database transaction commits', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        await service.write(scope, sourcePath, '{}')

        const staged = await service.stageDeleteProjectTree(scope, 'project')
        expect(staged).not.toBeNull()
        expect(path.basename(staged!.manifestPath)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/)

        const stat = await service.stat(scope, sourcePath)
        expect(stat.exists).toBe(false)
        const trashRoot = path.join(service.branchRoot(scope), '.trash', 'playcanvas-project-tree-deletes')
        await expect(fs.readdir(trashRoot)).resolves.toEqual(
            expect.arrayContaining([path.basename(staged!.manifestPath), path.basename(staged!.stagedRoot)])
        )

        await service.finalizeStagedProjectTreeDelete(staged!)
        await expect(fs.readdir(trashRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('restores a staged project tree on rollback without clobbering a competing target', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        await service.write(scope, sourcePath, '{"before":true}')
        const staged = await service.stageDeleteProjectTree(scope, 'project')
        expect(staged).not.toBeNull()

        await service.restoreStagedProjectTreeDelete(staged!)

        await expect(service.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('{"before":true}') })
    })

    it('restores a staged project tree after a process restart when its project row still exists', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        await service.write(scope, sourcePath, '{"before":true}')
        const staged = await service.stageDeleteProjectTree(scope, 'project')
        expect(staged).not.toBeNull()

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(
            restartedService.recoverStagedProjectTreeDeletes(scope, async (projectId) =>
                projectId === 'project' ? 'rolled_back' : 'unknown'
            )
        ).resolves.toBe(1)

        await expect(restartedService.read(scope, sourcePath)).resolves.toMatchObject({ content: Buffer.from('{"before":true}') })
        await expect(fs.stat(staged!.manifestPath)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('finalizes a staged project tree after a process restart when its project row is absent', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        await service.write(scope, sourcePath, '{"before":true}')
        const staged = await service.stageDeleteProjectTree(scope, 'project')
        expect(staged).not.toBeNull()

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(restartedService.recoverStagedProjectTreeDeletes(scope, async () => 'committed')).resolves.toBe(1)

        await expect(restartedService.stat(scope, sourcePath)).resolves.toMatchObject({ exists: false })
        await expect(fs.stat(staged!.stagedRoot)).rejects.toMatchObject({ code: 'ENOENT' })
        await expect(fs.stat(staged!.manifestPath)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('resumes committed project tree cleanup after a partial recursive removal', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        await service.write(scope, sourcePath, '{"before":true}')
        const staged = await service.stageDeleteProjectTree(scope, 'project')
        expect(staged).not.toBeNull()
        await fs.rm(path.join(staged!.stagedRoot, 'scenes', 'main.json'))

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(restartedService.recoverStagedProjectTreeDeletes(scope, async () => 'committed')).resolves.toBe(1)

        await expect(restartedService.stat(scope, sourcePath)).resolves.toMatchObject({ exists: false })
        await expect(fs.stat(staged!.stagedRoot)).rejects.toMatchObject({ code: 'ENOENT' })
        await expect(fs.stat(staged!.manifestPath)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('fails closed and preserves an orphan staged project tree without a journal', async () => {
        const operationId = '00000000-0000-4000-8000-000000000001'
        const stagedDirectory = path.join(service.branchRoot(scope), '.trash', 'playcanvas-project-tree-deletes')
        const orphanStagedRoot = path.join(stagedDirectory, `${operationId}.stage`)
        await fs.mkdir(orphanStagedRoot, { recursive: true })

        await expect(service.recoverStagedProjectTreeDeletes(scope, async () => 'unknown')).rejects.toMatchObject({
            statusCode: 503,
            details: expect.objectContaining({ messageCode: 'playcanvas.files.transactionRecoveryRequired' })
        })
        await expect(fs.stat(orphanStagedRoot)).resolves.toBeDefined()
    })

    it('fails closed and preserves a staged project tree when the database outcome is unknown', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        await service.write(scope, sourcePath, '{"before":true}')
        const staged = await service.stageDeleteProjectTree(scope, 'project')
        expect(staged).not.toBeNull()

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(restartedService.recoverStagedProjectTreeDeletes(scope, async () => 'unknown')).rejects.toMatchObject({
            statusCode: 503,
            details: expect.objectContaining({ messageCode: 'playcanvas.files.transactionRecoveryRequired' })
        })

        await expect(fs.readFile(path.join(staged!.stagedRoot, 'scenes', 'main.json'), 'utf8')).resolves.toBe('{"before":true}')
        await expect(fs.stat(staged!.manifestPath)).resolves.toBeDefined()
    })

    it('fails closed without deleting a staged project tree whose checksum no longer matches its journal', async () => {
        const sourcePath = 'playcanvas-projects/project/scenes/main.json'
        await service.write(scope, sourcePath, '{"before":true}')
        const staged = await service.stageDeleteProjectTree(scope, 'project')
        expect(staged).not.toBeNull()
        const stagedFilePath = path.join(staged!.stagedRoot, 'scenes', 'main.json')
        await fs.writeFile(stagedFilePath, '{"changed":true}')

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(restartedService.recoverStagedProjectTreeDeletes(scope, async () => 'rolled_back')).rejects.toMatchObject({
            statusCode: 503,
            details: expect.objectContaining({ messageCode: 'playcanvas.files.transactionRecoveryRequired' })
        })

        await expect(fs.readFile(stagedFilePath, 'utf8')).resolves.toBe('{"changed":true}')
        await expect(fs.stat(staged!.manifestPath)).resolves.toBeDefined()
    })

    it('detects a changed tree with the same unframed byte stream as the staged original', async () => {
        const firstPath = 'playcanvas-projects/project/scenes/a.json'
        const secondPath = 'playcanvas-projects/project/scenes/b.json'
        await service.write(scope, firstPath, 'x')
        await service.write(scope, secondPath, 'y')
        const staged = await service.stageDeleteProjectTree(scope, 'project')
        expect(staged).not.toBeNull()

        const stagedFirstPath = path.join(staged!.stagedRoot, 'scenes', 'a.json')
        const stagedSecondPath = path.join(staged!.stagedRoot, 'scenes', 'b.json')
        const ambiguousLegacyBytes = Buffer.concat([Buffer.from('x'), Buffer.from('f\0scenes/b.json\0'), Buffer.from('y')])
        await fs.rm(stagedSecondPath)
        await fs.writeFile(stagedFirstPath, ambiguousLegacyBytes)

        const restartedService = new PlayCanvasProjectFileService(root)
        await expect(restartedService.recoverStagedProjectTreeDeletes(scope, async () => 'rolled_back')).rejects.toMatchObject({
            statusCode: 503,
            details: expect.objectContaining({ messageCode: 'playcanvas.files.transactionRecoveryRequired' })
        })

        await expect(fs.readFile(stagedFirstPath)).resolves.toEqual(ambiguousLegacyBytes)
        await expect(fs.stat(staged!.manifestPath)).resolves.toBeDefined()
    })
})
