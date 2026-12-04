import type { DbExecutor } from '@universo-react/utils/database'
import { PlayCanvasProjectsServiceBase } from '../../domains/playcanvas-projects/services/playCanvasProjectsServiceBase'
import { installPlayCanvasTransactionOutcomeTestSupport } from './playCanvasTransactionOutcomeTestSupport'

const schemaName = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'
const projectId = 'project-1'
const sourcePath = `playcanvas-projects/${projectId}/sourcefiles/recovered.mjs`
const checksum = 'a'.repeat(64)

class LifecycleProbeService extends PlayCanvasProjectsServiceBase {
    runRecoveryBeforeWork(events: string[]) {
        return this.runProjectLifecycleLocked('metahub-1', projectId, async () => {
            events.push('project-work')
            return 'project-work-ran'
        })
    }
}

describe('PlayCanvas project file recovery integration', () => {
    it('reconciles staged deletes under the lifecycle lock before project work runs', async () => {
        let resolvedOutcome: string | undefined
        const events: string[] = []
        const executor = {
            query: jest.fn(async () => [] as unknown[])
        } as unknown as DbExecutor
        installPlayCanvasTransactionOutcomeTestSupport(executor, { ensureTransaction: true })

        const schemaService = { ensureSchema: jest.fn(async () => schemaName) }
        const fileService = {
            recoverStagedDeletes: jest.fn(
                async (_scope: unknown, _id: string, resolveOutcome: (path: string, hash: string) => Promise<string>) => {
                    events.push('file-delete-recovery')
                    resolvedOutcome = await resolveOutcome(sourcePath, checksum)
                    return 1
                }
            ),
            recoverStagedProjectTreeDeletes: jest.fn(async (_scope: unknown, resolveOutcome: (id: string) => Promise<string>) => {
                events.push('project-tree-delete-recovery')
                resolvedOutcome = await resolveOutcome(projectId)
                return 1
            }),
            recoverSnapshotRestoreWrites: jest.fn(async (_scope: unknown, resolveReferences: (path: string) => Promise<unknown[]>) => {
                events.push('snapshot-restore-recovery')
                await resolveReferences(sourcePath)
                return 1
            })
        }
        const service = new LifecycleProbeService(executor, schemaService as never, fileService as never)

        await expect(service.runRecoveryBeforeWork(events)).resolves.toBe('project-work-ran')

        expect(fileService.recoverStagedDeletes).toHaveBeenCalledWith(
            { metahubId: 'metahub-1', branchSlug: schemaName },
            projectId,
            expect.any(Function)
        )
        expect(resolvedOutcome).toBe('committed')
        expect(fileService.recoverStagedProjectTreeDeletes).toHaveBeenCalledWith(
            { metahubId: 'metahub-1', branchSlug: schemaName },
            expect.any(Function)
        )
        expect(fileService.recoverSnapshotRestoreWrites).toHaveBeenCalledWith(
            { metahubId: 'metahub-1', branchSlug: schemaName },
            expect.any(Function)
        )
        expect(events).toEqual(['file-delete-recovery', 'project-tree-delete-recovery', 'snapshot-restore-recovery', 'project-work'])
    })

    it('fails closed before project work when a pending snapshot restore has an unknown outcome', async () => {
        const events: string[] = []
        const executor = { query: jest.fn(async () => [] as unknown[]) } as unknown as DbExecutor
        installPlayCanvasTransactionOutcomeTestSupport(executor, { ensureTransaction: true })
        const schemaService = { ensureSchema: jest.fn(async () => schemaName) }
        const fileService = {
            recoverSnapshotRestoreWrites: jest.fn(async () => {
                throw new Error('snapshot restore outcome is ambiguous')
            })
        }
        const service = new LifecycleProbeService(executor, schemaService as never, fileService as never)

        await expect(service.runRecoveryBeforeWork(events)).rejects.toThrow('snapshot restore outcome is ambiguous')

        expect(events).toEqual([])
    })
})
