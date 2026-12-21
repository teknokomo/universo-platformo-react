import type { DbExecutor } from '@universo-react/utils'
import { captureSuiteArchiveDataTransfer } from '../../services/suiteArchiveDataTransferExport'
import { SuiteArchiveExportError, type PreparedApplication } from '../../services/suiteArchiveExportPlanning'
import type { ProductRuntimeAdapterRegistry } from '../../realtime/productRuntimeAdapterRegistry'
import type { ProductRuntimeAdapterSuiteDataTransferAllowlistEntry } from '../../realtime/productRuntimeAdapterTypes'

const applicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312272'
const sourceProfileId = '019ccefc-2f7b-7b36-82f4-85cdb1312290'
const ownerUserId = '123e4567-e89b-42d3-a456-426614174002'
const productId = 'universo-mmoomm'
const revision = 'a'.repeat(40)
const adapterSha256 = 'b'.repeat(64)
const schemaSha256 = 'c'.repeat(64)
const datasetKey = 'mmoomm.pilot-preferences.v1'
const settingsState = JSON.stringify({
    settingsConfigured: true,
    settings: { locale: 'ru', theme: 'dark', cameraSensitivity: 150 },
    training: { status: 'in_progress' },
    operations: [{ operationId: 'private-operation-receipt' }]
})

const allowlist = [
    {
        datasetKey,
        category: 'selected-runtime',
        schema: { schemaId: datasetKey, version: 1, sha256: schemaSha256 },
        recordSchema: {
            fields: [
                { name: 'profileId', targetName: 'id', type: 'uuidv7', required: true, nullable: false },
                { name: 'ownerUserId', targetName: 'ownerUserId', type: 'uuid', required: true, nullable: false },
                { name: 'settingsConfigured', targetName: 'settingsConfigured', type: 'boolean', required: true, nullable: false },
                { name: 'locale', targetName: 'locale', type: 'string', required: true, nullable: false, maxLength: 2 },
                { name: 'theme', targetName: 'theme', type: 'string', required: true, nullable: false, maxLength: 6 },
                {
                    name: 'cameraSensitivity',
                    targetName: 'cameraSensitivity',
                    type: 'integer',
                    required: true,
                    nullable: false,
                    minimum: 25,
                    maximum: 200
                }
            ]
        },
        allowedSourceScopeKinds: ['application'],
        allowedTargetScopes: ['mapped-application'],
        allowedTargetOwnerRoles: ['importing-principal'],
        allowOwnerlessRecords: false,
        maxRecordCount: 1,
        maxByteCount: 4096
    }
] as unknown as readonly ProductRuntimeAdapterSuiteDataTransferAllowlistEntry[]

const createPreparedApplication = (): PreparedApplication =>
    ({
        application: { id: applicationId, schemaName: 'app_123e4567e89b42d3a456426614174002', workspacesEnabled: false },
        releaseVersion: '1.0.0',
        sourceKind: 'publication',
        releaseBundle: { manifest: { snapshotHash: 'd'.repeat(64) } },
        archiveReleaseBundle: { releaseVersion: '1.0.0', manifest: { sourceKind: 'publication', snapshotHash: 'f'.repeat(64) } },
        releaseBytes: new TextEncoder().encode('{"release":"snapshot"}'),
        sourceCompositionLock: { sources: [{ namespace: 'metahub.universommoomm' }] }
    } as unknown as PreparedApplication)

const createAdapterEnvironment = () => {
    const adapter = {
        manifest: {
            productId,
            productVersion: '0.3.0',
            protocolVersion: 1,
            schemaFingerprint: 'e'.repeat(64),
            suiteArchiveSources: [{ namespace: 'metahub.universommoomm' }],
            suiteDataTransferAllowlist: allowlist
        },
        suiteDataTransferCodecs: {
            [datasetKey]: {
                storageBinding: {
                    objectCodename: 'MmoommPlayerProfile',
                    ownerFieldCodename: 'OwnerUserId',
                    revisionFieldCodename: 'Revision',
                    stateFieldCodename: 'StateJson'
                },
                projectSourceRecord: ({
                    sourceRow,
                    authenticatedSourceOwnerId
                }: {
                    sourceRow: { id: string; fields: Record<string, unknown> }
                    authenticatedSourceOwnerId: string
                }) => {
                    if (sourceRow.fields.OwnerUserId !== authenticatedSourceOwnerId) return { ok: false, code: 'OWNER_MISMATCH' }
                    const state = JSON.parse(String(sourceRow.fields.StateJson)) as {
                        settingsConfigured?: unknown
                        settings?: { locale?: unknown; theme?: unknown; cameraSensitivity?: unknown }
                    }
                    return {
                        ok: true,
                        value: {
                            profileId: sourceRow.id,
                            ownerUserId: authenticatedSourceOwnerId,
                            settingsConfigured: state.settingsConfigured,
                            locale: state.settings?.locale,
                            theme: state.settings?.theme,
                            cameraSensitivity: state.settings?.cameraSensitivity
                        }
                    }
                },
                mergeTargetRecord: () => ({ ok: false, code: 'NOT_USED_BY_EXPORT' })
            }
        }
    }
    const registry = {
        list: () => [adapter],
        resolveVerifiedArtifactProvenance: () => ({
            sourceKind: 'git',
            sourceRevision: revision,
            packageIntegritySha256: adapterSha256,
            productId,
            productVersion: '0.3.0',
            protocolVersion: 1,
            schemaFingerprint: 'e'.repeat(64)
        })
    }
    return { adapter, registry: registry as unknown as ProductRuntimeAdapterRegistry }
}

describe('suiteArchiveDataTransferExport', () => {
    it('exports only the trusted owner-scoped preferences projection in the caller transaction', async () => {
        const { registry } = createAdapterEnvironment()
        const query = jest
            .fn<Promise<unknown[]>, [string, readonly unknown[] | undefined]>()
            .mockResolvedValueOnce([{ id: '019ccefc-2f7b-7b36-82f4-85cdb1312291', table_name: 'mmoomm_player_profile' }])
            .mockResolvedValueOnce([
                { codename: 'OwnerUserId', column_name: 'owner_user_id', data_type: 'STRING' },
                { codename: 'Revision', column_name: 'revision', data_type: 'NUMBER' },
                { codename: 'StateJson', column_name: 'state_json', data_type: 'STRING' }
            ])
            .mockResolvedValueOnce([{ id: sourceProfileId, field_0: ownerUserId, field_1: '8', field_2: settingsState }])
        const executor = { query } as unknown as DbExecutor

        const result = await captureSuiteArchiveDataTransfer({
            executor,
            authenticatedOwnerId: ownerUserId,
            preparedApplications: [createPreparedApplication()],
            productArtifacts: [{ productId, revision, adapterSha256 }],
            registry,
            selectedDataCategories: ['application-records'],
            snapshotId: '019ccefc-2f7b-7b36-82f4-85cdb1312292',
            capturedAt: '2026-12-20T08:00:00.000Z'
        })

        expect(result).toHaveLength(1)
        expect(result[0]?.manifest.snapshot.sourceRelease).toEqual({
            releaseVersion: '1.0.0',
            sourceKind: 'publication',
            snapshotHash: 'f'.repeat(64)
        })
        expect(result[0]?.manifest.datasets).toHaveLength(1)
        expect(result[0]?.manifest.datasets[0]).toMatchObject({
            datasetKey,
            category: 'selected-runtime',
            recordCount: 1,
            scopeMapping: { sourceScope: { id: applicationId, kind: 'application' }, targetScope: 'mapped-application' },
            recordOwnerFieldMapping: { fieldName: 'ownerUserId', targetOwnerRole: 'importing-principal' }
        })
        const exportedDataset = result[0]?.datasets[0]
        expect(exportedDataset?.recordCount).toBe(1)
        const exportedRecord = JSON.parse(new TextDecoder().decode(exportedDataset?.bytes)) as Record<string, unknown>
        expect(exportedRecord).toEqual({
            profileId: sourceProfileId,
            ownerUserId,
            settingsConfigured: true,
            locale: 'ru',
            theme: 'dark',
            cameraSensitivity: 150
        })
        expect(JSON.stringify(exportedRecord)).not.toContain('private-operation-receipt')
        const rowQuery = query.mock.calls[2]
        expect(rowQuery?.[0]).toContain('LOWER(source_row."owner_user_id"::text) = LOWER($1::text)')
        expect(rowQuery?.[0]).toContain('LIMIT $2')
        expect(rowQuery?.[1]).toEqual([ownerUserId, 2])
        expect(rowQuery?.[0]).not.toContain('progress_json')
        expect(rowQuery?.[0]).not.toContain('operation_receipts')
    })

    it('rejects a matching product namespace when its exact trusted adapter provenance differs from the archive lock', async () => {
        const { registry } = createAdapterEnvironment()
        const untrustedRegistry = {
            ...registry,
            resolveVerifiedArtifactProvenance: () => ({
                sourceKind: 'git',
                sourceRevision: 'f'.repeat(40),
                packageIntegritySha256: adapterSha256,
                productId,
                productVersion: '0.3.0',
                protocolVersion: 1,
                schemaFingerprint: 'e'.repeat(64)
            })
        } as unknown as ProductRuntimeAdapterRegistry
        const executor = { query: jest.fn() } as unknown as DbExecutor

        await expect(
            captureSuiteArchiveDataTransfer({
                executor,
                authenticatedOwnerId: ownerUserId,
                preparedApplications: [createPreparedApplication()],
                productArtifacts: [{ productId, revision, adapterSha256 }],
                registry: untrustedRegistry,
                selectedDataCategories: ['application-records']
            })
        ).rejects.toMatchObject({
            statusCode: 409,
            code: 'SUITE_ARCHIVE_PRODUCT_DATASET_ADAPTER_UNTRUSTED'
        } satisfies Partial<SuiteArchiveExportError>)
        expect(executor.query).not.toHaveBeenCalled()
    })
})
