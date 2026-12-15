import { generateUuidV7, type DbExecutor } from '@universo-react/utils'

export interface RingoProviderPolicy {
    retentionDays: number
    maxMessagesPerMinute: number
    maxMessagesPerDay: number
    maxMessagesPerConversation: number
    maxMessageCharacters: number
    maxReadsPerMinute: number
}

export interface RingoProviderPolicyScope {
    providerApplicationId: string
    providerWorkspaceId: string | null
    actorId: string
}

export interface RingoMessageUsage {
    messagesLastMinute: string
    messagesToday: string
    messagesInConversation: string
}

export const DEFAULT_RINGO_PROVIDER_POLICY: Readonly<RingoProviderPolicy> = Object.freeze({
    retentionDays: 90,
    maxMessagesPerMinute: 20,
    maxMessagesPerDay: 1000,
    maxMessagesPerConversation: 5000,
    maxMessageCharacters: 20000,
    maxReadsPerMinute: 60
})

export const RINGO_PROVIDER_POLICY_BOUNDS = Object.freeze({
    retentionDays: { min: 1, max: 3650 },
    maxMessagesPerMinute: { min: 1, max: 600 },
    maxMessagesPerDay: { min: 1, max: 100000 },
    maxMessagesPerConversation: { min: 1, max: 100000 },
    maxMessageCharacters: { min: 1, max: 20000 },
    maxReadsPerMinute: { min: 1, max: 1200 }
})

const POLICY_COLUMNS = `
    retention_days AS "retentionDays",
    max_messages_per_minute AS "maxMessagesPerMinute",
    max_messages_per_day AS "maxMessagesPerDay",
    max_messages_per_conversation AS "maxMessagesPerConversation",
    max_message_characters AS "maxMessageCharacters",
    max_reads_per_minute AS "maxReadsPerMinute"
`

export async function getRingoProviderPolicy(
    executor: DbExecutor,
    providerApplicationId: string,
    providerWorkspaceId: string | null
): Promise<RingoProviderPolicy | null> {
    const rows = await executor.query<RingoProviderPolicy>(
        `
        SELECT ${POLICY_COLUMNS}
        FROM applications.obj_ringo_provider_policies
        WHERE provider_application_id = $1
          AND provider_workspace_id IS NOT DISTINCT FROM $2::uuid
        LIMIT 1
        `,
        [providerApplicationId, providerWorkspaceId]
    )
    return rows[0] ?? null
}

export async function lockRingoProviderPolicy(executor: DbExecutor, scope: RingoProviderPolicyScope): Promise<RingoProviderPolicy> {
    await executor.query(
        `
        INSERT INTO applications.obj_ringo_provider_policies (
            id, provider_application_id, provider_workspace_id,
            retention_days, max_messages_per_minute, max_messages_per_day,
            max_messages_per_conversation, max_message_characters, max_reads_per_minute,
            created_by, updated_by, created_at, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, now(), now())
        ON CONFLICT DO NOTHING
        `,
        [
            generateUuidV7(),
            scope.providerApplicationId,
            scope.providerWorkspaceId,
            DEFAULT_RINGO_PROVIDER_POLICY.retentionDays,
            DEFAULT_RINGO_PROVIDER_POLICY.maxMessagesPerMinute,
            DEFAULT_RINGO_PROVIDER_POLICY.maxMessagesPerDay,
            DEFAULT_RINGO_PROVIDER_POLICY.maxMessagesPerConversation,
            DEFAULT_RINGO_PROVIDER_POLICY.maxMessageCharacters,
            DEFAULT_RINGO_PROVIDER_POLICY.maxReadsPerMinute,
            scope.actorId
        ]
    )

    const rows = await executor.query<RingoProviderPolicy>(
        `
        SELECT ${POLICY_COLUMNS}
        FROM applications.obj_ringo_provider_policies
        WHERE provider_application_id = $1
          AND provider_workspace_id IS NOT DISTINCT FROM $2::uuid
        LIMIT 1
        FOR UPDATE
        `,
        [scope.providerApplicationId, scope.providerWorkspaceId]
    )
    if (!rows[0]) throw new Error('Ringo provider policy lock returned no row')
    return rows[0]
}

export async function updateRingoProviderPolicy(
    executor: DbExecutor,
    scope: RingoProviderPolicyScope & RingoProviderPolicy
): Promise<RingoProviderPolicy> {
    await lockRingoProviderPolicy(executor, scope)
    const rows = await executor.query<RingoProviderPolicy>(
        `
        UPDATE applications.obj_ringo_provider_policies
        SET retention_days = $3,
            max_messages_per_minute = $4,
            max_messages_per_day = $5,
            max_messages_per_conversation = $6,
            max_message_characters = $7,
            max_reads_per_minute = $8,
            updated_by = $9,
            updated_at = now()
        WHERE provider_application_id = $1
          AND provider_workspace_id IS NOT DISTINCT FROM $2::uuid
        RETURNING ${POLICY_COLUMNS}
        `,
        [
            scope.providerApplicationId,
            scope.providerWorkspaceId,
            scope.retentionDays,
            scope.maxMessagesPerMinute,
            scope.maxMessagesPerDay,
            scope.maxMessagesPerConversation,
            scope.maxMessageCharacters,
            scope.maxReadsPerMinute,
            scope.actorId
        ]
    )
    if (!rows[0]) throw new Error('Ringo provider policy update returned no row')
    return rows[0]
}

export async function consumeRingoReadRequest(
    executor: DbExecutor,
    input: {
        providerApplicationId: string
        providerWorkspaceId: string | null
        actorId: string
        maxReadsPerMinute: number
    }
): Promise<boolean> {
    const id = generateUuidV7()
    const rows =
        input.providerWorkspaceId === null
            ? await executor.query<{ requestCount: number }>(
                  `
              INSERT INTO applications.obj_ringo_read_buckets AS ringo_bucket (
                  id, provider_application_id, provider_workspace_id, actor_id,
                  window_started_at, request_count, created_at, updated_at
              )
              VALUES ($1, $2, NULL, $3, date_trunc('minute', now()), 1, now(), now())
              ON CONFLICT (provider_application_id, actor_id, window_started_at)
                  WHERE provider_workspace_id IS NULL
              DO UPDATE SET request_count = ringo_bucket.request_count + 1, updated_at = now()
              WHERE ringo_bucket.request_count < $4
              RETURNING request_count AS "requestCount"
              `,
                  [id, input.providerApplicationId, input.actorId, input.maxReadsPerMinute]
              )
            : await executor.query<{ requestCount: number }>(
                  `
              INSERT INTO applications.obj_ringo_read_buckets AS ringo_bucket (
                  id, provider_application_id, provider_workspace_id, actor_id,
                  window_started_at, request_count, created_at, updated_at
              )
              VALUES ($1, $2, $3, $4, date_trunc('minute', now()), 1, now(), now())
              ON CONFLICT (provider_application_id, provider_workspace_id, actor_id, window_started_at)
                  WHERE provider_workspace_id IS NOT NULL
              DO UPDATE SET request_count = ringo_bucket.request_count + 1, updated_at = now()
              WHERE ringo_bucket.request_count < $5
              RETURNING request_count AS "requestCount"
              `,
                  [id, input.providerApplicationId, input.providerWorkspaceId, input.actorId, input.maxReadsPerMinute]
              )
    return rows.length > 0
}

export async function deleteExpiredRingoReadBuckets(executor: DbExecutor, batchSize: number): Promise<number> {
    const rows = await executor.query<{ deletedCount: number }>(
        `
        WITH expired AS (
            SELECT id
            FROM applications.obj_ringo_read_buckets
            WHERE window_started_at < date_trunc('minute', now()) - interval '2 days'
            ORDER BY window_started_at ASC, id ASC
            LIMIT $1
            FOR UPDATE SKIP LOCKED
        ), deleted AS (
            DELETE FROM applications.obj_ringo_read_buckets bucket
            USING expired
            WHERE bucket.id = expired.id
            RETURNING bucket.id
        )
        SELECT count(*)::int AS "deletedCount"
        FROM deleted
        `,
        [batchSize]
    )
    return rows[0]?.deletedCount ?? 0
}

export async function countRingoMessageUsage(
    executor: DbExecutor,
    input: {
        providerApplicationId: string
        providerWorkspaceId: string | null
        actorId: string
        conversationId: string
        retentionDays: number
    }
): Promise<RingoMessageUsage> {
    const rows = await executor.query<RingoMessageUsage>(
        `
        SELECT
            COUNT(*) FILTER (WHERE message.created_at >= now() - interval '1 minute')::text AS "messagesLastMinute",
            COUNT(*) FILTER (WHERE message.created_at >= now() - interval '1 day')::text AS "messagesToday",
            (
                SELECT COUNT(*)::text
                FROM applications.obj_ringo_messages conversation_message
                WHERE conversation_message.conversation_id = $4
                  AND conversation_message.retention_redacted_at IS NULL
                  AND conversation_message.created_at >= now() - make_interval(days => $5::int)
            ) AS "messagesInConversation"
        FROM applications.obj_ringo_messages message
        JOIN applications.obj_ringo_conversations conversation
          ON conversation.id = message.conversation_id
        WHERE conversation.provider_application_id = $1
          AND conversation.workspace_id IS NOT DISTINCT FROM $2::uuid
          AND message.sender_id = $3
          AND message.retention_redacted_at IS NULL
          AND message.created_at >= now() - make_interval(days => $5::int)
        `,
        [input.providerApplicationId, input.providerWorkspaceId, input.actorId, input.conversationId, input.retentionDays]
    )
    return rows[0] ?? { messagesLastMinute: '0', messagesToday: '0', messagesInConversation: '0' }
}

export async function redactExpiredRingoMessages(executor: DbExecutor, batchSize: number): Promise<number> {
    const rows = await executor.query<{ redactedCount: number }>(
        `
        WITH expired AS (
            SELECT message.id
            FROM applications.obj_ringo_messages message
            JOIN applications.obj_ringo_conversations conversation
              ON conversation.id = message.conversation_id
            LEFT JOIN applications.obj_ringo_provider_policies policy
              ON policy.provider_application_id = conversation.provider_application_id
             AND policy.provider_workspace_id IS NOT DISTINCT FROM conversation.workspace_id
            WHERE message.retention_redacted_at IS NULL
              AND message.created_at < now() - make_interval(days => COALESCE(policy.retention_days, $2::int))
            ORDER BY message.created_at ASC, message.id ASC
            LIMIT $1
            FOR UPDATE OF message SKIP LOCKED
        ), redacted AS (
            UPDATE applications.obj_ringo_messages message
            SET message_body = '[expired]',
                system_event = NULL,
                request_fingerprint = NULL,
                retention_redacted_at = now()
            FROM expired
            WHERE message.id = expired.id
            RETURNING message.id
        ), deleted_attachments AS (
            DELETE FROM applications.obj_ringo_attachments attachment
            USING expired
            WHERE attachment.message_id = expired.id
            RETURNING attachment.id
        )
        SELECT count(*)::int AS "redactedCount"
        FROM redacted
        `,
        [batchSize, DEFAULT_RINGO_PROVIDER_POLICY.retentionDays]
    )
    return rows[0]?.redactedCount ?? 0
}
