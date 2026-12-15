import type { DbExecutor } from '@universo-react/utils'
import { appendPrivateRingoSystemEvent } from '../../persistence/ringoSystemEventStore'

describe('Ringo private system event persistence', () => {
    it('serializes one recipient stream and appends each source event once', async () => {
        const conversationId = '019b0000-0000-7000-8000-000000000011'
        const eventHashes = new Set<string>()
        const calls: Array<{ sql: string; parameters: unknown[] }> = []
        let sequence = 0
        let storedConversationId: string | null = null
        const executor = {
            query: jest.fn(async (sql: string, parameters: unknown[] = []) => {
                calls.push({ sql, parameters })
                if (sql.includes('SELECT pg_advisory_xact_lock')) return []
                if (sql.includes('SELECT conversation_id AS "conversationId"')) {
                    return storedConversationId ? [{ conversationId: storedConversationId }] : []
                }
                if (sql.includes('INSERT INTO applications.obj_ringo_system_event_streams')) {
                    storedConversationId = String(parameters[4])
                    return []
                }
                if (sql.includes('SELECT id FROM applications.obj_ringo_conversations')) return [{ id: conversationId }]
                if (sql.includes('SELECT id') && sql.includes('system_event_key_hash = $2')) {
                    return eventHashes.has(String(parameters[1])) ? [{ id: '019b0000-0000-7000-8000-000000000012' }] : []
                }
                if (sql.includes('SET last_sequence = last_sequence + 1')) return [{ sequence: String(++sequence) }]
                if (sql.includes('INSERT INTO applications.obj_ringo_messages')) {
                    eventHashes.add(String(parameters[4]))
                    return [{ id: String(parameters[0]) }]
                }
                return []
            })
        } as unknown as DbExecutor
        const input = {
            applicationId: '019b0000-0000-7000-8000-000000000001',
            workspaceId: '019b0000-0000-7000-8000-000000000002',
            recipientUserId: '550e8400-e29b-41d4-a716-446655440000',
            eventKey: 'mission-completed:019b0000-0000-7000-8000-000000000003:1800000000000',
            event: {
                type: 'mission_completed',
                missionName: { en: 'Visit the frontier', ru: 'Посетить рубеж' }
            }
        } as const

        await appendPrivateRingoSystemEvent(executor, input)
        await appendPrivateRingoSystemEvent(executor, input)

        expect(sequence).toBe(1)
        expect(calls.filter(({ sql }) => sql.includes('INSERT INTO applications.obj_ringo_conversations'))).toHaveLength(1)
        expect(calls.filter(({ sql }) => sql.includes('INSERT INTO applications.obj_ringo_system_event_streams'))).toHaveLength(1)
        expect(calls.filter(({ sql }) => sql.includes('INSERT INTO applications.rel_ringo_conversation_participants'))).toHaveLength(1)
        expect(calls.filter(({ sql }) => sql.includes('INSERT INTO applications.obj_ringo_messages'))).toHaveLength(1)
        expect(calls.find(({ sql }) => sql.includes('SELECT pg_advisory_xact_lock'))?.parameters).toEqual([
            `${input.applicationId}\n${input.workspaceId}\n${input.recipientUserId}`
        ])
        expect(calls.find(({ sql }) => sql.includes('INSERT INTO applications.obj_ringo_messages'))?.parameters[3]).toBe(
            JSON.stringify(input.event)
        )
    })
})
