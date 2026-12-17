import type { DbExecutor } from '@universo-react/utils'
import type { SqlQueryable } from './types'

export type MetahubSourceUpdatePolicy = 'pinned' | 'track'

export interface MetahubSourceDependencyRow {
    id: string
    parentMetahubId: string
    namespace: string
    sourceMetahubId: string
    publicationId: string
    publicationVersionId: string
    snapshotHash: string
    updatePolicy: MetahubSourceUpdatePolicy
    isRequired: boolean
    sortOrder: number
    version: number
    createdAt: Date
    createdBy: string | null
    updatedAt: Date
    updatedBy: string | null
}

export interface MetahubSourceDependencyInput {
    parentMetahubId: string
    namespace: string
    sourceMetahubId: string
    publicationId: string
    publicationVersionId: string
    snapshotHash: string
    updatePolicy: MetahubSourceUpdatePolicy
    isRequired: boolean
    sortOrder: number
    userId: string
}

export interface MetahubSourceDependencyAuditInput {
    parentMetahubId: string
    dependencyId: string | null
    eventType: 'linked' | 'updated' | 'unlinked'
    previousLock: Record<string, unknown> | null
    nextLock: Record<string, unknown> | null
    actor: string
}

const dependencySelect = `
    d.id,
    d.parent_metahub_id AS "parentMetahubId",
    d.namespace,
    d.source_metahub_id AS "sourceMetahubId",
    d.publication_id AS "publicationId",
    d.publication_version_id AS "publicationVersionId",
    d.snapshot_hash AS "snapshotHash",
    d.update_policy AS "updatePolicy",
    d.is_required AS "isRequired",
    d.sort_order AS "sortOrder",
    d._upl_version AS version,
    d._upl_created_at AS "createdAt",
    d._upl_created_by AS "createdBy",
    d._upl_updated_at AS "updatedAt",
    d._upl_updated_by AS "updatedBy"
`.trim()

const dependencyReturning = `
    id,
    parent_metahub_id AS "parentMetahubId",
    namespace,
    source_metahub_id AS "sourceMetahubId",
    publication_id AS "publicationId",
    publication_version_id AS "publicationVersionId",
    snapshot_hash AS "snapshotHash",
    update_policy AS "updatePolicy",
    is_required AS "isRequired",
    sort_order AS "sortOrder",
    _upl_version AS version,
    _upl_created_at AS "createdAt",
    _upl_created_by AS "createdBy",
    _upl_updated_at AS "updatedAt",
    _upl_updated_by AS "updatedBy"
`.trim()

export async function listMetahubSourceDependencies(
    executor: SqlQueryable,
    parentMetahubId: string
): Promise<MetahubSourceDependencyRow[]> {
    return executor.query<MetahubSourceDependencyRow>(
        `SELECT ${dependencySelect}
         FROM metahubs.rel_metahub_source_dependencies d
         WHERE d.parent_metahub_id = $1
           AND d._upl_deleted = false
           AND d._upl_archived = false
         ORDER BY d.sort_order ASC, d.namespace ASC, d.id ASC`,
        [parentMetahubId]
    )
}

export async function findMetahubSourceDependency(
    executor: SqlQueryable,
    parentMetahubId: string,
    dependencyId: string
): Promise<MetahubSourceDependencyRow | null> {
    const rows = await executor.query<MetahubSourceDependencyRow>(
        `SELECT ${dependencySelect}
         FROM metahubs.rel_metahub_source_dependencies d
         WHERE d.parent_metahub_id = $1
           AND d.id = $2
           AND d._upl_deleted = false
           AND d._upl_archived = false
         LIMIT 1`,
        [parentMetahubId, dependencyId]
    )
    return rows[0] ?? null
}

export async function hasMetahubSourceDependents(
    executor: SqlQueryable,
    sourceMetahubId: string,
    excludeDependencyId: string
): Promise<boolean> {
    const rows = await executor.query<{ id: string }>(
        `SELECT id
         FROM metahubs.rel_metahub_source_dependencies
         WHERE source_metahub_id = $1
           AND id <> $2
           AND _upl_deleted = false
           AND _upl_archived = false
         LIMIT 1`,
        [sourceMetahubId, excludeDependencyId]
    )
    return rows.length > 0
}

export async function createMetahubSourceDependency(
    executor: SqlQueryable,
    input: MetahubSourceDependencyInput
): Promise<MetahubSourceDependencyRow> {
    const rows = await executor.query<MetahubSourceDependencyRow>(
        `INSERT INTO metahubs.rel_metahub_source_dependencies (
            parent_metahub_id, namespace, source_metahub_id,
            publication_id, publication_version_id, snapshot_hash,
            update_policy, is_required, sort_order,
            _upl_created_by, _upl_updated_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
         RETURNING ${dependencyReturning}`,
        [
            input.parentMetahubId,
            input.namespace,
            input.sourceMetahubId,
            input.publicationId,
            input.publicationVersionId,
            input.snapshotHash,
            input.updatePolicy,
            input.isRequired,
            input.sortOrder,
            input.userId
        ]
    )
    const created = rows[0]
    if (!created) throw new Error('Metahub source dependency insert returned no row')
    return created
}

export async function updateMetahubSourceDependency(
    executor: SqlQueryable,
    input: Omit<MetahubSourceDependencyInput, 'parentMetahubId' | 'userId'> & {
        parentMetahubId: string
        dependencyId: string
        expectedVersion: number
        userId: string
    }
): Promise<MetahubSourceDependencyRow | null> {
    const rows = await executor.query<MetahubSourceDependencyRow>(
        `UPDATE metahubs.rel_metahub_source_dependencies
         SET namespace = $1,
             source_metahub_id = $2,
             publication_id = $3,
             publication_version_id = $4,
             snapshot_hash = $5,
             update_policy = $6,
             is_required = $7,
             sort_order = $8,
             _upl_updated_by = $9,
             _upl_updated_at = NOW(),
             _upl_version = _upl_version + 1
         WHERE parent_metahub_id = $10
           AND id = $11
           AND _upl_version = $12
           AND _upl_deleted = false
           AND _upl_archived = false
         RETURNING ${dependencyReturning}`,
        [
            input.namespace,
            input.sourceMetahubId,
            input.publicationId,
            input.publicationVersionId,
            input.snapshotHash,
            input.updatePolicy,
            input.isRequired,
            input.sortOrder,
            input.userId,
            input.parentMetahubId,
            input.dependencyId,
            input.expectedVersion
        ]
    )
    return rows[0] ?? null
}

export async function softDeleteMetahubSourceDependency(
    executor: SqlQueryable,
    input: { parentMetahubId: string; dependencyId: string; expectedVersion: number; userId: string }
): Promise<MetahubSourceDependencyRow | null> {
    const rows = await executor.query<MetahubSourceDependencyRow>(
        `UPDATE metahubs.rel_metahub_source_dependencies
         SET _upl_deleted = true,
             _upl_deleted_at = NOW(),
             _upl_deleted_by = $1,
             _upl_updated_by = $1,
             _upl_updated_at = NOW(),
             _upl_version = _upl_version + 1
         WHERE parent_metahub_id = $2
           AND id = $3
           AND _upl_version = $4
           AND _upl_deleted = false
           AND _upl_archived = false
         RETURNING ${dependencyReturning}`,
        [input.userId, input.parentMetahubId, input.dependencyId, input.expectedVersion]
    )
    return rows[0] ?? null
}

export async function insertMetahubSourceDependencyAudit(executor: SqlQueryable, input: MetahubSourceDependencyAuditInput): Promise<void> {
    const rows = await executor.query<{ id: string }>(
        `INSERT INTO metahubs.rel_metahub_source_dependency_audits (
            parent_metahub_id, dependency_id, event_type, previous_lock, next_lock, actor
         )
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
         RETURNING id`,
        [
            input.parentMetahubId,
            input.dependencyId,
            input.eventType,
            input.previousLock ? JSON.stringify(input.previousLock) : null,
            input.nextLock ? JSON.stringify(input.nextLock) : null,
            input.actor
        ]
    )
    if (!rows[0]?.id) throw new Error('Metahub source dependency audit insert returned no row')
}

export const withMetahubSourceGraphLock = async <T>(executor: DbExecutor, operation: (tx: DbExecutor) => Promise<T>): Promise<T> =>
    executor.transaction(async (tx) => {
        await lockMetahubSourceGraph(tx)
        return operation(tx)
    })

export const lockMetahubSourceGraph = async (executor: SqlQueryable): Promise<void> => {
    await executor.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['metahub-source-dependency-graph/v1'])
}
