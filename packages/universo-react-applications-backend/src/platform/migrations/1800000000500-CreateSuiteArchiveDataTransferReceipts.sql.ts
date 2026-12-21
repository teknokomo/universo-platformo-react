import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

const uuidV7Check = (columnName: string): string => `
    substring(${columnName}::text FROM 15 FOR 1) = '7'
    AND lower(substring(${columnName}::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

const sha256Check = (columnName: string): string => `
    char_length(${columnName}) = 64
    AND ${columnName} !~ '[^a-f0-9]'
`

/** Creates the immutable, hash-only source-to-target mapping journal for suite archive imports. */
export const createSuiteArchiveDataTransferReceiptsMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateSuiteArchiveDataTransferReceipts1800000000500',
    version: '1800000000500',
    summary: 'Persist immutable hash-only suite archive data transfer mappings',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_suite_archive_data_transfer_receipts (
                    target_application_id UUID NOT NULL,
                    operation_id VARCHAR(64) NOT NULL,
                    dataset_key VARCHAR(160) NOT NULL,
                    source_record_sha256 VARCHAR(64) NOT NULL,
                    target_record_id UUID NOT NULL,
                    payload_sha256 VARCHAR(64) NOT NULL,
                    mapping_sha256 VARCHAR(64) NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT suite_archive_data_transfer_receipts_pk PRIMARY KEY (
                        target_application_id, operation_id, dataset_key, source_record_sha256
                    ),
                    CONSTRAINT suite_archive_data_transfer_receipts_target_application_uuid_v7_ck
                        CHECK (${uuidV7Check('target_application_id')}),
                    CONSTRAINT suite_archive_data_transfer_receipts_target_record_uuid_v7_ck
                        CHECK (${uuidV7Check('target_record_id')}),
                    CONSTRAINT suite_archive_data_transfer_receipts_operation_sha256_ck
                        CHECK (${sha256Check('operation_id')}),
                    CONSTRAINT suite_archive_data_transfer_receipts_source_sha256_ck
                        CHECK (${sha256Check('source_record_sha256')}),
                    CONSTRAINT suite_archive_data_transfer_receipts_payload_sha256_ck
                        CHECK (${sha256Check('payload_sha256')}),
                    CONSTRAINT suite_archive_data_transfer_receipts_mapping_sha256_ck
                        CHECK (${sha256Check('mapping_sha256')}),
                    CONSTRAINT suite_archive_data_transfer_receipts_dataset_key_ck
                        CHECK (
                            char_length(dataset_key) BETWEEN 1 AND 160
                            AND dataset_key ~ '^[a-z][a-z0-9]*([.-][a-z0-9]+)*$'
                            AND dataset_key !~ '[[:space:]]'
                        ),
                    CONSTRAINT suite_archive_data_transfer_receipts_target_application_fk
                        FOREIGN KEY (target_application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE
                )
            `
        },
        {
            sql: `
                CREATE OR REPLACE FUNCTION applications.reject_suite_archive_data_transfer_receipt_update()
                RETURNS trigger
                LANGUAGE plpgsql
                SET search_path = pg_catalog, pg_temp
                AS $$
                BEGIN
                    RAISE EXCEPTION 'Suite archive data transfer receipts are immutable'
                        USING ERRCODE = '42501';
                END;
                $$
            `
        },
        {
            sql: `
                DROP TRIGGER IF EXISTS trg_suite_archive_data_transfer_receipts_immutable
                    ON applications.obj_suite_archive_data_transfer_receipts
            `
        },
        {
            sql: `
                CREATE TRIGGER trg_suite_archive_data_transfer_receipts_immutable
                    BEFORE UPDATE ON applications.obj_suite_archive_data_transfer_receipts
                    FOR EACH ROW EXECUTE FUNCTION applications.reject_suite_archive_data_transfer_receipt_update()
            `
        },
        { sql: 'ALTER TABLE applications.obj_suite_archive_data_transfer_receipts ENABLE ROW LEVEL SECURITY' },
        {
            sql: 'REVOKE ALL ON TABLE applications.obj_suite_archive_data_transfer_receipts FROM PUBLIC, anon, authenticated, service_role'
        },
        {
            sql: 'GRANT SELECT, INSERT ON TABLE applications.obj_suite_archive_data_transfer_receipts TO service_role'
        }
    ],
    down: [
        {
            sql: 'DROP TRIGGER IF EXISTS trg_suite_archive_data_transfer_receipts_immutable ON applications.obj_suite_archive_data_transfer_receipts'
        },
        { sql: 'DROP FUNCTION IF EXISTS applications.reject_suite_archive_data_transfer_receipt_update()' },
        { sql: 'DROP TABLE IF EXISTS applications.obj_suite_archive_data_transfer_receipts' }
    ]
}
