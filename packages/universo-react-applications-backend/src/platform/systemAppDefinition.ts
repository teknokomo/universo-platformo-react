import {
    createSystemAppManifestPresentation,
    type SystemAppBusinessTableDefinition,
    type SystemAppDefinition
} from '@universo-react/migrations-core'
import { ComponentDefinitionDataType } from '@universo-react/types'
import {
    addApplicationSettingsMigrationDefinition,
    addApplicationCatalogVisibilityAndMembershipRlsMigrationDefinition,
    bindGlobalShortLinksToAccessLinkIdentityMigrationDefinition,
    createApplicationBotBindingsMigrationDefinition,
    createEconomyIdempotencyMigrationDefinition,
    createGlobalShortLinksMigrationDefinition,
    createGuestSessionIdempotencyMigrationDefinition,
    createRuntimeCommandOutboxMigrationDefinition,
    createRuntimeCommandReceiptsMigrationDefinition,
    createRingoProviderMigrationDefinition,
    createRingoPolicyAndRetentionMigrationDefinition,
    createRingoPrivateSystemEventsMigrationDefinition,
    createRuntimeMmoommExplorationJournalMigrationDefinition,
    createRuntimeMarketOrdersMigrationDefinition,
    createRuntimeOrganizationTreasuryMigrationDefinition,
    createRuntimeMarketBookStateMigrationDefinition,
    createSuiteArchiveDataTransferReceiptsMigrationDefinition,
    deferRuntimeCommandOutboxWithoutRoomMigrationDefinition,
    createThemePresetsMigrationDefinition,
    finalizeApplicationsSchemaSupportMigrationDefinition,
    prepareApplicationsSchemaSupportMigrationDefinition
} from './migrations'

const p = createSystemAppManifestPresentation

const applicationBusinessTables: readonly SystemAppBusinessTableDefinition[] = [
    {
        kind: 'object',
        codename: 'applications',
        tableName: 'obj_applications',
        presentation: p('Applications', 'Registered applications managed by the platform'),
        fields: [
            {
                codename: 'name',
                physicalColumnName: 'name',
                dataType: ComponentDefinitionDataType.JSON,
                isRequired: true,
                defaultSqlExpression: `'{}'::jsonb`,
                isDisplayComponent: true,
                presentation: p('Application Name', 'Localized display name of the application')
            },
            {
                codename: 'description',
                physicalColumnName: 'description',
                dataType: ComponentDefinitionDataType.JSON,
                defaultSqlExpression: `'{}'::jsonb`
            },
            {
                codename: 'settings',
                physicalColumnName: 'settings',
                dataType: ComponentDefinitionDataType.JSON,
                isRequired: true,
                defaultSqlExpression: `'{}'::jsonb`,
                presentation: p('Application Settings', 'Persisted UI and behavior settings for the application control panel')
            },
            {
                codename: 'is_public',
                physicalColumnName: 'is_public',
                dataType: ComponentDefinitionDataType.BOOLEAN,
                isRequired: true,
                defaultSqlExpression: 'false'
            },
            {
                codename: 'show_in_app_list',
                physicalColumnName: 'show_in_app_list',
                dataType: ComponentDefinitionDataType.BOOLEAN,
                isRequired: true,
                defaultSqlExpression: 'true',
                presentation: p('Show in application list', 'Controls public catalog discovery without changing application access')
            },
            {
                codename: 'workspaces_enabled',
                physicalColumnName: 'workspaces_enabled',
                dataType: ComponentDefinitionDataType.BOOLEAN,
                isRequired: true,
                defaultSqlExpression: 'false'
            },
            {
                codename: 'alias_routing_mode',
                physicalColumnName: 'alias_routing_mode',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(20)',
                isRequired: true,
                defaultSqlExpression: `'direct'`,
                presentation: p('Alias Routing Mode', 'Policy for direct or canonical application aliases'),
                uiConfig: {
                    readOnly: true
                }
            },
            {
                codename: 'schema_name',
                physicalColumnName: 'schema_name',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(100)'
            },
            {
                codename: 'schema_status',
                physicalColumnName: 'schema_status',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'applications.application_schema_status',
                defaultSqlExpression: `'draft'::applications.application_schema_status`,
                presentation: p('Schema Status', 'Lifecycle state of the application schema'),
                uiConfig: {
                    readOnly: true
                }
            },
            { codename: 'schema_error', physicalColumnName: 'schema_error', dataType: ComponentDefinitionDataType.STRING },
            { codename: 'schema_synced_at', physicalColumnName: 'schema_synced_at', dataType: ComponentDefinitionDataType.DATE },
            { codename: 'schema_snapshot', physicalColumnName: 'schema_snapshot', dataType: ComponentDefinitionDataType.JSON },
            {
                codename: 'app_structure_version',
                physicalColumnName: 'app_structure_version',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER'
            },
            {
                codename: 'last_synced_publication_version_id',
                physicalColumnName: 'last_synced_publication_version_id',
                dataType: ComponentDefinitionDataType.REF
            },
            {
                codename: 'installed_release_metadata',
                physicalColumnName: 'installed_release_metadata',
                dataType: ComponentDefinitionDataType.JSON,
                presentation: p('Installed Release Metadata', 'Canonical bundle/install metadata for file-backed application releases'),
                uiConfig: {
                    readOnly: true
                }
            }
        ]
    },
    {
        kind: 'object',
        codename: 'connectors',
        tableName: 'obj_connectors',
        presentation: p('Connectors', 'Connections between applications and metahub publications'),
        fields: [
            {
                codename: 'application_id',
                physicalColumnName: 'application_id',
                dataType: ComponentDefinitionDataType.REF,
                isRequired: true,
                targetTableCodename: 'applications'
            },
            {
                codename: 'name',
                physicalColumnName: 'name',
                dataType: ComponentDefinitionDataType.JSON,
                isRequired: true,
                defaultSqlExpression: `'{}'::jsonb`,
                isDisplayComponent: true,
                presentation: p('Connector Name', 'Localized display name of the connector')
            },
            {
                codename: 'description',
                physicalColumnName: 'description',
                dataType: ComponentDefinitionDataType.JSON,
                defaultSqlExpression: `'{}'::jsonb`
            },
            {
                codename: 'sort_order',
                physicalColumnName: 'sort_order',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER',
                isRequired: true,
                defaultSqlExpression: '0'
            },
            {
                codename: 'is_single_metahub',
                physicalColumnName: 'is_single_metahub',
                dataType: ComponentDefinitionDataType.BOOLEAN,
                isRequired: true,
                defaultSqlExpression: 'true'
            },
            {
                codename: 'is_required_metahub',
                physicalColumnName: 'is_required_metahub',
                dataType: ComponentDefinitionDataType.BOOLEAN,
                isRequired: true,
                defaultSqlExpression: 'true'
            }
        ]
    },
    {
        kind: 'relation',
        codename: 'connector_publications',
        tableName: 'rel_connector_publications',
        presentation: p('Connector Publications', 'Publication bindings attached to a connector'),
        fields: [
            {
                codename: 'connector_id',
                physicalColumnName: 'connector_id',
                dataType: ComponentDefinitionDataType.REF,
                isRequired: true,
                targetTableCodename: 'connectors'
            },
            {
                codename: 'publication_id',
                physicalColumnName: 'publication_id',
                dataType: ComponentDefinitionDataType.REF,
                isRequired: true
            },
            {
                codename: 'sort_order',
                physicalColumnName: 'sort_order',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER',
                isRequired: true,
                defaultSqlExpression: '0'
            },
            {
                codename: 'schema_options',
                physicalColumnName: 'schema_options',
                dataType: ComponentDefinitionDataType.JSON,
                isRequired: true,
                defaultSqlExpression: `'{}'::jsonb`,
                presentation: p('Schema Options', 'Connector-level schema installation options')
            }
        ]
    },
    {
        kind: 'relation',
        codename: 'application_users',
        tableName: 'rel_application_users',
        presentation: p('Application Users', 'Membership records for application access'),
        fields: [
            {
                codename: 'application_id',
                physicalColumnName: 'application_id',
                dataType: ComponentDefinitionDataType.REF,
                isRequired: true,
                targetTableCodename: 'applications'
            },
            { codename: 'user_id', physicalColumnName: 'user_id', dataType: ComponentDefinitionDataType.REF, isRequired: true },
            {
                codename: 'role',
                physicalColumnName: 'role',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(50)',
                isRequired: true,
                defaultSqlExpression: `'owner'`,
                presentation: p('Role', 'Assigned application role for the member')
            },
            { codename: 'comment', physicalColumnName: 'comment', dataType: ComponentDefinitionDataType.JSON }
        ]
    },
    {
        kind: 'relation',
        codename: 'application_bot_bindings',
        tableName: 'rel_application_bot_bindings',
        presentation: p('Application Bot Bindings', 'Manual MAX and Telegram bot bindings for public application launch attribution'),
        fields: [
            {
                codename: 'application_id',
                physicalColumnName: 'application_id',
                dataType: ComponentDefinitionDataType.REF,
                isRequired: true,
                targetTableCodename: 'applications'
            },
            {
                codename: 'platform',
                physicalColumnName: 'platform',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(16)',
                isRequired: true
            },
            {
                codename: 'bot_username',
                physicalColumnName: 'bot_username',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'TEXT',
                isRequired: true
            },
            {
                codename: 'display_name',
                physicalColumnName: 'display_name',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(120)'
            },
            {
                codename: 'status',
                physicalColumnName: 'status',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(16)',
                isRequired: true,
                defaultSqlExpression: `'draft'`
            },
            {
                codename: 'short_id',
                physicalColumnName: 'short_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(22)',
                isRequired: true
            },
            {
                codename: 'released_at',
                physicalColumnName: 'released_at',
                dataType: ComponentDefinitionDataType.DATE,
                physicalDataType: 'TIMESTAMPTZ'
            },
            {
                codename: 'released_by',
                physicalColumnName: 'released_by',
                dataType: ComponentDefinitionDataType.REF
            }
        ]
    },
    {
        kind: 'relation',
        codename: 'application_control_audits',
        tableName: 'rel_application_control_audits',
        presentation: p('Application Control Audits', 'Immutable visibility and bot-binding mutation audit records'),
        fields: [
            {
                codename: 'application_id',
                physicalColumnName: 'application_id',
                dataType: ComponentDefinitionDataType.REF,
                isRequired: true,
                targetTableCodename: 'applications'
            },
            {
                codename: 'binding_id',
                physicalColumnName: 'binding_id',
                dataType: ComponentDefinitionDataType.REF,
                targetTableCodename: 'application_bot_bindings'
            },
            {
                codename: 'event_type',
                physicalColumnName: 'event_type',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(48)',
                isRequired: true
            },
            {
                codename: 'changed_fields',
                physicalColumnName: 'changed_fields',
                dataType: ComponentDefinitionDataType.JSON,
                isRequired: true,
                defaultSqlExpression: `'[]'::jsonb`
            },
            {
                codename: 'previous_version',
                physicalColumnName: 'previous_version',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER'
            },
            {
                codename: 'new_version',
                physicalColumnName: 'new_version',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER'
            },
            {
                codename: 'previous_show_in_app_list',
                physicalColumnName: 'previous_show_in_app_list',
                dataType: ComponentDefinitionDataType.BOOLEAN
            },
            {
                codename: 'new_show_in_app_list',
                physicalColumnName: 'new_show_in_app_list',
                dataType: ComponentDefinitionDataType.BOOLEAN
            }
        ]
    },
    {
        kind: 'object',
        codename: 'theme_presets',
        tableName: 'obj_theme_presets',
        presentation: p('Theme Presets', 'Named appearance presets scoped to an application'),
        fields: [
            {
                codename: 'application_id',
                physicalColumnName: 'application_id',
                dataType: ComponentDefinitionDataType.REF,
                isRequired: true,
                targetTableCodename: 'applications'
            },
            {
                codename: 'codename',
                physicalColumnName: 'codename',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(64)',
                isRequired: true
            },
            {
                codename: 'name',
                physicalColumnName: 'name',
                dataType: ComponentDefinitionDataType.JSON,
                defaultSqlExpression: `'{}'::jsonb`,
                isRequired: true,
                isDisplayComponent: true
            },
            {
                codename: 'description',
                physicalColumnName: 'description',
                dataType: ComponentDefinitionDataType.JSON,
                defaultSqlExpression: `'{}'::jsonb`
            },
            { codename: 'tokens', physicalColumnName: 'tokens', dataType: ComponentDefinitionDataType.JSON, isRequired: true },
            {
                codename: 'base_preset_id',
                physicalColumnName: 'base_preset_id',
                dataType: ComponentDefinitionDataType.REF,
                targetTableCodename: 'theme_presets'
            },
            {
                codename: 'base_preset_codename',
                physicalColumnName: 'base_preset_codename',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(64)'
            },
            {
                codename: 'schema_version',
                physicalColumnName: 'schema_version',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER',
                defaultSqlExpression: `1`
            }
        ]
    },
    {
        kind: 'relation',
        codename: 'theme_preset_audits',
        tableName: 'rel_theme_preset_audits',
        presentation: p('Theme Preset Audits', 'Append-only audit trail for theme preset lifecycle events'),
        fields: [
            {
                codename: 'application_id',
                physicalColumnName: 'application_id',
                dataType: ComponentDefinitionDataType.REF,
                isRequired: true,
                targetTableCodename: 'applications'
            },
            {
                codename: 'preset_id',
                physicalColumnName: 'preset_id',
                dataType: ComponentDefinitionDataType.REF,
                targetTableCodename: 'theme_presets'
            },
            {
                codename: 'event_type',
                physicalColumnName: 'event_type',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(48)',
                isRequired: true
            },
            {
                codename: 'changed_fields',
                physicalColumnName: 'changed_fields',
                dataType: ComponentDefinitionDataType.JSON,
                defaultSqlExpression: `'[]'::jsonb`
            },
            {
                codename: 'previous_version',
                physicalColumnName: 'previous_version',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER'
            },
            {
                codename: 'new_version',
                physicalColumnName: 'new_version',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER'
            },
            { codename: 'actor', physicalColumnName: 'actor', dataType: ComponentDefinitionDataType.REF }
        ]
    },
    {
        kind: 'object',
        codename: 'runtime_command_outbox',
        tableName: 'obj_runtime_command_outbox',
        presentation: p('Runtime Command Outbox', 'Host-owned durable delivery queue for committed runtime commands'),
        fields: [
            {
                codename: 'operation_id',
                physicalColumnName: 'operation_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'UUID',
                isRequired: true
            },
            {
                codename: 'application_id',
                physicalColumnName: 'application_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'UUID',
                isRequired: true
            },
            {
                codename: 'workspace_id',
                physicalColumnName: 'workspace_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'UUID'
            },
            {
                codename: 'aggregate_type',
                physicalColumnName: 'aggregate_type',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(64)',
                isRequired: true
            },
            {
                codename: 'aggregate_id',
                physicalColumnName: 'aggregate_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(128)',
                isRequired: true
            },
            {
                codename: 'event_type',
                physicalColumnName: 'event_type',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(128)',
                isRequired: true
            },
            {
                codename: 'payload',
                physicalColumnName: 'payload',
                dataType: ComponentDefinitionDataType.JSON,
                isRequired: true,
                defaultSqlExpression: `'{}'::jsonb`,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'status',
                physicalColumnName: 'status',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(16)',
                isRequired: true,
                defaultSqlExpression: `'pending'`,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'attempt_count',
                physicalColumnName: 'attempt_count',
                dataType: ComponentDefinitionDataType.NUMBER,
                physicalDataType: 'INTEGER',
                isRequired: true,
                defaultSqlExpression: '0',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'next_attempt_at',
                physicalColumnName: 'next_attempt_at',
                dataType: ComponentDefinitionDataType.DATE,
                physicalDataType: 'TIMESTAMPTZ',
                isRequired: true,
                defaultSqlExpression: 'now()',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'lease_token',
                physicalColumnName: 'lease_token',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'UUID',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'lease_expires_at',
                physicalColumnName: 'lease_expires_at',
                dataType: ComponentDefinitionDataType.DATE,
                physicalDataType: 'TIMESTAMPTZ',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'last_error_code',
                physicalColumnName: 'last_error_code',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(64)',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'created_at',
                physicalColumnName: 'created_at',
                dataType: ComponentDefinitionDataType.DATE,
                physicalDataType: 'TIMESTAMPTZ',
                isRequired: true,
                defaultSqlExpression: 'now()',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'updated_at',
                physicalColumnName: 'updated_at',
                dataType: ComponentDefinitionDataType.DATE,
                physicalDataType: 'TIMESTAMPTZ',
                isRequired: true,
                defaultSqlExpression: 'now()',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'delivered_at',
                physicalColumnName: 'delivered_at',
                dataType: ComponentDefinitionDataType.DATE,
                physicalDataType: 'TIMESTAMPTZ',
                uiConfig: { readOnly: true }
            }
        ]
    },
    {
        kind: 'object',
        codename: 'runtime_command_receipts',
        tableName: 'obj_runtime_command_receipts',
        presentation: p('Runtime Command Receipts', 'Host-owned idempotency receipts for runtime commands'),
        fields: [
            {
                codename: 'operation_id',
                physicalColumnName: 'operation_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'UUID',
                isRequired: true,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'application_id',
                physicalColumnName: 'application_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'UUID',
                isRequired: true,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'actor_id',
                physicalColumnName: 'actor_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'UUID',
                isRequired: true,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'workspace_id',
                physicalColumnName: 'workspace_id',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'UUID',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'command_name',
                physicalColumnName: 'command_name',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(80)',
                isRequired: true,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'request_fingerprint',
                physicalColumnName: 'request_fingerprint',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(64)',
                isRequired: true,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'status',
                physicalColumnName: 'status',
                dataType: ComponentDefinitionDataType.STRING,
                physicalDataType: 'VARCHAR(16)',
                isRequired: true,
                defaultSqlExpression: `'processing'`,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'result',
                physicalColumnName: 'result',
                dataType: ComponentDefinitionDataType.JSON,
                uiConfig: { readOnly: true }
            },
            {
                codename: 'created_at',
                physicalColumnName: 'created_at',
                dataType: ComponentDefinitionDataType.DATE,
                physicalDataType: 'TIMESTAMPTZ',
                isRequired: true,
                defaultSqlExpression: 'now()',
                uiConfig: { readOnly: true }
            },
            {
                codename: 'completed_at',
                physicalColumnName: 'completed_at',
                dataType: ComponentDefinitionDataType.DATE,
                physicalDataType: 'TIMESTAMPTZ',
                uiConfig: { readOnly: true }
            }
        ]
    }
]

export const applicationsSystemAppDefinition: SystemAppDefinition = {
    manifestVersion: 1,
    key: 'applications',
    displayName: 'Applications',
    ownerPackage: '@universo-react/applications-backend',
    engineVersion: '0.1.0',
    structureVersion: '0.1.0',
    configurationVersion: '0.1.0',
    schemaTarget: {
        kind: 'fixed',
        schemaName: 'applications'
    },
    runtimeCapabilities: {
        supportsPublicationSync: true,
        supportsTemplateVersions: false,
        usesCurrentUiShell: 'universo-template-mui'
    },
    currentStorageModel: 'application_like',
    targetStorageModel: 'application_like',
    currentStructureCapabilities: {
        appCoreTables: true,
        objectTables: true,
        documentTables: false,
        relationTables: true,
        settingsTables: true,
        layoutTables: false,
        widgetTables: false,
        componentValueTables: false
    },
    targetStructureCapabilities: {
        appCoreTables: true,
        objectTables: true,
        documentTables: false,
        relationTables: true,
        settingsTables: true,
        layoutTables: false,
        widgetTables: false,
        componentValueTables: false
    },
    currentBusinessTables: applicationBusinessTables,
    targetBusinessTables: applicationBusinessTables,
    summary: 'Fixed-schema platform definition for the applications system app',
    migrations: [
        {
            kind: 'sql',
            definition: prepareApplicationsSchemaSupportMigrationDefinition,
            bootstrapPhase: 'pre_schema_generation'
        },
        {
            kind: 'sql',
            definition: finalizeApplicationsSchemaSupportMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: addApplicationSettingsMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createGlobalShortLinksMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createGuestSessionIdempotencyMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: bindGlobalShortLinksToAccessLinkIdentityMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createApplicationBotBindingsMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: addApplicationCatalogVisibilityAndMembershipRlsMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createThemePresetsMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createEconomyIdempotencyMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRuntimeCommandOutboxMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: deferRuntimeCommandOutboxWithoutRoomMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRuntimeCommandReceiptsMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRingoProviderMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRuntimeMmoommExplorationJournalMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRingoPolicyAndRetentionMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRingoPrivateSystemEventsMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRuntimeMarketOrdersMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRuntimeOrganizationTreasuryMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createRuntimeMarketBookStateMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        },
        {
            kind: 'sql',
            definition: createSuiteArchiveDataTransferReceiptsMigrationDefinition,
            bootstrapPhase: 'post_schema_generation'
        }
    ],
    repeatableSeeds: []
}
