import { qSchemaTable } from '@universo-react/database'
import { generateUuidV7, type DbExecutor } from '@universo-react/utils'
import { DEFAULT_RINGO_PROVIDER_POLICY } from './ringoPolicyStore'

export const RINGO_CONVERSATION_CAPABILITY = 'messaging.conversations'
export const RINGO_CONTRACT_VERSION = '2'

export interface RingoProviderLinkRecord {
    id: string
    providerApplicationId: string
    capability: string
    contractVersion: string
    workspaceId: string | null
    providerWorkspaceId: string | null
}

export interface RingoProviderListRecord extends RingoProviderLinkRecord {
    providerName: string
}

export interface RingoSystemEventProviderScopeRecord {
    providerApplicationId: string
    providerWorkspaceId: string | null
}

export const RINGO_SYSTEM_EVENT_PROVIDER_SCOPE_LIMIT = 100

export interface RingoProviderCandidateApplicationRecord {
    providerApplicationId: string
    providerNameContent: unknown
    schemaName: string | null
    workspacesEnabled: boolean
}

export interface RingoWorkspaceNameRecord {
    id: string
    name: unknown
}

export async function findActiveRingoWorkspaceName(
    executor: DbExecutor,
    schemaName: string,
    workspaceId: string
): Promise<RingoWorkspaceNameRecord | null> {
    const rows = await executor.query<RingoWorkspaceNameRecord>(
        `
        SELECT id, name
        FROM ${qSchemaTable(schemaName, '_app_workspaces')}
        WHERE id = $1
          AND COALESCE(status, 'active') = 'active'
          AND _upl_deleted = false
          AND _app_deleted = false
        LIMIT 1
        `,
        [workspaceId]
    )
    return rows[0] ?? null
}

export async function listActiveRingoWorkspaceNames(
    executor: DbExecutor,
    schemaName: string,
    workspaceIds: readonly string[],
    limit: number
): Promise<RingoWorkspaceNameRecord[]> {
    if (workspaceIds.length === 0) return []
    const boundedLimit = Math.max(1, Math.min(50, Math.trunc(limit)))
    return executor.query<RingoWorkspaceNameRecord>(
        `
        SELECT id, name
        FROM ${qSchemaTable(schemaName, '_app_workspaces')}
        WHERE id = ANY($1::uuid[])
          AND COALESCE(status, 'active') = 'active'
          AND _upl_deleted = false
          AND _app_deleted = false
        ORDER BY _upl_created_at ASC, id ASC
        LIMIT $2
        `,
        [workspaceIds, boundedLimit]
    )
}

export interface RingoConversationRecord {
    id: string
    providerApplicationId: string
    providerName: string
    workspaceId: string | null
    workspaceName: string | null
    lastSequence: string
    unreadCount: number
    isSystemEventStream: boolean
    createdAt: Date | string
}

export interface RingoConversationReadStateRecord {
    lastReadSequence: string
    unreadCount: number
}

export interface RingoMessageRecord {
    id: string
    conversationId: string
    sequence: string
    senderId: string | null
    content: string
    messageType: 'user' | 'system'
    systemEvent: unknown | null
    createdAt: Date | string
    requestFingerprint: string | null
    retentionRedactedAt?: Date | string | null
    retentionExpired?: boolean
}

export interface RingoParticipantRecord {
    userId: string
    displayName: string
    joinedAt: Date | string
}

export interface RingoScope {
    applicationId: string
    actorId: string
    workspaceId: string | null
    locale?: 'en' | 'ru'
}

export interface RingoConversationScope extends RingoScope {
    conversationId: string
}

const participantDisplayNameSql = (localeParameter: string): string => `
    COALESCE(
        NULLIF(NULLIF(btrim(participant_profile.nickname), ''), participant.user_id::text),
        CASE WHEN ${localeParameter}::text = 'ru' THEN 'Участник' ELSE 'Participant' END
    )
`

const LINK_COLUMNS = `
    id,
    provider_application_id AS "providerApplicationId",
    capability,
    contract_version AS "contractVersion",
    consumer_workspace_id AS "workspaceId",
    provider_workspace_id AS "providerWorkspaceId"
`

const QUALIFIED_LINK_COLUMNS = `
    l.id,
    l.provider_application_id AS "providerApplicationId",
    l.capability,
    l.contract_version AS "contractVersion",
    l.consumer_workspace_id AS "workspaceId",
    l.provider_workspace_id AS "providerWorkspaceId"
`

const QUALIFIED_MESSAGE_COLUMNS = `
    m.id,
    m.conversation_id AS "conversationId",
    m.sequence::text AS sequence,
    m.sender_id AS "senderId",
    m.message_body AS content,
    m.message_type AS "messageType",
    m.system_event AS "systemEvent",
    m.created_at AS "createdAt",
    m.request_fingerprint AS "requestFingerprint",
    m.retention_redacted_at AS "retentionRedactedAt"
`

const providerDisplayNameSql = (localeParameter: string): string => `
    COALESCE(
        NULLIF(NULLIF(btrim(provider.name->'locales'->(${localeParameter}::text)->>'content'), ''), provider.id::text),
        NULLIF(NULLIF(btrim(provider.name->'locales'->(provider.name->>'_primary')->>'content'), ''), provider.id::text),
        NULLIF(NULLIF(btrim(provider.name->'locales'->'en'->>'content'), ''), provider.id::text),
        CASE
            WHEN jsonb_typeof(provider.name) = 'string' THEN NULLIF(NULLIF(btrim(provider.name #>> '{}'), ''), provider.id::text)
            WHEN ${localeParameter}::text = 'ru' THEN 'Приложение'
            ELSE 'Application'
        END
    )
`

const applicationCandidateDisplayNameSql = `
    COALESCE(
        NULLIF(btrim(provider.name->'locales'->($7::text)->>'content'), ''),
        NULLIF(btrim(provider.name->'locales'->(provider.name->>'_primary')->>'content'), ''),
        NULLIF(btrim(provider.name->'locales'->'en'->>'content'), ''),
        CASE
            WHEN jsonb_typeof(provider.name) = 'string' THEN NULLIF(btrim(provider.name #>> '{}'), '')
            WHEN $7::text = 'ru' THEN 'Приложение'
            ELSE 'Application'
        END
    )
`

export async function listRingoProviderCandidateApplications(
    executor: DbExecutor,
    input: {
        applicationId: string
        actorId: string
        workspaceId: string | null
        locale: 'en' | 'ru'
        search: string
        limit: number
        includeAllApplications: boolean
    }
): Promise<RingoProviderCandidateApplicationRecord[]> {
    const limit = Math.min(50, Math.max(1, Math.trunc(input.limit)))
    return executor.query<RingoProviderCandidateApplicationRecord>(
        `
        SELECT
            provider.id AS "providerApplicationId",
            provider.name AS "providerNameContent",
            provider.schema_name AS "schemaName",
            provider.workspaces_enabled AS "workspacesEnabled"
        FROM applications.obj_applications provider
        WHERE provider.id <> $1
          AND provider._upl_deleted = false
          AND provider._app_deleted = false
          AND (
              $3::boolean = true
              OR EXISTS (
                  SELECT 1
                  FROM applications.rel_application_users provider_manager
                  WHERE provider_manager.application_id = provider.id
                    AND provider_manager.user_id = $2
                    AND provider_manager.role IN ('owner', 'admin')
                    AND provider_manager._upl_deleted = false
                    AND provider_manager._app_deleted = false
              )
          )
          AND NOT EXISTS (
              SELECT 1
              FROM applications.rel_ringo_provider_links active_link
              WHERE active_link.consumer_application_id = $1
                AND active_link.provider_application_id = provider.id
                AND active_link.capability = $5
                AND active_link.contract_version = $6
                AND active_link.access_state = 'active'
                AND (
                    active_link.consumer_workspace_id IS NULL
                    OR active_link.consumer_workspace_id IS NOT DISTINCT FROM $4::uuid
                )
          )
          AND (
              $8::text = ''
              OR strpos(lower(${applicationCandidateDisplayNameSql}), lower($8::text)) > 0
          )
        ORDER BY lower(${applicationCandidateDisplayNameSql}), provider.id
        LIMIT $9
        `,
        [
            input.applicationId,
            input.actorId,
            input.includeAllApplications,
            input.workspaceId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            input.locale,
            input.search,
            limit
        ]
    )
}

export async function hasActiveRingoApplicationMembership(executor: DbExecutor, applicationId: string, userId: string): Promise<boolean> {
    const rows = await executor.query<{ id: string }>(
        `
        SELECT 1 AS id
        FROM applications.rel_application_users member
        JOIN applications.obj_applications application
          ON application.id = member.application_id
         AND application._upl_deleted = false
         AND application._app_deleted = false
        WHERE member.application_id = $1
          AND member.user_id = $2
          AND member._upl_deleted = false
          AND member._app_deleted = false
        LIMIT 1
        `,
        [applicationId, userId]
    )
    return rows.length > 0
}

export interface RingoConsumerWorkspaceScopeRecord {
    applicationId: string
    workspaceId: string | null
}

export async function listActiveRingoConsumerWorkspaceScopesForParticipant(
    executor: DbExecutor,
    providerApplicationId: string,
    providerWorkspaceId: string | null,
    participantUserId: string
): Promise<RingoConsumerWorkspaceScopeRecord[]> {
    return executor.query<RingoConsumerWorkspaceScopeRecord>(
        `
        SELECT DISTINCT l.consumer_application_id AS "applicationId",
               l.consumer_workspace_id AS "workspaceId"
        FROM applications.rel_ringo_provider_links l
        JOIN applications.obj_applications provider
          ON provider.id = l.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        JOIN applications.obj_applications consumer
          ON consumer.id = l.consumer_application_id
         AND consumer._upl_deleted = false
         AND consumer._app_deleted = false
        JOIN applications.rel_application_users consumer_member
          ON consumer_member.application_id = consumer.id
         AND consumer_member.user_id = $3
         AND consumer_member._upl_deleted = false
         AND consumer_member._app_deleted = false
        WHERE l.provider_application_id = $1
          AND l.provider_workspace_id IS NOT DISTINCT FROM $2::uuid
          AND l.access_state = 'active'
          AND l.capability = $4
          AND l.contract_version = $5
        ORDER BY l.consumer_application_id, l.consumer_workspace_id NULLS FIRST
        `,
        [providerApplicationId, providerWorkspaceId, participantUserId, RINGO_CONVERSATION_CAPABILITY, RINGO_CONTRACT_VERSION]
    )
}

export async function listAuthorizedRingoProviderLinks(
    executor: DbExecutor,
    scope: RingoScope,
    providerLinkId?: string
): Promise<RingoProviderListRecord[]> {
    return executor.query<RingoProviderListRecord>(
        `
        SELECT DISTINCT ON (l.provider_application_id) ${QUALIFIED_LINK_COLUMNS},
               ${providerDisplayNameSql('$6')} AS "providerName"
        FROM applications.rel_ringo_provider_links l
        JOIN applications.obj_applications consumer
          ON consumer.id = l.consumer_application_id
         AND consumer._upl_deleted = false
         AND consumer._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = l.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        JOIN applications.rel_application_users consumer_member
          ON consumer_member.application_id = consumer.id
         AND consumer_member.user_id = $2
         AND consumer_member._upl_deleted = false
         AND consumer_member._app_deleted = false
        WHERE l.consumer_application_id = $1
          AND l.access_state = 'active'
          AND l.capability = $4
          AND l.contract_version = $5
          AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $3::uuid)
          AND ($7::uuid IS NULL OR l.id = $7::uuid)
        ORDER BY l.provider_application_id ASC, (l.consumer_workspace_id IS NOT NULL) DESC, l.id ASC
        LIMIT 100
        `,
        [
            scope.applicationId,
            scope.actorId,
            scope.workspaceId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            scope.locale ?? 'en',
            providerLinkId ?? null
        ]
    )
}

/** Lists every distinct provider workspace authorized for one participant and consumer scope. */
export async function listAuthorizedRingoSystemEventProviderScopes(
    executor: DbExecutor,
    scope: RingoScope
): Promise<RingoSystemEventProviderScopeRecord[]> {
    return executor.query<RingoSystemEventProviderScopeRecord>(
        `
        SELECT DISTINCT
               l.provider_application_id AS "providerApplicationId",
               l.provider_workspace_id AS "providerWorkspaceId"
        FROM applications.rel_ringo_provider_links l
        JOIN applications.obj_applications consumer
          ON consumer.id = l.consumer_application_id
         AND consumer._upl_deleted = false
         AND consumer._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = l.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        JOIN applications.rel_application_users consumer_member
          ON consumer_member.application_id = consumer.id
         AND consumer_member.user_id = $2
         AND consumer_member._upl_deleted = false
         AND consumer_member._app_deleted = false
        WHERE l.consumer_application_id = $1
          AND l.access_state = 'active'
          AND l.capability = $4
          AND l.contract_version = $5
          AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $3::uuid)
        ORDER BY l.provider_application_id ASC, l.provider_workspace_id ASC NULLS FIRST
        LIMIT $6
        `,
        [
            scope.applicationId,
            scope.actorId,
            scope.workspaceId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            RINGO_SYSTEM_EVENT_PROVIDER_SCOPE_LIMIT + 1
        ]
    )
}

export async function activateRingoProviderLink(
    executor: DbExecutor,
    input: RingoScope & { providerApplicationId: string; providerWorkspaceId: string | null }
): Promise<RingoProviderLinkRecord | null> {
    const id = generateUuidV7()
    const inserted = await executor.query<RingoProviderLinkRecord>(
        `
        INSERT INTO applications.rel_ringo_provider_links (
            id, consumer_application_id, provider_application_id, capability,
            contract_version, consumer_workspace_id, provider_workspace_id, access_state, created_at, created_by,
            updated_at, updated_by
        )
        SELECT $1, consumer.id, provider.id, $4, $5, $6, $7, 'active', now(), $8, now(), $8
        FROM applications.obj_applications consumer
        JOIN applications.obj_applications provider ON provider.id = $3
        WHERE consumer.id = $2
          AND consumer._upl_deleted = false
          AND consumer._app_deleted = false
          AND provider._upl_deleted = false
          AND provider._app_deleted = false
        ON CONFLICT DO NOTHING
        RETURNING ${LINK_COLUMNS}
        `,
        [
            id,
            input.applicationId,
            input.providerApplicationId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            input.workspaceId,
            input.providerWorkspaceId,
            input.actorId
        ]
    )
    if (inserted[0]) return inserted[0]

    const reactivated = await executor.query<RingoProviderLinkRecord>(
        `
        UPDATE applications.rel_ringo_provider_links
        SET provider_workspace_id = $7,
            access_state = 'active',
            updated_at = now(),
            updated_by = $8
        WHERE consumer_application_id = $2
          AND provider_application_id = $3
          AND capability = $4
          AND contract_version = $5
          AND consumer_workspace_id IS NOT DISTINCT FROM $6::uuid
          AND EXISTS (
              SELECT 1 FROM applications.obj_applications consumer
              WHERE consumer.id = $2
                AND consumer._upl_deleted = false
                AND consumer._app_deleted = false
          )
          AND EXISTS (
              SELECT 1 FROM applications.obj_applications provider
              WHERE provider.id = $3
                AND provider._upl_deleted = false
                AND provider._app_deleted = false
          )
        RETURNING ${LINK_COLUMNS}
        `,
        [
            id,
            input.applicationId,
            input.providerApplicationId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            input.workspaceId,
            input.providerWorkspaceId,
            input.actorId
        ]
    )
    return reactivated[0] ?? null
}

export async function revokeRingoProviderLink(
    executor: DbExecutor,
    input: RingoScope & { providerApplicationId: string }
): Promise<string | null> {
    const rows = await executor.query<{ id: string }>(
        `
        UPDATE applications.rel_ringo_provider_links
        SET access_state = 'revoked', updated_at = now(), updated_by = $6
        WHERE consumer_application_id = $1
          AND provider_application_id = $2
          AND capability = $3
          AND contract_version = $4
          AND consumer_workspace_id IS NOT DISTINCT FROM $5::uuid
        RETURNING id
        `,
        [
            input.applicationId,
            input.providerApplicationId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            input.workspaceId,
            input.actorId
        ]
    )
    return rows[0]?.id ?? null
}

async function hasAuthorizedRingoProviderAccess(
    executor: DbExecutor,
    input: RingoScope & { providerApplicationId: string }
): Promise<{ providerWorkspaceId: string | null } | null> {
    if (input.applicationId === input.providerApplicationId) {
        const providerMembers = await executor.query<{ id: string }>(
            `
            SELECT provider.id
            FROM applications.obj_applications provider
            JOIN applications.rel_application_users provider_member
              ON provider_member.application_id = provider.id
             AND provider_member.user_id = $2
             AND provider_member._upl_deleted = false
             AND provider_member._app_deleted = false
            WHERE provider.id = $1
              AND provider._upl_deleted = false
              AND provider._app_deleted = false
            LIMIT 1
            FOR UPDATE OF provider, provider_member
            `,
            [input.providerApplicationId, input.actorId]
        )
        return providerMembers.length > 0 ? { providerWorkspaceId: input.workspaceId } : null
    }

    const rows = await executor.query<{ id: string; providerWorkspaceId: string | null }>(
        `
        SELECT l.id, l.provider_workspace_id AS "providerWorkspaceId"
        FROM applications.rel_ringo_provider_links l
        JOIN applications.obj_applications consumer
          ON consumer.id = l.consumer_application_id
         AND consumer._upl_deleted = false
         AND consumer._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = l.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        JOIN applications.rel_application_users consumer_member
          ON consumer_member.application_id = consumer.id
         AND consumer_member.user_id = $2
         AND consumer_member._upl_deleted = false
         AND consumer_member._app_deleted = false
        WHERE l.consumer_application_id = $1
          AND l.provider_application_id = $3
          AND l.access_state = 'active'
          AND l.capability = $5
          AND l.contract_version = $6
          AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $4::uuid)
        ORDER BY (l.consumer_workspace_id IS NOT NULL) DESC
        LIMIT 1
        FOR UPDATE OF l, consumer_member
        `,
        [
            input.applicationId,
            input.actorId,
            input.providerApplicationId,
            input.workspaceId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION
        ]
    )
    return rows[0] ? { providerWorkspaceId: rows[0].providerWorkspaceId } : null
}

export async function createRingoConversation(
    executor: DbExecutor,
    scope: RingoScope & { providerApplicationId: string }
): Promise<RingoConversationRecord | null> {
    const providerAccess = await hasAuthorizedRingoProviderAccess(executor, scope)
    if (!providerAccess) return null

    const conversationId = generateUuidV7()
    const conversations = await executor.query<RingoConversationRecord>(
        `
        WITH inserted AS (
            INSERT INTO applications.obj_ringo_conversations (
                id, provider_application_id, workspace_id, created_by, last_sequence, created_at
            )
            VALUES ($1, $2, $3, $4, 0, now())
            RETURNING id, provider_application_id, workspace_id, last_sequence, created_at
        )
        SELECT inserted.id,
               inserted.provider_application_id AS "providerApplicationId",
               ${providerDisplayNameSql('$5')} AS "providerName",
               false AS "isSystemEventStream",
               inserted.workspace_id AS "workspaceId",
               NULL::text AS "workspaceName",
               inserted.last_sequence::text AS "lastSequence",
               0::int AS "unreadCount",
               inserted.created_at AS "createdAt"
        FROM inserted
        JOIN applications.obj_applications provider
          ON provider.id = inserted.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        `,
        [conversationId, scope.providerApplicationId, providerAccess.providerWorkspaceId, scope.actorId, scope.locale ?? 'en']
    )
    if (!conversations[0]) throw new Error('Ringo conversation insert returned no row')

    const participants = await executor.query<{ id: string }>(
        `
        INSERT INTO applications.rel_ringo_conversation_participants (
            id, conversation_id, user_id, joined_by, joined_at
        )
        VALUES ($1, $2, $3, $3, now())
        RETURNING id
        `,
        [generateUuidV7(), conversationId, scope.actorId]
    )
    if (!participants[0]) throw new Error('Ringo participant insert returned no row')

    return conversations[0]
}

export interface RingoConversationCursor {
    createdAt: string
    id: string
}

export async function listAuthorizedRingoConversations(
    executor: DbExecutor,
    scope: RingoScope,
    cursor: RingoConversationCursor | null,
    limit: number
): Promise<RingoConversationRecord[]> {
    return executor.query<RingoConversationRecord>(
        `
        SELECT c.id, c.provider_application_id AS "providerApplicationId",
               ${providerDisplayNameSql('$9')} AS "providerName",
               c.workspace_id AS "workspaceId", NULL::text AS "workspaceName",
               c.last_sequence::text AS "lastSequence",
               EXISTS (
                   SELECT 1
                   FROM applications.obj_ringo_system_event_streams system_stream
                   WHERE system_stream.conversation_id = c.id
               ) AS "isSystemEventStream",
               (
                   SELECT count(*)::int
                   FROM applications.obj_ringo_messages unread_message
                   WHERE unread_message.conversation_id = c.id
                     AND unread_message.sender_id IS DISTINCT FROM $2
                     AND unread_message.sequence > participant.last_read_sequence
                     AND unread_message.retention_redacted_at IS NULL
                     AND unread_message.created_at >= now() - make_interval(days => COALESCE((
                         SELECT policy.retention_days
                         FROM applications.obj_ringo_provider_policies policy
                         WHERE policy.provider_application_id = c.provider_application_id
                           AND policy.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
                         LIMIT 1
                     ), $10::int))
               ) AS "unreadCount",
               to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
        FROM applications.obj_ringo_conversations c
        JOIN applications.rel_ringo_conversation_participants participant
          ON participant.conversation_id = c.id
         AND participant.user_id = $2
         AND participant.revoked_at IS NULL
        JOIN applications.obj_applications current_app
          ON current_app.id = $1
         AND current_app._upl_deleted = false
         AND current_app._app_deleted = false
        JOIN applications.rel_application_users current_member
          ON current_member.application_id = current_app.id
         AND current_member.user_id = $2
         AND current_member._upl_deleted = false
         AND current_member._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = c.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        WHERE (
              (c.provider_application_id = $1 AND c.workspace_id IS NOT DISTINCT FROM $3::uuid)
              OR EXISTS (
                  SELECT 1
                  FROM applications.rel_ringo_provider_links l
                  WHERE l.consumer_application_id = $1
                    AND l.provider_application_id = c.provider_application_id
                    AND l.access_state = 'active'
                    AND l.capability = $4
                    AND l.contract_version = $5
                    AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $3::uuid)
                    AND l.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
              )
          )
          AND ($6::timestamptz IS NULL OR (c.created_at, c.id) < ($6::timestamptz, $7::uuid))
        ORDER BY c.created_at DESC, c.id DESC
        LIMIT $8
        `,
        [
            scope.applicationId,
            scope.actorId,
            scope.workspaceId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            cursor?.createdAt ?? null,
            cursor?.id ?? null,
            limit,
            scope.locale ?? 'en',
            DEFAULT_RINGO_PROVIDER_POLICY.retentionDays
        ]
    )
}

export interface AuthorizedRingoConversation extends RingoConversationScope {
    providerApplicationId: string
    isSystemEventStream: boolean
}

export async function lockAuthorizedRingoConversation(
    executor: DbExecutor,
    scope: RingoConversationScope
): Promise<AuthorizedRingoConversation | null> {
    const rows = await executor.query<AuthorizedRingoConversation>(
        `
        SELECT c.id AS "conversationId", c.provider_application_id AS "providerApplicationId",
               EXISTS (
                   SELECT 1
                   FROM applications.obj_ringo_system_event_streams system_stream
                   WHERE system_stream.conversation_id = c.id
               ) AS "isSystemEventStream",
               c.workspace_id AS "workspaceId", $3::uuid AS "applicationId", $1::uuid AS "actorId"
        FROM applications.obj_ringo_conversations c
        JOIN applications.rel_ringo_conversation_participants participant
          ON participant.conversation_id = c.id
         AND participant.user_id = $1
         AND participant.revoked_at IS NULL
        JOIN applications.obj_applications current_app
          ON current_app.id = $3
         AND current_app._upl_deleted = false
         AND current_app._app_deleted = false
        JOIN applications.rel_application_users current_member
          ON current_member.application_id = current_app.id
         AND current_member.user_id = $1
         AND current_member._upl_deleted = false
         AND current_member._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = c.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        WHERE c.id = $2
          AND (
              (c.provider_application_id = $3 AND c.workspace_id IS NOT DISTINCT FROM $4::uuid)
              OR EXISTS (
                  SELECT 1
                  FROM applications.rel_ringo_provider_links l
                  WHERE l.consumer_application_id = $3
                    AND l.provider_application_id = c.provider_application_id
                    AND l.access_state = 'active'
                    AND l.capability = $5
                    AND l.contract_version = $6
                    AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $4::uuid)
                    AND l.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
              )
          )
        FOR UPDATE OF c, participant, current_member
        `,
        [scope.actorId, scope.conversationId, scope.applicationId, scope.workspaceId, RINGO_CONVERSATION_CAPABILITY, RINGO_CONTRACT_VERSION]
    )
    const conversation = rows[0]
    if (!conversation || conversation.providerApplicationId === scope.applicationId) return conversation ?? null

    const activeLinks = await executor.query<{ id: string }>(
        `
        SELECT l.id
        FROM applications.rel_ringo_provider_links l
        JOIN applications.rel_application_users consumer_member
          ON consumer_member.application_id = l.consumer_application_id
         AND consumer_member.user_id = $2
         AND consumer_member._upl_deleted = false
         AND consumer_member._app_deleted = false
        WHERE l.consumer_application_id = $1
          AND l.provider_application_id = $3
          AND l.access_state = 'active'
          AND l.capability = $5
          AND l.contract_version = $6
          AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $4::uuid)
          AND l.provider_workspace_id IS NOT DISTINCT FROM $7::uuid
        LIMIT 1
        FOR UPDATE OF l, consumer_member
        `,
        [
            scope.applicationId,
            scope.actorId,
            conversation.providerApplicationId,
            scope.workspaceId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            conversation.workspaceId
        ]
    )
    return activeLinks.length > 0 ? conversation : null
}

export async function listAuthorizedRingoParticipants(
    executor: DbExecutor,
    scope: RingoConversationScope,
    afterUserId: string | null,
    limit: number
): Promise<RingoParticipantRecord[]> {
    return executor.query<RingoParticipantRecord>(
        `
        SELECT participant.user_id AS "userId",
               ${participantDisplayNameSql('$7')} AS "displayName",
               participant.joined_at AS "joinedAt"
        FROM applications.rel_ringo_conversation_participants participant
        JOIN applications.obj_ringo_conversations c ON c.id = participant.conversation_id
        JOIN applications.rel_ringo_conversation_participants current_participant
          ON current_participant.conversation_id = c.id
         AND current_participant.user_id = $1
         AND current_participant.revoked_at IS NULL
        JOIN applications.obj_applications current_app
          ON current_app.id = $3
         AND current_app._upl_deleted = false
         AND current_app._app_deleted = false
        JOIN applications.rel_application_users current_member
          ON current_member.application_id = current_app.id
         AND current_member.user_id = $1
         AND current_member._upl_deleted = false
         AND current_member._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = c.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        LEFT JOIN profiles.obj_profiles participant_profile
          ON participant_profile.user_id = participant.user_id
         AND participant_profile._upl_deleted = false
         AND participant_profile._app_deleted = false
        WHERE c.id = $2
          AND participant.conversation_id = c.id
          AND participant.revoked_at IS NULL
          AND (
              (c.provider_application_id = $3 AND c.workspace_id IS NOT DISTINCT FROM $4::uuid)
              OR EXISTS (
                  SELECT 1
                  FROM applications.rel_ringo_provider_links l
                  WHERE l.consumer_application_id = $3
                    AND l.provider_application_id = c.provider_application_id
                    AND l.access_state = 'active'
                    AND l.capability = $6
                    AND l.contract_version = $9
                    AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $4::uuid)
                    AND l.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
              )
          )
          AND ($5::uuid IS NULL OR participant.user_id > $5::uuid)
        ORDER BY participant.user_id ASC
        LIMIT $8
        `,
        [
            scope.actorId,
            scope.conversationId,
            scope.applicationId,
            scope.workspaceId,
            afterUserId,
            RINGO_CONVERSATION_CAPABILITY,
            scope.locale ?? 'en',
            limit,
            RINGO_CONTRACT_VERSION
        ]
    )
}

export async function addAuthorizedRingoParticipant(
    executor: DbExecutor,
    scope: RingoConversationScope,
    participantUserId: string
): Promise<RingoParticipantRecord | null> {
    const rows = await executor.query<RingoParticipantRecord>(
        `
        WITH authorized AS (
            SELECT c.id, c.provider_application_id, c.workspace_id, c.last_sequence
            FROM applications.obj_ringo_conversations c
            JOIN applications.rel_ringo_conversation_participants actor_participant
              ON actor_participant.conversation_id = c.id
             AND actor_participant.user_id = $3
             AND actor_participant.revoked_at IS NULL
            JOIN applications.obj_applications current_app
              ON current_app.id = $2
             AND current_app._upl_deleted = false
             AND current_app._app_deleted = false
            JOIN applications.rel_application_users actor_current_member
              ON actor_current_member.application_id = current_app.id
             AND actor_current_member.user_id = $3
             AND actor_current_member._upl_deleted = false
             AND actor_current_member._app_deleted = false
            JOIN applications.obj_applications provider
              ON provider.id = c.provider_application_id
             AND provider._upl_deleted = false
             AND provider._app_deleted = false
            WHERE c.id = $1
              AND NOT EXISTS (
                  SELECT 1
                  FROM applications.obj_ringo_system_event_streams system_stream
                  WHERE system_stream.conversation_id = c.id
              )
              AND (
                  (c.provider_application_id = $2 AND c.workspace_id IS NOT DISTINCT FROM $5::uuid)
                  OR EXISTS (
                      SELECT 1
                      FROM applications.rel_ringo_provider_links l
                      WHERE l.consumer_application_id = $2
                        AND l.provider_application_id = c.provider_application_id
                        AND l.access_state = 'active'
                        AND l.capability = $6
                        AND l.contract_version = $9
                        AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $5::uuid)
                        AND l.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
                  )
              )
            FOR UPDATE OF c, actor_participant, actor_current_member
        ), target_current_member AS (
            SELECT membership.user_id
            FROM applications.rel_application_users membership
            WHERE membership.application_id = $2
              AND membership.user_id = $4
              AND membership._upl_deleted = false
              AND membership._app_deleted = false
            FOR UPDATE
        ), target_provider_member AS (
            SELECT membership.user_id
            FROM applications.rel_application_users membership
            JOIN authorized ON authorized.provider_application_id = membership.application_id
            WHERE membership.user_id = $4
              AND membership._upl_deleted = false
              AND membership._app_deleted = false
            FOR UPDATE OF membership
        ), target_consumer_member AS (
            SELECT membership.user_id
            FROM applications.rel_application_users membership
            JOIN applications.rel_ringo_provider_links consumer_link
              ON consumer_link.consumer_application_id = membership.application_id
            JOIN applications.obj_applications consumer_application
              ON consumer_application.id = consumer_link.consumer_application_id
             AND consumer_application._upl_deleted = false
             AND consumer_application._app_deleted = false
            JOIN authorized
              ON authorized.provider_application_id = consumer_link.provider_application_id
             AND consumer_link.provider_workspace_id IS NOT DISTINCT FROM authorized.workspace_id
            WHERE membership.user_id = $4
              AND membership._upl_deleted = false
              AND membership._app_deleted = false
              AND consumer_link.access_state = 'active'
              AND consumer_link.capability = $6
              AND consumer_link.contract_version = $9
            FOR UPDATE OF membership, consumer_link
        ), eligible_target AS (
            SELECT authorized.id AS conversation_id, $4::uuid AS user_id, authorized.last_sequence
            FROM authorized
            WHERE EXISTS (SELECT 1 FROM target_current_member)
               OR EXISTS (SELECT 1 FROM target_provider_member)
               OR EXISTS (SELECT 1 FROM target_consumer_member)
        ), upserted AS (
            INSERT INTO applications.rel_ringo_conversation_participants (
                id, conversation_id, user_id, joined_by, joined_at, last_read_sequence
            )
            SELECT $7, eligible_target.conversation_id, eligible_target.user_id, $3, now(), eligible_target.last_sequence
            FROM eligible_target
            ON CONFLICT (conversation_id, user_id) DO UPDATE
            SET joined_by = CASE
                    WHEN applications.rel_ringo_conversation_participants.revoked_at IS NULL
                    THEN applications.rel_ringo_conversation_participants.joined_by
                    ELSE EXCLUDED.joined_by
                END,
                joined_at = CASE
                    WHEN applications.rel_ringo_conversation_participants.revoked_at IS NULL
                    THEN applications.rel_ringo_conversation_participants.joined_at
                    ELSE now()
                END,
                last_read_sequence = CASE
                    WHEN applications.rel_ringo_conversation_participants.revoked_at IS NULL
                    THEN applications.rel_ringo_conversation_participants.last_read_sequence
                    ELSE GREATEST(
                        applications.rel_ringo_conversation_participants.last_read_sequence,
                        EXCLUDED.last_read_sequence
                    )
                END,
                revoked_by = NULL,
                revoked_at = NULL
            RETURNING user_id, joined_at
        )
        SELECT upserted.user_id AS "userId",
               ${participantDisplayNameSql('$8')} AS "displayName",
               upserted.joined_at AS "joinedAt"
        FROM upserted
        LEFT JOIN profiles.obj_profiles participant_profile
          ON participant_profile.user_id = upserted.user_id
         AND participant_profile._upl_deleted = false
         AND participant_profile._app_deleted = false
        `,
        [
            scope.conversationId,
            scope.applicationId,
            scope.actorId,
            participantUserId,
            scope.workspaceId,
            RINGO_CONVERSATION_CAPABILITY,
            generateUuidV7(),
            scope.locale ?? 'en',
            RINGO_CONTRACT_VERSION
        ]
    )
    return rows[0] ?? null
}

export async function revokeAuthorizedRingoParticipant(
    executor: DbExecutor,
    scope: RingoConversationScope,
    participantUserId: string
): Promise<boolean> {
    const rows = await executor.query<{ id: string }>(
        `
        UPDATE applications.rel_ringo_conversation_participants target
        SET revoked_at = COALESCE(target.revoked_at, now()),
            revoked_by = COALESCE(target.revoked_by, $3)
        FROM applications.obj_ringo_conversations c
        JOIN applications.obj_applications current_app
          ON current_app.id = $2
         AND current_app._upl_deleted = false
         AND current_app._app_deleted = false
        JOIN applications.rel_application_users current_member
          ON current_member.application_id = current_app.id
         AND current_member.user_id = $3
         AND current_member._upl_deleted = false
         AND current_member._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = c.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        WHERE target.conversation_id = c.id
          AND target.conversation_id = $1
          AND target.user_id = $4
          AND NOT EXISTS (
              SELECT 1
              FROM applications.obj_ringo_system_event_streams system_stream
              WHERE system_stream.conversation_id = c.id
          )
          AND (
              (c.provider_application_id = $2 AND c.workspace_id IS NOT DISTINCT FROM $5::uuid)
              OR EXISTS (
                  SELECT 1
                  FROM applications.rel_ringo_provider_links l
                  WHERE l.consumer_application_id = $2
                    AND l.provider_application_id = c.provider_application_id
                    AND l.access_state = 'active'
                    AND l.capability = $6
                    AND l.contract_version = $7
                    AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $5::uuid)
                    AND l.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
              )
          )
          AND (
              $4 = $3
              OR c.created_by = $3
          )
          AND EXISTS (
              SELECT 1
              FROM applications.rel_ringo_conversation_participants actor_participant
              WHERE actor_participant.conversation_id = c.id
                AND actor_participant.user_id = $3
                AND actor_participant.revoked_at IS NULL
          )
        RETURNING target.id
        `,
        [
            scope.conversationId,
            scope.applicationId,
            scope.actorId,
            participantUserId,
            scope.workspaceId,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION
        ]
    )
    return rows.length > 0
}

export async function isRevokedRingoParticipantSelfReplay(executor: DbExecutor, scope: RingoConversationScope): Promise<boolean> {
    const rows = await executor.query<{ id: string }>(
        `
        SELECT participant.id
        FROM applications.rel_ringo_conversation_participants participant
        JOIN applications.obj_ringo_conversations c ON c.id = participant.conversation_id
        JOIN applications.obj_applications current_app
          ON current_app.id = $2
         AND current_app._upl_deleted = false
         AND current_app._app_deleted = false
        JOIN applications.rel_application_users current_member
          ON current_member.application_id = current_app.id
         AND current_member.user_id = $1
         AND current_member._upl_deleted = false
         AND current_member._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = c.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        WHERE participant.conversation_id = $3
          AND participant.user_id = $1
          AND participant.revoked_at IS NOT NULL
          AND (
              (c.provider_application_id = $2 AND c.workspace_id IS NOT DISTINCT FROM $4::uuid)
              OR EXISTS (
                  SELECT 1
                  FROM applications.rel_ringo_provider_links l
                  WHERE l.consumer_application_id = $2
                    AND l.provider_application_id = c.provider_application_id
                    AND l.access_state = 'active'
                    AND l.capability = $5
                    AND l.contract_version = $6
                    AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $4::uuid)
                    AND l.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
              )
          )
        LIMIT 1
        `,
        [scope.actorId, scope.applicationId, scope.conversationId, scope.workspaceId, RINGO_CONVERSATION_CAPABILITY, RINGO_CONTRACT_VERSION]
    )
    return rows.length > 0
}

export async function listAuthorizedRingoMessages(
    executor: DbExecutor,
    scope: RingoConversationScope,
    beforeSequence: string | null,
    limit: number
): Promise<RingoMessageRecord[]> {
    return executor.query<RingoMessageRecord>(
        `
        SELECT ${QUALIFIED_MESSAGE_COLUMNS}
        FROM applications.obj_ringo_messages m
        JOIN applications.obj_ringo_conversations c ON c.id = m.conversation_id
        JOIN applications.rel_ringo_conversation_participants participant
          ON participant.conversation_id = c.id
         AND participant.user_id = $1
         AND participant.revoked_at IS NULL
        JOIN applications.obj_applications current_app
          ON current_app.id = $3
         AND current_app._upl_deleted = false
         AND current_app._app_deleted = false
        JOIN applications.rel_application_users current_member
          ON current_member.application_id = current_app.id
         AND current_member.user_id = $1
         AND current_member._upl_deleted = false
         AND current_member._app_deleted = false
        JOIN applications.obj_applications provider
          ON provider.id = c.provider_application_id
         AND provider._upl_deleted = false
         AND provider._app_deleted = false
        WHERE c.id = $2
          AND ($5::bigint IS NULL OR m.sequence < $5::bigint)
          AND m.retention_redacted_at IS NULL
          AND m.created_at >= now() - make_interval(days => COALESCE((
              SELECT policy.retention_days
              FROM applications.obj_ringo_provider_policies policy
              WHERE policy.provider_application_id = c.provider_application_id
                AND policy.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
              LIMIT 1
          ), $9::int))
          AND (
              (c.provider_application_id = $3 AND c.workspace_id IS NOT DISTINCT FROM $4::uuid)
              OR EXISTS (
                  SELECT 1
                  FROM applications.rel_ringo_provider_links l
                  WHERE l.consumer_application_id = $3
                    AND l.provider_application_id = c.provider_application_id
                    AND l.access_state = 'active'
                    AND l.capability = $6
                    AND l.contract_version = $7
                    AND (l.consumer_workspace_id IS NULL OR l.consumer_workspace_id = $4::uuid)
                    AND l.provider_workspace_id IS NOT DISTINCT FROM c.workspace_id
              )
          )
        ORDER BY m.sequence DESC
        LIMIT $8
        `,
        [
            scope.actorId,
            scope.conversationId,
            scope.applicationId,
            scope.workspaceId,
            beforeSequence,
            RINGO_CONVERSATION_CAPABILITY,
            RINGO_CONTRACT_VERSION,
            limit,
            DEFAULT_RINGO_PROVIDER_POLICY.retentionDays
        ]
    )
}

export async function markAuthorizedRingoConversationRead(
    executor: DbExecutor,
    scope: RingoConversationScope,
    sequence: string
): Promise<RingoConversationReadStateRecord | null> {
    const rows = await executor.query<RingoConversationReadStateRecord>(
        `
        WITH visible_target AS (
            SELECT participant.conversation_id, message.sequence
            FROM applications.rel_ringo_conversation_participants participant
            JOIN applications.obj_ringo_messages message
              ON message.conversation_id = participant.conversation_id
             AND message.sequence = $3::bigint
            JOIN applications.obj_ringo_conversations conversation
              ON conversation.id = message.conversation_id
            LEFT JOIN applications.obj_ringo_provider_policies policy
              ON policy.provider_application_id = conversation.provider_application_id
             AND policy.provider_workspace_id IS NOT DISTINCT FROM conversation.workspace_id
            WHERE participant.conversation_id = $1
              AND participant.user_id = $2
              AND participant.revoked_at IS NULL
              AND message.retention_redacted_at IS NULL
              AND message.created_at >= now() - make_interval(days => COALESCE(policy.retention_days, $4::int))
            FOR UPDATE OF participant
        ), updated AS (
            UPDATE applications.rel_ringo_conversation_participants participant
            SET last_read_sequence = GREATEST(participant.last_read_sequence, visible_target.sequence)
            FROM visible_target
            WHERE participant.conversation_id = visible_target.conversation_id
              AND participant.user_id = $2
              AND participant.revoked_at IS NULL
            RETURNING participant.conversation_id, participant.last_read_sequence
        )
        SELECT updated.last_read_sequence::text AS "lastReadSequence",
               (
                   SELECT count(*)::int
                   FROM applications.obj_ringo_messages unread_message
                   JOIN applications.obj_ringo_conversations unread_conversation
                     ON unread_conversation.id = unread_message.conversation_id
                   LEFT JOIN applications.obj_ringo_provider_policies unread_policy
                     ON unread_policy.provider_application_id = unread_conversation.provider_application_id
                    AND unread_policy.provider_workspace_id IS NOT DISTINCT FROM unread_conversation.workspace_id
                   WHERE unread_message.conversation_id = updated.conversation_id
                     AND unread_message.sender_id IS DISTINCT FROM $2
                     AND unread_message.sequence > updated.last_read_sequence
                     AND unread_message.retention_redacted_at IS NULL
                     AND unread_message.created_at >= now() - make_interval(days => COALESCE(unread_policy.retention_days, $4::int))
               ) AS "unreadCount"
        FROM updated
        `,
        [scope.conversationId, scope.actorId, sequence, DEFAULT_RINGO_PROVIDER_POLICY.retentionDays]
    )
    return rows[0] ?? null
}

export async function findRingoMessageByIdempotency(
    executor: DbExecutor,
    conversationId: string,
    actorId: string,
    idempotencyKeyHash: string
): Promise<RingoMessageRecord | null> {
    const rows = await executor.query<RingoMessageRecord>(
        `
        SELECT ${QUALIFIED_MESSAGE_COLUMNS},
               (
                   m.retention_redacted_at IS NOT NULL
                   OR m.created_at < now() - make_interval(days => COALESCE(policy.retention_days, $4::int))
               ) AS "retentionExpired"
        FROM applications.obj_ringo_messages m
        JOIN applications.obj_ringo_conversations conversation ON conversation.id = m.conversation_id
        LEFT JOIN applications.obj_ringo_provider_policies policy
          ON policy.provider_application_id = conversation.provider_application_id
         AND policy.provider_workspace_id IS NOT DISTINCT FROM conversation.workspace_id
        WHERE m.conversation_id = $1
          AND m.sender_id = $2
          AND m.idempotency_key_hash = $3
        LIMIT 1
        `,
        [conversationId, actorId, idempotencyKeyHash, DEFAULT_RINGO_PROVIDER_POLICY.retentionDays]
    )
    return rows[0] ?? null
}

export async function advanceRingoConversationSequence(executor: DbExecutor, conversationId: string): Promise<string | null> {
    const rows = await executor.query<{ sequence: string }>(
        `
        UPDATE applications.obj_ringo_conversations
        SET last_sequence = last_sequence + 1
        WHERE id = $1
        RETURNING last_sequence::text AS sequence
        `,
        [conversationId]
    )
    return rows[0]?.sequence ?? null
}

export async function insertRingoMessage(
    executor: DbExecutor,
    input: {
        id: string
        conversationId: string
        sequence: string
        actorId: string
        content: string
        idempotencyKeyHash: string
        requestFingerprint: string
    }
): Promise<RingoMessageRecord | null> {
    const rows = await executor.query<RingoMessageRecord>(
        `
        WITH inserted AS (
            INSERT INTO applications.obj_ringo_messages (
                id, conversation_id, sequence, sender_id, message_body,
                message_type, system_event, system_event_key_hash,
                idempotency_key_hash, request_fingerprint, created_at
            )
            VALUES ($1, $2, $3::bigint, $4, $5, 'user', NULL, NULL, $6, $7, now())
            RETURNING id, conversation_id, sequence, sender_id, message_body, message_type, system_event,
                      created_at, request_fingerprint, retention_redacted_at
        )
        SELECT ${QUALIFIED_MESSAGE_COLUMNS}
        FROM inserted m
        `,
        [input.id, input.conversationId, input.sequence, input.actorId, input.content, input.idempotencyKeyHash, input.requestFingerprint]
    )
    return rows[0] ?? null
}
