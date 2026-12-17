import type { DbExecutor } from '@universo-react/utils'
import {
    RINGO_CONTRACT_VERSION,
    activateRingoProviderLink,
    addAuthorizedRingoParticipant,
    createRingoConversation,
    findActiveRingoWorkspaceName,
    hasActiveRingoApplicationMembership,
    isRevokedRingoParticipantSelfReplay,
    listActiveRingoWorkspaceNames,
    listRingoProviderCandidateApplications,
    listActiveRingoConsumerWorkspaceScopesForParticipant,
    listAuthorizedRingoConversations,
    listAuthorizedRingoMessages,
    listAuthorizedRingoParticipants,
    listAuthorizedRingoSystemEventProviderScopes,
    markAuthorizedRingoConversationRead,
    revokeAuthorizedRingoParticipant
} from '../../persistence/ringoStore'

const actorId = '019b0000-0000-7000-8000-000000000001'
const secondActorId = '019b0000-0000-7000-8000-000000000101'
const consumerApplicationId = '019b0000-0000-7000-8000-000000000002'
const secondConsumerApplicationId = '019b0000-0000-7000-8000-000000000003'
const secondConsumerWorkspaceId = '019b0000-0000-7000-8000-000000000103'
const providerApplicationId = '019b0000-0000-7000-8000-000000000004'
const workspaceId = '019b0000-0000-7000-8000-000000000005'
const providerWorkspaceId = '019b0000-0000-7000-8000-000000000105'
const conversationId = '019b0000-0000-7000-8000-000000000006'

describe('Ringo provider-owned history persistence', () => {
    let query: jest.Mock
    let executor: DbExecutor

    beforeEach(() => {
        query = jest.fn()
        executor = { query } as unknown as DbExecutor
    })

    it('checks active application membership through the Ringo store executor', async () => {
        query.mockResolvedValueOnce([{ id: actorId }])

        await expect(hasActiveRingoApplicationMembership(executor, consumerApplicationId, actorId)).resolves.toBe(true)

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('applications.rel_application_users member')
        expect(sql).toContain('member.application_id = $1')
        expect(sql).toContain('member.user_id = $2')
        expect(parameters).toEqual([consumerApplicationId, actorId])
    })

    it('lists only manageable provider candidates and bounds app/workspace-scoped links and search', async () => {
        const candidate = {
            providerApplicationId,
            providerNameContent: 'Provider',
            schemaName: 'app_provider',
            workspacesEnabled: true
        }
        query.mockResolvedValueOnce([candidate])

        await expect(
            listRingoProviderCandidateApplications(executor, {
                applicationId: consumerApplicationId,
                actorId,
                workspaceId,
                locale: 'ru',
                search: 'Орбита',
                limit: 90,
                includeAllApplications: false
            })
        ).resolves.toEqual([candidate])

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('provider.id <> $1')
        expect(sql).toContain("provider_manager.role IN ('owner', 'admin')")
        expect(sql).toContain('active_link.consumer_application_id = $1')
        expect(sql).toContain('active_link.consumer_workspace_id IS NOT DISTINCT FROM $4::uuid')
        expect(sql).toContain('strpos(lower(')
        expect(sql).toContain('LIMIT $9')
        expect(parameters).toEqual([consumerApplicationId, actorId, false, workspaceId, 'messaging.conversations', '2', 'ru', 'Орбита', 50])
    })

    it('loads active workspace display metadata through the persistence boundary', async () => {
        const schemaName = 'app_019b0000000070008000000000000105'
        const workspace = { id: providerWorkspaceId, name: 'Workspace North' }
        query.mockResolvedValueOnce([workspace]).mockResolvedValueOnce([workspace])

        await expect(findActiveRingoWorkspaceName(executor, schemaName, providerWorkspaceId)).resolves.toEqual(workspace)
        await expect(listActiveRingoWorkspaceNames(executor, schemaName, [providerWorkspaceId], 500)).resolves.toEqual([workspace])

        const [findSql, findParameters] = query.mock.calls[0] as [string, unknown[]]
        expect(findSql).toContain('_app_workspaces')
        expect(findSql).toContain('WHERE id = $1')
        expect(findSql).toContain("COALESCE(status, 'active') = 'active'")
        expect(findParameters).toEqual([providerWorkspaceId])

        const [listSql, listParameters] = query.mock.calls[1] as [string, unknown[]]
        expect(listSql).toContain('id = ANY($1::uuid[])')
        expect(listSql).toContain('LIMIT $2')
        expect(listParameters).toEqual([[providerWorkspaceId], 50])
    })

    it('resolves invitee scopes in other active consumer applications mapped to the same provider workspace', async () => {
        query.mockResolvedValueOnce([{ applicationId: secondConsumerApplicationId, workspaceId: secondConsumerWorkspaceId }])

        await expect(
            listActiveRingoConsumerWorkspaceScopesForParticipant(executor, providerApplicationId, providerWorkspaceId, secondActorId)
        ).resolves.toEqual([{ applicationId: secondConsumerApplicationId, workspaceId: secondConsumerWorkspaceId }])

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('consumer_member.user_id = $3')
        expect(sql).toContain('l.provider_workspace_id IS NOT DISTINCT FROM $2::uuid')
        expect(sql).toContain("l.access_state = 'active'")
        expect(sql).toContain('l.consumer_workspace_id AS "workspaceId"')
        expect(parameters).toEqual([providerApplicationId, providerWorkspaceId, secondActorId, 'messaging.conversations', '2'])
    })

    it('lists every authorized provider workspace for source-authored events with a bounded query', async () => {
        const scopes = [
            { providerApplicationId, providerWorkspaceId },
            { providerApplicationId, providerWorkspaceId: null }
        ]
        query.mockResolvedValueOnce(scopes)

        await expect(
            listAuthorizedRingoSystemEventProviderScopes(executor, {
                applicationId: consumerApplicationId,
                actorId,
                workspaceId
            })
        ).resolves.toEqual(scopes)

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('SELECT DISTINCT')
        expect(sql).toContain('l.provider_application_id AS "providerApplicationId"')
        expect(sql).toContain('l.provider_workspace_id AS "providerWorkspaceId"')
        expect(sql).toContain('consumer_member.user_id = $2')
        expect(sql).toContain("l.access_state = 'active'")
        expect(sql).toContain('(l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $3::uuid)')
        expect(sql).toContain('ORDER BY l.provider_application_id ASC, l.provider_workspace_id ASC NULLS FIRST')
        expect(sql).toContain('LIMIT $6')
        expect(parameters).toEqual([consumerApplicationId, actorId, workspaceId, 'messaging.conversations', '2', 101])
    })

    it('stores and updates the consumer-to-provider workspace mapping with canonical applicationId scope', async () => {
        query.mockResolvedValueOnce([]).mockResolvedValueOnce([
            {
                id: '019b0000-0000-7000-8000-000000000011',
                providerApplicationId,
                capability: 'messaging.conversations',
                contractVersion: '2',
                workspaceId,
                providerWorkspaceId
            }
        ])

        const link = await activateRingoProviderLink(executor, {
            applicationId: consumerApplicationId,
            providerApplicationId,
            actorId,
            workspaceId,
            providerWorkspaceId,
            locale: 'en'
        })

        expect(link).toMatchObject({ workspaceId, providerWorkspaceId })
        const [insertSql, insertParameters] = query.mock.calls[0] as [string, unknown[]]
        expect(insertSql).toContain('consumer_workspace_id, provider_workspace_id')
        expect(insertSql).toContain('WHERE consumer.id = $2')
        expect(insertParameters).toEqual(
            expect.arrayContaining([consumerApplicationId, providerApplicationId, workspaceId, providerWorkspaceId, actorId])
        )
        const [reactivateSql, reactivateParameters] = query.mock.calls[1] as [string, unknown[]]
        expect(reactivateSql).toContain('SET provider_workspace_id = $7')
        expect(reactivateSql).toContain('consumer_workspace_id IS NOT DISTINCT FROM $6::uuid')
        expect(reactivateParameters.slice(1)).toEqual([
            consumerApplicationId,
            providerApplicationId,
            'messaging.conversations',
            '2',
            workspaceId,
            providerWorkspaceId,
            actorId
        ])
    })

    it('lists one provider history through each authorized consumer scope', async () => {
        const canonicalConversation = {
            id: conversationId,
            providerApplicationId,
            providerName: 'Ringo',
            workspaceId: providerWorkspaceId,
            workspaceName: null,
            lastSequence: '4',
            unreadCount: 3,
            isSystemEventStream: false,
            createdAt: '2026-12-06T10:00:00.123456Z'
        }
        query.mockResolvedValue([canonicalConversation])

        const firstConsumerPage = await listAuthorizedRingoConversations(
            executor,
            { applicationId: consumerApplicationId, actorId, workspaceId, locale: 'ru' },
            null,
            26
        )
        const secondConsumerPage = await listAuthorizedRingoConversations(
            executor,
            { applicationId: secondConsumerApplicationId, actorId, workspaceId: secondConsumerWorkspaceId, locale: 'ru' },
            null,
            26
        )

        expect(firstConsumerPage.map(({ id }) => id)).toEqual([conversationId])
        expect(secondConsumerPage.map(({ id }) => id)).toEqual([conversationId])
        expect(firstConsumerPage.map(({ unreadCount }) => unreadCount)).toEqual([3])
        const [sql, firstParameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('c.provider_application_id = $1')
        expect(sql).toContain('l.consumer_application_id = $1')
        expect(sql).toContain('participant.user_id = $2')
        expect(sql).toContain('unread_message.sequence > participant.last_read_sequence')
        expect(sql).toContain('unread_message.sender_id IS DISTINCT FROM $2')
        expect(sql).toContain('current_member.user_id = $2')
        expect(sql).not.toContain('provider_member')
        expect(sql).toContain('c.workspace_id IS NOT DISTINCT FROM $3::uuid')
        expect(sql).toContain('l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $3::uuid')
        expect(sql).toContain('l.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id')
        expect(sql).toContain('LIMIT $8')
        expect(sql).toContain('provider.name')
        expect(sql).not.toContain('c.consumer_application_id')
        expect(sql).not.toContain('c.provider_link_id')
        expect(firstParameters).toEqual([
            consumerApplicationId,
            actorId,
            workspaceId,
            'messaging.conversations',
            '2',
            null,
            null,
            26,
            'ru',
            90
        ])
        expect((query.mock.calls[1]?.[1] as unknown[])[0]).toBe(secondConsumerApplicationId)
    })

    it('reads the same canonical conversation and messages from the provider Application scope', async () => {
        query
            .mockResolvedValueOnce([
                {
                    id: conversationId,
                    providerApplicationId,
                    providerName: 'Ringo',
                    workspaceId: providerWorkspaceId,
                    workspaceName: null,
                    lastSequence: '4',
                    createdAt: '2026-12-06T10:00:00.123456Z'
                }
            ])
            .mockResolvedValueOnce([
                {
                    id: '019b0000-0000-7000-8000-000000000111',
                    conversationId,
                    sequence: '4',
                    senderId: secondActorId,
                    content: 'shared provider history',
                    createdAt: '2026-12-06T10:01:00.000Z',
                    requestFingerprint: 'b'.repeat(64)
                }
            ])

        const providerScope = { applicationId: providerApplicationId, actorId, workspaceId: providerWorkspaceId, locale: 'en' as const }
        const conversations = await listAuthorizedRingoConversations(executor, providerScope, null, 26)
        const messages = await listAuthorizedRingoMessages(executor, { ...providerScope, conversationId }, null, 26)

        expect(conversations.map(({ id }) => id)).toEqual([conversationId])
        expect(messages.map(({ conversationId: id, sequence }) => ({ id, sequence }))).toEqual([{ id: conversationId, sequence: '4' }])
        const [conversationSql, conversationParameters] = query.mock.calls[0] as [string, unknown[]]
        expect(conversationSql).toContain('c.provider_application_id = $1')
        expect(conversationSql).toContain('current_member.user_id = $2')
        expect(conversationSql).toContain('participant.user_id = $2')
        expect(conversationParameters.slice(0, 3)).toEqual([providerApplicationId, actorId, providerWorkspaceId])
        const [messageSql, messageParameters] = query.mock.calls[1] as [string, unknown[]]
        expect(messageSql).toContain('c.provider_application_id = $3')
        expect(messageSql).toContain('current_member.user_id = $1')
        expect(messageSql).toContain('participant.user_id = $1')
        expect(messageParameters.slice(0, 4)).toEqual([actorId, conversationId, providerApplicationId, providerWorkspaceId])
    })

    it('creates the canonical conversation row without binding its ownership to a consumer link', async () => {
        query
            .mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000007', providerWorkspaceId }])
            .mockResolvedValueOnce([
                {
                    id: conversationId,
                    providerApplicationId,
                    providerName: 'Ringo',
                    workspaceId: providerWorkspaceId,
                    workspaceName: null,
                    lastSequence: '0',
                    createdAt: '2026-12-06T10:00:00.000Z'
                }
            ])
            .mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000008' }])

        await createRingoConversation(executor, {
            applicationId: consumerApplicationId,
            providerApplicationId,
            actorId,
            workspaceId,
            locale: 'en'
        })

        const [insertSql, insertParameters] = query.mock.calls[1] as [string, unknown[]]
        expect(insertSql).toContain('INSERT INTO applications.obj_ringo_conversations')
        expect(insertSql).toContain('provider_application_id, workspace_id, created_by')
        expect(insertSql).not.toContain('consumer_application_id')
        expect(insertSql).not.toContain('provider_link_id')
        expect(insertParameters.slice(1, 4)).toEqual([providerApplicationId, providerWorkspaceId, actorId])
        expect(query.mock.calls[2]?.[0]).toContain('INSERT INTO applications.rel_ringo_conversation_participants')
    })

    it('allows first-party provider access using provider membership without a self-link', async () => {
        query
            .mockResolvedValueOnce([{ id: providerApplicationId }])
            .mockResolvedValueOnce([
                {
                    id: conversationId,
                    providerApplicationId,
                    providerName: 'Ringo',
                    workspaceId: null,
                    workspaceName: null,
                    lastSequence: '0',
                    createdAt: '2026-12-06T10:00:00.000Z'
                }
            ])
            .mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000008' }])

        await createRingoConversation(executor, {
            applicationId: providerApplicationId,
            providerApplicationId,
            actorId,
            workspaceId: null,
            locale: 'en'
        })

        const [authorizationSql, authorizationParameters] = query.mock.calls[0] as [string, unknown[]]
        expect(authorizationSql).toContain('provider_member.user_id = $2')
        expect(authorizationSql).not.toContain('rel_ringo_provider_links')
        expect(authorizationParameters).toEqual([providerApplicationId, actorId])
    })

    it('paginates messages only after app, workspace, link, and participant checks without loading author profiles', async () => {
        query.mockResolvedValueOnce([
            {
                id: '019b0000-0000-7000-8000-000000000009',
                conversationId,
                sequence: '4',
                senderId: actorId,
                content: 'hello',
                createdAt: '2026-12-06T10:00:00.000Z',
                requestFingerprint: 'a'.repeat(64)
            }
        ])

        const messages = await listAuthorizedRingoMessages(
            executor,
            { applicationId: secondConsumerApplicationId, actorId, workspaceId, locale: 'ru', conversationId },
            '9',
            21
        )

        expect(messages[0]).toMatchObject({ senderId: actorId, sequence: '4' })
        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).not.toContain('profiles.obj_profiles')
        expect(sql).toContain('participant.user_id = $1')
        expect(sql).toContain('current_member.user_id = $1')
        expect(sql).toContain('l.consumer_application_id = $3')
        expect(sql).toContain('c.workspace_id IS NOT DISTINCT FROM $4::uuid')
        expect(sql).toContain('LIMIT $8')
        expect(sql).not.toContain('c.consumer_application_id')
        expect(sql).not.toContain('c.provider_link_id')
        expect(parameters).toEqual([
            actorId,
            conversationId,
            secondConsumerApplicationId,
            workspaceId,
            '9',
            'messaging.conversations',
            '2',
            21,
            90
        ])
    })

    it('returns authorized participant names in a stable, cursor-paginated page', async () => {
        query.mockResolvedValueOnce([
            {
                userId: actorId,
                displayName: 'Pilot',
                joinedAt: '2026-12-06T10:00:00.000Z'
            }
        ])

        const participants = await listAuthorizedRingoParticipants(
            executor,
            { applicationId: consumerApplicationId, actorId, workspaceId, locale: 'ru', conversationId },
            null,
            21
        )

        expect(participants).toEqual([{ userId: actorId, displayName: 'Pilot', joinedAt: '2026-12-06T10:00:00.000Z' }])
        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('current_participant.revoked_at IS NULL')
        expect(sql).toContain('participant.revoked_at IS NULL')
        expect(sql).toContain('profiles.obj_profiles participant_profile')
        expect(sql).toContain('participant.user_id > $5::uuid')
        expect(sql).toContain('l.contract_version = $9')
        expect(sql).toContain('LIMIT $8')
        expect(parameters).toEqual([
            actorId,
            conversationId,
            consumerApplicationId,
            workspaceId,
            null,
            'messaging.conversations',
            'ru',
            21,
            RINGO_CONTRACT_VERSION
        ])
    })

    it('adds an explicitly selected member of either authorized application idempotently', async () => {
        query.mockResolvedValueOnce([{ userId: secondActorId, displayName: 'Second Pilot', joinedAt: '2026-12-06T10:00:00.000Z' }])

        const participant = await addAuthorizedRingoParticipant(
            executor,
            { applicationId: consumerApplicationId, actorId, workspaceId, locale: 'en', conversationId },
            secondActorId
        )

        expect(participant).toMatchObject({ userId: secondActorId, displayName: 'Second Pilot' })
        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('actor_participant.revoked_at IS NULL')
        expect(sql).toContain('target_current_member AS')
        expect(sql).toContain('target_provider_member AS')
        expect(sql).toContain('target_consumer_member AS')
        expect(sql).toContain('consumer_link.provider_workspace_id IS NOT DISTINCT FROM authorized.workspace_id')
        expect(sql).toContain("consumer_link.access_state = 'active'")
        expect(sql).toContain('EXISTS (SELECT 1 FROM target_current_member)')
        expect(sql).toContain('EXISTS (SELECT 1 FROM target_provider_member)')
        expect(sql).toContain('EXISTS (SELECT 1 FROM target_consumer_member)')
        expect(sql).toContain('ON CONFLICT (conversation_id, user_id) DO UPDATE')
        expect(sql).toContain('authorized.last_sequence')
        expect(sql).toContain('last_read_sequence = CASE')
        expect(sql).toContain('revoked_at = NULL')
        expect(sql).toContain('FOR UPDATE OF membership')
        expect(sql).toContain('consumer_link.contract_version = $9')
        expect(parameters[8]).toBe(RINGO_CONTRACT_VERSION)
        expect(parameters.slice(0, 6)).toEqual([
            conversationId,
            consumerApplicationId,
            actorId,
            secondActorId,
            workspaceId,
            'messaging.conversations'
        ])
    })

    it('revokes participation with a repeatable soft update and creator-or-self authorization', async () => {
        query.mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000010' }])

        await expect(
            revokeAuthorizedRingoParticipant(
                executor,
                { applicationId: consumerApplicationId, actorId, workspaceId, conversationId },
                secondConsumerApplicationId
            )
        ).resolves.toBe(true)

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('SET revoked_at = COALESCE(target.revoked_at, now())')
        expect(sql).toContain('c.created_by = $3')
        expect(sql).toContain('actor_participant.revoked_at IS NULL')
        expect(sql).not.toContain('DELETE FROM applications.rel_ringo_conversation_participants')
        expect(sql).toContain('l.contract_version = $7')
        expect(parameters).toEqual([
            conversationId,
            consumerApplicationId,
            actorId,
            secondConsumerApplicationId,
            workspaceId,
            'messaging.conversations',
            RINGO_CONTRACT_VERSION
        ])
    })

    it('binds the contract version when authorizing a revoked participant self-replay', async () => {
        query.mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000010' }])

        await expect(
            isRevokedRingoParticipantSelfReplay(executor, {
                applicationId: consumerApplicationId,
                actorId,
                workspaceId,
                conversationId
            })
        ).resolves.toBe(true)

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('l.contract_version = $6')
        expect(parameters).toEqual([
            actorId,
            consumerApplicationId,
            conversationId,
            workspaceId,
            'messaging.conversations',
            RINGO_CONTRACT_VERSION
        ])
    })

    it('returns a participant read state only for an exact visible conversation message sequence', async () => {
        query.mockResolvedValueOnce([{ lastReadSequence: '12', unreadCount: 2 }])

        await expect(
            markAuthorizedRingoConversationRead(
                executor,
                { applicationId: consumerApplicationId, actorId, workspaceId, conversationId },
                '12'
            )
        ).resolves.toEqual({ lastReadSequence: '12', unreadCount: 2 })

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('message.sequence = $3::bigint')
        expect(sql).toContain('participant.revoked_at IS NULL')
        expect(sql).toContain('GREATEST(participant.last_read_sequence, visible_target.sequence)')
        expect(sql).toContain('unread_message.sequence > updated.last_read_sequence')
        expect(sql).toContain('unread_message.sender_id IS DISTINCT FROM $2')
        expect(parameters).toEqual([conversationId, actorId, '12', 90])
    })
})
