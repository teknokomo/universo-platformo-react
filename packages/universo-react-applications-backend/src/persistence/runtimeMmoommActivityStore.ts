import { qSchemaTable } from '@universo-react/database'
import { uuidV7Schema } from '@universo-react/types'
import { isValidUuid, type DbExecutor } from '@universo-react/utils'
import {
    activityTimestampMs,
    encodeMmoommActivityCursor,
    mmoommActivityCommandNames,
    type MmoommActivityCursor,
    type MmoommActivityFilter,
    type MmoommActivityCommandName
} from '../services/runtimeMmoommActivity'

const RECEIPT_TABLE = qSchemaTable('applications', 'obj_runtime_command_receipts')
export const MMOOMM_ACTIVITY_PAGE_SIZE = 25

export interface MmoommActivityScope {
    applicationId: string
    actorId: string
    workspaceId: string | null
}

export interface MmoommActivityReceipt {
    commandName: MmoommActivityCommandName
    completedAt: string
    operationId: string
    occurredAtMs: number
}

export interface MmoommActivityPage {
    items: readonly MmoommActivityReceipt[]
    nextCursor: string | null
}

interface ActivityReceiptRow {
    commandName: unknown
    completedAt: unknown
    operationId: unknown
}

const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u

const readTimestamp = (value: unknown): { completedAt: string; occurredAtMs: number } => {
    if (typeof value !== 'string' || !timestampPattern.test(value)) throw new TypeError('Invalid activity timestamp')
    const occurredAtMs = activityTimestampMs(value)
    if (!Number.isFinite(occurredAtMs)) throw new TypeError('Invalid activity timestamp')
    return { completedAt: value, occurredAtMs }
}

const normalizeScope = (scope: MmoommActivityScope): MmoommActivityScope => {
    const normalized = {
        applicationId: uuidV7Schema.parse(scope.applicationId),
        actorId: scope.actorId.toLowerCase(),
        workspaceId: scope.workspaceId === null ? null : uuidV7Schema.parse(scope.workspaceId)
    }
    if (!isValidUuid(normalized.actorId)) throw new TypeError('Expected a valid authenticated user UUID')
    return normalized
}

const readRows = async (
    executor: DbExecutor,
    scope: MmoommActivityScope,
    filter: MmoommActivityFilter,
    cursor: MmoommActivityCursor | null
): Promise<ActivityReceiptRow[]> => {
    const commandNames = [...mmoommActivityCommandNames(filter)]
    if (commandNames.length === 0) return []

    const sharedWhere = `
        application_id = $1::uuid
        AND actor_id = $2::uuid
        AND workspace_id IS NOT DISTINCT FROM $3::uuid
        AND command_name = ANY($4::text[])
        AND status = 'completed'
        AND completed_at IS NOT NULL
        AND _upl_deleted = false
        AND _app_deleted = false
        AND _upl_archived = false
        AND _app_archived = false
    `

    const sql = cursor
        ? `
            SELECT command_name AS "commandName",
                   to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAt",
                   operation_id::text AS "operationId"
            FROM ${RECEIPT_TABLE}
            WHERE ${sharedWhere}
              AND (completed_at, operation_id) < ($5::timestamptz, $6::uuid)
            ORDER BY completed_at DESC, operation_id DESC
            LIMIT $7
        `
        : `
            SELECT command_name AS "commandName",
                   to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAt",
                   operation_id::text AS "operationId"
            FROM ${RECEIPT_TABLE}
            WHERE ${sharedWhere}
            ORDER BY completed_at DESC, operation_id DESC
            LIMIT $5
        `

    const params = cursor
        ? [
              scope.applicationId,
              scope.actorId,
              scope.workspaceId,
              commandNames,
              cursor.completedAt,
              cursor.operationId,
              MMOOMM_ACTIVITY_PAGE_SIZE + 1
          ]
        : [scope.applicationId, scope.actorId, scope.workspaceId, commandNames, MMOOMM_ACTIVITY_PAGE_SIZE + 1]

    try {
        return await executor.query<ActivityReceiptRow>(sql, params)
    } catch {
        throw new Error('MMOOMM_ACTIVITY_STORAGE_FAILURE')
    }
}

export const createRuntimeMmoommActivityStore = (executor: DbExecutor) => ({
    async listPage(input: {
        scope: MmoommActivityScope
        filter: MmoommActivityFilter
        cursor: MmoommActivityCursor | null
    }): Promise<MmoommActivityPage> {
        const scope = normalizeScope(input.scope)
        const rows = await readRows(executor, scope, input.filter, input.cursor)
        if (!Array.isArray(rows) || rows.length > MMOOMM_ACTIVITY_PAGE_SIZE + 1) throw new Error('MMOOMM_ACTIVITY_STORAGE_FAILURE')

        const hasMore = rows.length > MMOOMM_ACTIVITY_PAGE_SIZE
        const pageRows = hasMore ? rows.slice(0, MMOOMM_ACTIVITY_PAGE_SIZE) : rows
        const items = pageRows.map((row) => {
            if (
                typeof row.commandName !== 'string' ||
                !mmoommActivityCommandNames(input.filter).includes(row.commandName as MmoommActivityCommandName)
            ) {
                throw new Error('MMOOMM_ACTIVITY_STORAGE_FAILURE')
            }
            const operationId = uuidV7Schema.parse(row.operationId)
            const { completedAt, occurredAtMs } = readTimestamp(row.completedAt)
            return { commandName: row.commandName as MmoommActivityCommandName, completedAt, operationId, occurredAtMs }
        })

        const last = items[items.length - 1]
        return {
            items,
            nextCursor:
                hasMore && last
                    ? encodeMmoommActivityCursor({
                          version: 1,
                          filter: input.filter,
                          completedAt: last.completedAt,
                          operationId: last.operationId
                      })
                    : null
        }
    }
})
