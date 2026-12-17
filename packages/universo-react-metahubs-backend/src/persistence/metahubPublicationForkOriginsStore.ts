import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import type { SqlQueryable } from './types'

const FORK_ORIGINS_TABLE = qSchemaTable('metahubs', 'rel_metahub_publication_fork_origins')

export interface MetahubPublicationForkIdMaps {
    readonly entityIds: Readonly<Record<string, string>>
    readonly playCanvasProjectIds: Readonly<Record<string, string>>
    readonly playCanvasSceneIds: Readonly<Record<string, string>>
    readonly runtimeManifestChecksums: Readonly<Record<string, string>>
}

export interface MetahubPublicationForkOriginRow {
    id: string
    forkMetahubId: string
    targetBranchId: string
    sourceMetahubId: string
    publicationId: string
    publicationVersionId: string
    publicationVersionNumber: number
    sourceSnapshotHash: string
    sourceGraphFingerprint: string | null
    sourceToForkIds: MetahubPublicationForkIdMaps
    baseBranchVersion: number
    baseSnapshotFingerprint: string
    createdAt: Date
    createdBy: string | null
    version: number
}

export interface CreateMetahubPublicationForkOriginInput {
    forkMetahubId: string
    targetBranchId: string
    sourceMetahubId: string
    publicationId: string
    publicationVersionId: string
    publicationVersionNumber: number
    sourceSnapshotHash: string
    sourceGraphFingerprint: string | null
    sourceToForkIds: MetahubPublicationForkIdMaps
    baseBranchVersion: number
    baseSnapshotFingerprint: string
    userId: string
}

export interface ApplyMetahubPublicationForkUpdateInput {
    forkMetahubId: string
    targetBranchId: string
    expectedBranchVersion: number
    originId: string
    expectedOriginVersion: number
    sourceMetahubId: string
    publicationId: string
    expectedBasePublicationVersionId: string
    expectedBaseSnapshotHash: string
    expectedSourceGraphFingerprint: string | null
    expectedBaseSnapshotFingerprint: string
    publicationVersionId: string
    publicationVersionNumber: number
    sourceSnapshotHash: string
    sourceGraphFingerprint: string | null
    sourceToForkIds: MetahubPublicationForkIdMaps
    baseSnapshotFingerprint: string
    userId: string
}

const originSelect = `
    o.id,
    o.fork_metahub_id AS "forkMetahubId",
    o.target_branch_id AS "targetBranchId",
    o.source_metahub_id AS "sourceMetahubId",
    o.publication_id AS "publicationId",
    o.publication_version_id AS "publicationVersionId",
    o.publication_version_number AS "publicationVersionNumber",
    o.source_snapshot_hash AS "sourceSnapshotHash",
    o.source_graph_fingerprint AS "sourceGraphFingerprint",
    o.source_to_fork_ids AS "sourceToForkIds",
    o.base_branch_version AS "baseBranchVersion",
    o.base_snapshot_fingerprint AS "baseSnapshotFingerprint",
    o._upl_created_at AS "createdAt",
    o._upl_created_by AS "createdBy",
    o._upl_version AS version
`.trim()

export async function findMetahubPublicationForkOrigin(
    executor: SqlQueryable,
    forkMetahubId: string
): Promise<MetahubPublicationForkOriginRow | null> {
    const rows = await executor.query<MetahubPublicationForkOriginRow>(
        `SELECT ${originSelect}
         FROM ${FORK_ORIGINS_TABLE} o
         WHERE o.fork_metahub_id = $1
         LIMIT 1`,
        [forkMetahubId]
    )
    return rows[0] ?? null
}

export async function findMetahubPublicationForkOriginForUpdate(
    executor: SqlQueryable,
    forkMetahubId: string
): Promise<MetahubPublicationForkOriginRow | null> {
    const rows = await executor.query<MetahubPublicationForkOriginRow>(
        `SELECT ${originSelect}
         FROM ${FORK_ORIGINS_TABLE} o
         WHERE o.fork_metahub_id = $1
         LIMIT 1
         FOR UPDATE`,
        [forkMetahubId]
    )
    return rows[0] ?? null
}

export async function lockMetahubPublicationForkUpdateBranch(
    executor: SqlQueryable,
    forkMetahubId: string,
    targetBranchId: string
): Promise<boolean> {
    const rows = await executor.query<{ id: string }>(
        `SELECT b.id
         FROM metahubs.obj_metahub_branches b
         WHERE b.id = $1
           AND b.metahub_id = $2
           AND b._upl_deleted = false
           AND b._app_deleted = false
         LIMIT 1
         FOR UPDATE`,
        [targetBranchId, forkMetahubId]
    )
    return rows.length === 1
}

export async function lockMetahubPublicationForkUpdateMetahub(executor: SqlQueryable, forkMetahubId: string): Promise<boolean> {
    const rows = await executor.query<{ id: string }>(
        `SELECT m.id
         FROM metahubs.obj_metahubs m
         WHERE m.id = $1
           AND m._upl_deleted = false
           AND m._app_deleted = false
         LIMIT 1
         FOR UPDATE`,
        [forkMetahubId]
    )
    return rows.length === 1
}

/**
 * Advances the target branch and its source pin together. Callers should run
 * this inside the snapshot restore transaction so metadata cannot commit apart
 * from the restored snapshot.
 */
export async function applyMetahubPublicationForkUpdateInTransaction(
    executor: SqlQueryable,
    input: ApplyMetahubPublicationForkUpdateInput
): Promise<{ branchVersion: number; origin: MetahubPublicationForkOriginRow }> {
    const branchRows = await executor.query<{ version: number }>(
        `UPDATE metahubs.obj_metahub_branches b
             SET _upl_version = _upl_version + 1,
                 _upl_updated_at = NOW(),
                 _upl_updated_by = $4
             WHERE b.id = $1
               AND b.metahub_id = $2
               AND b._upl_version = $3
               AND b._upl_deleted = false
               AND b._app_deleted = false
             RETURNING b._upl_version AS version`,
        [input.targetBranchId, input.forkMetahubId, input.expectedBranchVersion, input.userId]
    )
    const branchVersion = branchRows[0]?.version
    if (typeof branchVersion !== 'number') throw new Error('METAHUB_FORK_TARGET_BRANCH_CHANGED')

    const originRows = await executor.query<MetahubPublicationForkOriginRow>(
        `UPDATE ${FORK_ORIGINS_TABLE} o
             SET publication_version_id = $9,
                 publication_version_number = $10,
                 source_snapshot_hash = $11,
                 source_graph_fingerprint = $12,
                 source_to_fork_ids = $13::jsonb,
                 base_branch_version = $14,
                 base_snapshot_fingerprint = $15,
                 _upl_version = o._upl_version + 1,
                 _upl_updated_at = NOW(),
                 _upl_updated_by = $16
             WHERE o.id = $1
               AND o.fork_metahub_id = $2
               AND o.target_branch_id = $3
               AND o.source_metahub_id = $4
               AND o.publication_id = $5
               AND o.publication_version_id = $6
               AND o.source_snapshot_hash = $7
               AND o.source_graph_fingerprint IS NOT DISTINCT FROM $8
               AND o.base_branch_version = $17
               AND o.base_snapshot_fingerprint = $18
               AND o._upl_version = $19
             RETURNING ${originSelect}`,
        [
            input.originId,
            input.forkMetahubId,
            input.targetBranchId,
            input.sourceMetahubId,
            input.publicationId,
            input.expectedBasePublicationVersionId,
            input.expectedBaseSnapshotHash,
            input.expectedSourceGraphFingerprint,
            input.publicationVersionId,
            input.publicationVersionNumber,
            input.sourceSnapshotHash,
            input.sourceGraphFingerprint,
            JSON.stringify(input.sourceToForkIds),
            branchVersion,
            input.baseSnapshotFingerprint,
            input.userId,
            input.expectedBranchVersion,
            input.expectedBaseSnapshotFingerprint,
            input.expectedOriginVersion
        ]
    )
    const origin = originRows[0]
    if (!origin) throw new Error('METAHUB_PUBLICATION_FORK_ORIGIN_CHANGED')
    return { branchVersion, origin }
}

export async function createMetahubPublicationForkOrigin(
    executor: SqlQueryable,
    input: CreateMetahubPublicationForkOriginInput
): Promise<MetahubPublicationForkOriginRow> {
    const rows = await executor.query<MetahubPublicationForkOriginRow>(
        `INSERT INTO ${FORK_ORIGINS_TABLE} (
            fork_metahub_id,
            target_branch_id,
            source_metahub_id,
            publication_id,
            publication_version_id,
            publication_version_number,
            source_snapshot_hash,
            source_graph_fingerprint,
            source_to_fork_ids,
            base_branch_version,
            base_snapshot_fingerprint,
            _upl_created_by,
            _upl_updated_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $12)
         RETURNING
            id,
            fork_metahub_id AS "forkMetahubId",
            target_branch_id AS "targetBranchId",
            source_metahub_id AS "sourceMetahubId",
            publication_id AS "publicationId",
            publication_version_id AS "publicationVersionId",
            publication_version_number AS "publicationVersionNumber",
            source_snapshot_hash AS "sourceSnapshotHash",
            source_graph_fingerprint AS "sourceGraphFingerprint",
            source_to_fork_ids AS "sourceToForkIds",
            base_branch_version AS "baseBranchVersion",
            base_snapshot_fingerprint AS "baseSnapshotFingerprint",
            _upl_created_at AS "createdAt",
            _upl_created_by AS "createdBy",
            _upl_version AS version`,
        [
            input.forkMetahubId,
            input.targetBranchId,
            input.sourceMetahubId,
            input.publicationId,
            input.publicationVersionId,
            input.publicationVersionNumber,
            input.sourceSnapshotHash,
            input.sourceGraphFingerprint,
            JSON.stringify(input.sourceToForkIds),
            input.baseBranchVersion,
            input.baseSnapshotFingerprint,
            input.userId
        ]
    )
    const created = rows[0]
    if (!created) throw new Error('METAHUB_PUBLICATION_FORK_ORIGIN_CREATE_FAILED')
    return created
}

export const createMetahubPublicationForkOriginInTransaction = async (
    executor: DbExecutor,
    input: CreateMetahubPublicationForkOriginInput
): Promise<MetahubPublicationForkOriginRow> =>
    executor.transaction((transactionExecutor) => createMetahubPublicationForkOrigin(transactionExecutor, input))
