import type { DbExecutor } from '@universo-react/utils'
import { PlayCanvasProjectsServiceBase } from '../../domains/playcanvas-projects/services/playCanvasProjectsServiceBase'
import type { MetahubSchemaService } from '../../domains/metahubs/services/MetahubSchemaService'
import {
    buildPlayCanvasMetahubLifecycleLockKey,
    buildPlayCanvasProjectLifecycleLockKey
} from '../../domains/playcanvas-projects/services/playCanvasLifecycleLocks'

class LifecycleReadLockTestService extends PlayCanvasProjectsServiceBase {}

describe('PlayCanvas project lifecycle read locks', () => {
    it('uses shared metahub and project locks in the same order as lifecycle writers', async () => {
        const calls: Array<[string, unknown[] | undefined]> = []
        const query = jest.fn(async (sql: string, params?: unknown[]) => {
            calls.push([sql, params])
            return []
        })
        const tx = { query, isReleased: () => false } as unknown as DbExecutor
        const executor = {
            query,
            isReleased: () => false,
            transaction: jest.fn(async (work: (executor: DbExecutor) => Promise<unknown>) => work(tx))
        } as unknown as DbExecutor
        const service = new LifecycleReadLockTestService(executor, {} as MetahubSchemaService)

        await expect(service.withEditorRealtimeSceneReadLock('metahub-1', 'project-1', async () => 'scene seeded')).resolves.toBe(
            'scene seeded'
        )

        expect(calls).toEqual([
            ['SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))', [buildPlayCanvasMetahubLifecycleLockKey('metahub-1')]],
            [
                'SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))',
                [buildPlayCanvasProjectLifecycleLockKey('metahub-1', 'project-1')]
            ]
        ])
        expect(executor.transaction).toHaveBeenCalledTimes(1)
    })
})
