import type { DbExecutor } from '@universo-react/utils'
import { listAuthorizedRingoSystemEventProviderScopes } from '../../persistence/ringoStore'
import { recordRingoSystemEvent } from '../../services/ringoSystemEventService'

jest.mock('../../persistence/ringoStore', () => ({
    listAuthorizedRingoSystemEventProviderScopes: jest.fn(),
    RINGO_SYSTEM_EVENT_PROVIDER_SCOPE_LIMIT: 100
}))

const listProviderScopes = jest.mocked(listAuthorizedRingoSystemEventProviderScopes)

const consumerApplicationId = '019b0000-0000-7000-8000-000000000001'
const consumerWorkspaceId = '019b0000-0000-7000-8000-000000000002'
const recipientUserId = '550e8400-e29b-41d4-a716-446655440000'
const event = {
    type: 'mission_completed',
    missionName: { en: 'Visit the frontier', ru: 'Посетить рубеж' }
} as const

const createExecutor = () => {
    const calls: Array<{ sql: string; parameters: unknown[] }> = []
    const queryTransactionDepths: number[] = []
    let transactionDepth = 0
    const executor = {
        query: jest.fn(async (sql: string, parameters: unknown[] = []) => {
            queryTransactionDepths.push(transactionDepth)
            calls.push({ sql, parameters })
            if (sql.includes('SELECT id FROM applications.obj_ringo_conversations')) {
                return [{ id: String(parameters[0]) }]
            }
            if (sql.includes('SET last_sequence = last_sequence + 1')) return [{ sequence: '1' }]
            if (sql.includes('INSERT INTO applications.obj_ringo_messages')) return [{ id: String(parameters[0]) }]
            return []
        }),
        transaction: jest.fn(async (callback: (transactionExecutor: DbExecutor) => Promise<unknown>) => {
            transactionDepth += 1
            try {
                return await callback(executor as unknown as DbExecutor)
            } finally {
                transactionDepth -= 1
            }
        }),
        isReleased: jest.fn(() => false)
    } as unknown as DbExecutor
    return { executor, calls, queryTransactionDepths }
}

describe('Ringo source-authored system events', () => {
    beforeEach(() => listProviderScopes.mockReset())

    it('writes private events to every authorized provider application and workspace scope', async () => {
        listProviderScopes.mockResolvedValue([
            {
                providerApplicationId: '019b0000-0000-7000-8000-000000000021',
                providerWorkspaceId: '019b0000-0000-7000-8000-000000000031'
            },
            {
                providerApplicationId: '019b0000-0000-7000-8000-000000000021',
                providerWorkspaceId: '019b0000-0000-7000-8000-000000000032'
            },
            {
                providerApplicationId: '019b0000-0000-7000-8000-000000000022',
                providerWorkspaceId: null
            }
        ])
        const { executor, calls, queryTransactionDepths } = createExecutor()

        await recordRingoSystemEvent(executor, {
            applicationId: consumerApplicationId,
            workspaceId: consumerWorkspaceId,
            recipientUserId,
            eventKey: 'mission-completed:mission-1:1800000000000',
            event
        })

        expect(listProviderScopes).toHaveBeenCalledWith(executor, {
            applicationId: consumerApplicationId,
            actorId: recipientUserId,
            workspaceId: consumerWorkspaceId
        })
        const conversationInserts = calls.filter(({ sql }) => sql.includes('INSERT INTO applications.obj_ringo_conversations'))
        expect(conversationInserts.map(({ parameters }) => parameters.slice(1, 4))).toEqual([
            ['019b0000-0000-7000-8000-000000000021', '019b0000-0000-7000-8000-000000000031', recipientUserId],
            ['019b0000-0000-7000-8000-000000000021', '019b0000-0000-7000-8000-000000000032', recipientUserId],
            ['019b0000-0000-7000-8000-000000000022', null, recipientUserId]
        ])
        expect(calls.filter(({ sql }) => sql.includes('INSERT INTO applications.obj_ringo_messages'))).toHaveLength(3)
        expect(executor.transaction).toHaveBeenCalledTimes(2)
        expect(queryTransactionDepths.every((depth) => depth === 2)).toBe(true)
    })

    it('fails closed when the authorized fanout exceeds its bounded scope limit', async () => {
        listProviderScopes.mockResolvedValue(
            Array.from({ length: 101 }, (_, index) => ({
                providerApplicationId: consumerApplicationId,
                providerWorkspaceId: `019b0000-0000-7000-8000-${String(index + 100).padStart(12, '0')}`
            }))
        )
        const { executor, calls } = createExecutor()

        await expect(
            recordRingoSystemEvent(executor, {
                applicationId: consumerApplicationId,
                workspaceId: consumerWorkspaceId,
                recipientUserId,
                eventKey: 'mission-completed:mission-1:1800000000000',
                event
            })
        ).rejects.toThrow('Ringo system event exceeds the provider scope limit')
        expect(calls).toHaveLength(0)
    })

    it('does not fail the source command or create an orphan stream when no provider is linked', async () => {
        listProviderScopes.mockResolvedValue([])
        const { executor, calls } = createExecutor()

        await expect(
            recordRingoSystemEvent(executor, {
                applicationId: consumerApplicationId,
                workspaceId: null,
                recipientUserId,
                eventKey: 'organization-member-joined:organization-1:invitation-1',
                event: {
                    type: 'organization_member_joined',
                    organizationName: { en: 'Explorers', ru: 'Исследователи' },
                    memberName: { en: 'You', ru: 'Вы' }
                }
            })
        ).resolves.toBeUndefined()

        expect(calls).toHaveLength(0)
    })
})
