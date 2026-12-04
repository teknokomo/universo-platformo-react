/**
 * Declarative definitions for system tables in metahub dynamic schemas.
 *
 * Instead of imperative Knex code, each table is described as a typed data structure.
 * A DDL generator converts these definitions into SQL via Knex schema builder.
 *
 * Shared field sets (_upl_* and _mhb_*) are defined once and applied to all tables.
 */

import { codenamePrimaryTextSql } from '../../shared/codename'

// ─── Column types ────────────────────────────────────────────────────────────

export type SystemColumnType = 'uuid' | 'string' | 'text' | 'integer' | 'boolean' | 'jsonb' | 'timestamptz'

export interface SystemColumnDef {
    name: string
    type: SystemColumnType
    /** String max length (only for 'string' type) */
    length?: number
    nullable?: boolean
    /** Default value expression (Knex-compatible). Use '$uuid_v7' for uuid_generate_v7(). Use '$now' for fn.now(). */
    defaultTo?: string | number | boolean | '$uuid_v7' | '$now'
    primary?: boolean
    index?: boolean
}

export interface SystemForeignKeyDef {
    column: string
    /** Reference table name (without schema prefix — resolved at runtime). */
    referencesTable: string
    referencesColumn: string
    name?: string
    onDelete?: 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION'
}

export interface SystemCompositeForeignKeyDef {
    columns: string[]
    /** Reference table name (without schema prefix — resolved at runtime). */
    referencesTable: string
    referencesColumns: string[]
    name?: string
    onDelete?: 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION'
}

export interface SystemCheckConstraintDef {
    name: string
    /** Static SQL predicate using columns from the containing table. */
    expression: string
}

export interface SystemIndexDef {
    name: string
    /** Column names or raw SQL expressions used in CREATE INDEX. */
    columns: string[]
    unique?: boolean
    /** Previous index names (used to detect explicit index rename migrations). */
    renamedFrom?: string[]
    /** Optional raw WHERE clause for partial indexes. */
    where?: string
    /** Index method (default: btree). */
    method?: 'btree' | 'gin'
}

export interface SystemTableDef {
    name: string
    /** Previous table names (used to detect explicit table rename migrations). */
    renamedFrom?: string[]
    description: string
    /** Own columns (excluding shared _upl_* / _mhb_* fields). */
    columns: SystemColumnDef[]
    foreignKeys?: SystemForeignKeyDef[]
    compositeForeignKeys?: SystemCompositeForeignKeyDef[]
    checkConstraints?: SystemCheckConstraintDef[]
    /** Named indexes (created as raw SQL). */
    indexes?: SystemIndexDef[]
    /** Unique constraints on column groups. */
    uniqueConstraints?: string[][]
}

// ─── Shared system field sets ────────────────────────────────────────────────

/**
 * Platform-level audit fields (_upl_*).
 * Present in every system table.
 */
export const UPL_SYSTEM_FIELDS: SystemColumnDef[] = [
    { name: '_upl_created_at', type: 'timestamptz', nullable: false, defaultTo: '$now' },
    { name: '_upl_created_by', type: 'uuid', nullable: true },
    { name: '_upl_updated_at', type: 'timestamptz', nullable: false, defaultTo: '$now' },
    { name: '_upl_updated_by', type: 'uuid', nullable: true },
    { name: '_upl_version', type: 'integer', nullable: false, defaultTo: 1 },
    { name: '_upl_archived', type: 'boolean', nullable: false, defaultTo: false },
    { name: '_upl_archived_at', type: 'timestamptz', nullable: true },
    { name: '_upl_archived_by', type: 'uuid', nullable: true },
    { name: '_upl_deleted', type: 'boolean', nullable: false, defaultTo: false },
    { name: '_upl_deleted_at', type: 'timestamptz', nullable: true },
    { name: '_upl_deleted_by', type: 'uuid', nullable: true },
    { name: '_upl_purge_after', type: 'timestamptz', nullable: true },
    { name: '_upl_locked', type: 'boolean', nullable: false, defaultTo: false },
    { name: '_upl_locked_at', type: 'timestamptz', nullable: true },
    { name: '_upl_locked_by', type: 'uuid', nullable: true },
    { name: '_upl_locked_reason', type: 'text', nullable: true }
]

/**
 * Metahub-level lifecycle fields (_mhb_*).
 * Present in every system table.
 */
export const MHB_SYSTEM_FIELDS: SystemColumnDef[] = [
    { name: '_mhb_published', type: 'boolean', nullable: false, defaultTo: true },
    { name: '_mhb_published_at', type: 'timestamptz', nullable: true },
    { name: '_mhb_published_by', type: 'uuid', nullable: true },
    { name: '_mhb_archived', type: 'boolean', nullable: false, defaultTo: false },
    { name: '_mhb_archived_at', type: 'timestamptz', nullable: true },
    { name: '_mhb_archived_by', type: 'uuid', nullable: true },
    { name: '_mhb_deleted', type: 'boolean', nullable: false, defaultTo: false },
    { name: '_mhb_deleted_at', type: 'timestamptz', nullable: true },
    { name: '_mhb_deleted_by', type: 'uuid', nullable: true }
]

// ─── System table definitions ────────────────────────────────────────────────

const mhbObjects: SystemTableDef = {
    name: '_mhb_objects',
    description: 'Unified registry for metahub entity instances and metadata-owned objects',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'kind', type: 'string', nullable: false, index: true },
        { name: 'codename', type: 'jsonb', nullable: false },
        { name: 'table_name', type: 'string', nullable: true },
        { name: 'presentation', type: 'jsonb', defaultTo: '{}' },
        { name: 'config', type: 'jsonb', defaultTo: '{}' }
    ],
    indexes: [
        {
            name: 'idx_mhb_objects_kind_codename_active',
            columns: ['kind', codenamePrimaryTextSql('codename')],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_objects_mhb_deleted',
            columns: ['_mhb_deleted_at'],
            where: '_mhb_deleted = true'
        },
        {
            name: 'idx_mhb_objects_upl_deleted',
            columns: ['_upl_deleted_at'],
            where: '_upl_deleted = true'
        }
    ]
}

const mhbComponents: SystemTableDef = {
    name: '_mhb_components',
    description: 'Components for objects',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'object_id', type: 'uuid', nullable: false },
        { name: 'codename', type: 'jsonb', nullable: false },
        { name: 'data_type', type: 'string', nullable: false },
        { name: 'presentation', type: 'jsonb', defaultTo: '{}' },
        { name: 'validation_rules', type: 'jsonb', defaultTo: '{}' },
        { name: 'ui_config', type: 'jsonb', defaultTo: '{}' },
        { name: 'sort_order', type: 'integer', defaultTo: 0 },
        { name: 'is_required', type: 'boolean', defaultTo: false },
        { name: 'is_display_component', type: 'boolean', defaultTo: false },
        { name: 'is_system', type: 'boolean', nullable: false, defaultTo: false },
        { name: 'system_key', type: 'string', nullable: true },
        { name: 'is_system_managed', type: 'boolean', nullable: false, defaultTo: false },
        { name: 'is_system_enabled', type: 'boolean', nullable: false, defaultTo: true },
        { name: 'target_object_id', type: 'uuid', nullable: true },
        { name: 'target_object_kind', type: 'string', length: 64, nullable: true },
        { name: 'parent_component_id', type: 'uuid', nullable: true }
    ],
    foreignKeys: [
        { column: 'object_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'parent_component_id', referencesTable: '_mhb_components', referencesColumn: 'id', onDelete: 'CASCADE' }
    ],
    indexes: [
        { name: 'idx_mhb_components_object_id', columns: ['object_id'] },
        { name: 'idx_mhb_components_target_object_id', columns: ['target_object_id'] },
        { name: 'idx_mhb_components_parent_component_id', columns: ['parent_component_id'] },
        {
            name: 'idx_mhb_components_object_codename_root_active',
            columns: ['object_id', codenamePrimaryTextSql('codename')],
            unique: true,
            where: 'parent_component_id IS NULL AND _upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_components_object_parent_codename_child_active',
            columns: ['object_id', 'parent_component_id', codenamePrimaryTextSql('codename')],
            unique: true,
            where: 'parent_component_id IS NOT NULL AND _upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_components_object_system_key_active',
            columns: ['object_id', 'system_key'],
            unique: true,
            where: 'is_system = true AND system_key IS NOT NULL AND _upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbConstants: SystemTableDef = {
    name: '_mhb_constants',
    description: 'Fixed value definitions for objects with kind=set',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'object_id', type: 'uuid', nullable: false },
        { name: 'codename', type: 'jsonb', nullable: false },
        { name: 'data_type', type: 'string', nullable: false },
        { name: 'presentation', type: 'jsonb', defaultTo: '{}' },
        { name: 'validation_rules', type: 'jsonb', defaultTo: '{}' },
        { name: 'ui_config', type: 'jsonb', defaultTo: '{}' },
        { name: 'value_json', type: 'jsonb', nullable: true },
        { name: 'sort_order', type: 'integer', defaultTo: 0 }
    ],
    foreignKeys: [{ column: 'object_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'CASCADE' }],
    indexes: [
        { name: 'idx_mhb_constants_object_id', columns: ['object_id'] },
        { name: 'idx_mhb_constants_object_sort', columns: ['object_id', 'sort_order'] },
        {
            name: 'idx_mhb_constants_object_codename_active',
            columns: ['object_id', codenamePrimaryTextSql('codename')],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_constants_type_allowed',
            columns: ['data_type']
        }
    ]
}

const mhbComponentsV2: SystemTableDef = {
    ...mhbComponents,
    columns: [...mhbComponents.columns, { name: 'target_constant_id', type: 'uuid', nullable: true }],
    foreignKeys: [
        ...(mhbComponents.foreignKeys ?? []),
        { column: 'target_constant_id', referencesTable: '_mhb_constants', referencesColumn: 'id', onDelete: 'SET NULL' }
    ],
    indexes: [...(mhbComponents.indexes ?? []), { name: 'idx_mhb_components_target_constant_id', columns: ['target_constant_id'] }]
}

const mhbEnumerationValues: SystemTableDef = {
    name: '_mhb_values',
    description: 'Values for objects with kind=enumeration',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'object_id', type: 'uuid', nullable: false },
        { name: 'codename', type: 'jsonb', nullable: false },
        { name: 'presentation', type: 'jsonb', defaultTo: '{}' },
        { name: 'sort_order', type: 'integer', nullable: false, defaultTo: 0 },
        { name: 'is_default', type: 'boolean', nullable: false, defaultTo: false }
    ],
    foreignKeys: [{ column: 'object_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'CASCADE' }],
    indexes: [
        { name: 'idx_mhb_values_object_id', columns: ['object_id'] },
        { name: 'idx_mhb_values_object_sort', columns: ['object_id', 'sort_order'] },
        {
            name: 'idx_mhb_values_object_codename_active',
            columns: ['object_id', codenamePrimaryTextSql('codename')],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_values_default_active',
            columns: ['object_id', 'is_default'],
            where: 'is_default = true AND _upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'uidx_mhb_values_default_active',
            columns: ['object_id'],
            unique: true,
            where: 'is_default = true AND _upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbElements: SystemTableDef = {
    name: '_mhb_elements',
    description: 'Predefined data for objects',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'object_id', type: 'uuid', nullable: false },
        { name: 'data', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'sort_order', type: 'integer', defaultTo: 0 },
        { name: 'owner_id', type: 'uuid', nullable: true }
    ],
    foreignKeys: [{ column: 'object_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'CASCADE' }],
    indexes: [
        { name: 'idx_mhb_elements_object_id', columns: ['object_id'] },
        { name: 'idx_mhb_elements_object_sort', columns: ['object_id', 'sort_order'] },
        {
            name: 'uidx_mhb_elements_object_sort_active',
            columns: ['object_id', 'sort_order'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        { name: 'idx_mhb_elements_owner_id', columns: ['owner_id'] },
        { name: 'idx_mhb_elements_data_gin', columns: ['data'], method: 'gin' },
        {
            name: 'idx_mhb_elements_mhb_deleted',
            columns: ['_mhb_deleted_at'],
            where: '_mhb_deleted = true'
        },
        {
            name: 'idx_mhb_elements_upl_deleted',
            columns: ['_upl_deleted_at'],
            where: '_upl_deleted = true'
        }
    ]
}

const mhbSettings: SystemTableDef = {
    name: '_mhb_settings',
    description: 'Metahub branch settings (key-value pairs)',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'key', type: 'string', length: 100, nullable: false },
        { name: 'value', type: 'jsonb', nullable: false, defaultTo: '{}' }
    ],
    uniqueConstraints: [['key']]
}

const mhbLayouts: SystemTableDef = {
    name: '_mhb_layouts',
    description: 'UI layouts for published Applications',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'scope_entity_id', type: 'uuid', nullable: true },
        { name: 'base_layout_id', type: 'uuid', nullable: true },
        { name: 'template_key', type: 'string', length: 100, nullable: false, defaultTo: 'dashboard' },
        { name: 'name', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'description', type: 'jsonb', nullable: true },
        { name: 'config', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'is_active', type: 'boolean', nullable: false, defaultTo: true },
        { name: 'is_default', type: 'boolean', nullable: false, defaultTo: false },
        { name: 'sort_order', type: 'integer', nullable: false, defaultTo: 0 },
        { name: 'owner_id', type: 'uuid', nullable: true }
    ],
    foreignKeys: [
        { column: 'scope_entity_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'base_layout_id', referencesTable: '_mhb_layouts', referencesColumn: 'id', onDelete: 'RESTRICT' }
    ],
    indexes: [
        { name: 'idx_mhb_layouts_scope_entity_id', columns: ['scope_entity_id'] },
        { name: 'idx_mhb_layouts_base_layout_id', columns: ['base_layout_id'] },
        { name: 'idx_mhb_layouts_template_key', columns: ['template_key'] },
        { name: 'idx_mhb_layouts_is_active', columns: ['is_active'] },
        { name: 'idx_mhb_layouts_is_default', columns: ['is_default'] },
        { name: 'idx_mhb_layouts_sort_order', columns: ['sort_order'] },
        {
            name: 'idx_mhb_layouts_default_active',
            columns: [`COALESCE(scope_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)`],
            unique: true,
            where: 'is_default = true AND _upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbMigrations: SystemTableDef = {
    name: '_mhb_migrations',
    description: 'Metahub structure migration history',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'name', type: 'string', length: 255, nullable: false },
        { name: 'applied_at', type: 'timestamptz', nullable: false, defaultTo: '$now' },
        { name: 'from_version', type: 'integer', nullable: false },
        { name: 'to_version', type: 'integer', nullable: false },
        { name: 'meta', type: 'jsonb', nullable: false, defaultTo: '{}' }
    ],
    indexes: [{ name: 'idx_mhb_migrations_applied_at', columns: ['applied_at'] }],
    uniqueConstraints: [['name']]
}

const mhbWidgets: SystemTableDef = {
    name: '_mhb_widgets',
    description: 'Widget assignments per layout zone (with activation toggle)',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'layout_id', type: 'uuid', nullable: false },
        { name: 'instance_key', type: 'text', nullable: false },
        { name: 'parent_widget_id', type: 'uuid', nullable: true },
        { name: 'slot_key', type: 'text', nullable: true },
        { name: 'zone', type: 'string', length: 20, nullable: false },
        { name: 'widget_key', type: 'string', length: 100, nullable: false },
        { name: 'sort_order', type: 'integer', nullable: false, defaultTo: 1 },
        { name: 'config', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'is_active', type: 'boolean', nullable: false, defaultTo: true }
    ],
    foreignKeys: [
        { column: 'layout_id', referencesTable: '_mhb_layouts', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'parent_widget_id', referencesTable: '_mhb_widgets', referencesColumn: 'id', onDelete: 'CASCADE' }
    ],
    checkConstraints: [
        {
            name: 'chk_mhb_widgets_parent_slot_pair',
            expression: '((parent_widget_id IS NULL AND slot_key IS NULL) OR (parent_widget_id IS NOT NULL AND slot_key IS NOT NULL))'
        },
        {
            name: 'chk_mhb_widgets_parent_not_self',
            expression: 'parent_widget_id IS NULL OR parent_widget_id <> id'
        }
    ],
    indexes: [
        { name: 'idx_mhb_widgets_layout_id', columns: ['layout_id'] },
        {
            name: 'idx_mhb_widgets_layout_zone_sort',
            columns: ['layout_id', 'zone', 'sort_order']
        },
        {
            name: 'idx_mhb_widgets_parent_graph',
            columns: ['layout_id', 'parent_widget_id', 'slot_key', 'sort_order', 'id']
        },
        {
            name: 'idx_mhb_widgets_active_layout_zone_sort',
            columns: ['layout_id', 'zone', 'sort_order'],
            where: 'is_active = true'
        }
    ],
    uniqueConstraints: [['layout_id', 'instance_key']]
}

const mhbLayoutWidgetOverrides: SystemTableDef = {
    name: '_mhb_layout_widget_overrides',
    description: 'Sparse overrides for inherited base-layout widgets in scoped Entity layouts',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'layout_id', type: 'uuid', nullable: false },
        { name: 'base_widget_id', type: 'uuid', nullable: false },
        { name: 'zone', type: 'string', length: 20, nullable: true },
        { name: 'sort_order', type: 'integer', nullable: true },
        { name: 'config', type: 'jsonb', nullable: true },
        { name: 'is_active', type: 'boolean', nullable: true },
        { name: 'is_deleted_override', type: 'boolean', nullable: false, defaultTo: false }
    ],
    foreignKeys: [
        { column: 'layout_id', referencesTable: '_mhb_layouts', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'base_widget_id', referencesTable: '_mhb_widgets', referencesColumn: 'id', onDelete: 'CASCADE' }
    ],
    indexes: [
        { name: 'idx_mhb_layout_widget_overrides_layout_id', columns: ['layout_id'] },
        { name: 'idx_mhb_layout_widget_overrides_base_widget_id', columns: ['base_widget_id'] },
        {
            name: 'idx_mhb_layout_widget_overrides_unique_active',
            columns: ['layout_id', 'base_widget_id'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbSharedEntityOverrides: SystemTableDef = {
    name: '_mhb_shared_entity_overrides',
    description: 'Per-target overrides for shared entity visibility, active state, and ordering',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'entity_kind', type: 'string', length: 64, nullable: false },
        { name: 'shared_entity_id', type: 'uuid', nullable: false },
        { name: 'target_object_id', type: 'uuid', nullable: false },
        { name: 'is_excluded', type: 'boolean', nullable: false, defaultTo: false },
        { name: 'is_active', type: 'boolean', nullable: true },
        { name: 'sort_order', type: 'integer', nullable: true }
    ],
    foreignKeys: [{ column: 'target_object_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'CASCADE' }],
    indexes: [
        { name: 'idx_mhb_shared_entity_overrides_target', columns: ['target_object_id'] },
        { name: 'idx_mhb_shared_entity_overrides_entity', columns: ['entity_kind', 'shared_entity_id'] },
        {
            name: 'idx_mhb_shared_entity_overrides_unique_active',
            columns: ['entity_kind', 'shared_entity_id', 'target_object_id'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const MODULE_SCOPE_NULL_ATTACHMENT_UUID = '00000000-0000-0000-0000-000000000000'

const mhbModulesV2: SystemTableDef = {
    name: '_mhb_modules',
    description: 'Compiled extension modules attached to metahub entities',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'codename', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'presentation', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'attached_to_kind', type: 'string', length: 64, nullable: false },
        { name: 'attached_to_id', type: 'uuid', nullable: true },
        { name: 'module_role', type: 'string', length: 40, nullable: false },
        { name: 'source_kind', type: 'string', length: 40, nullable: false },
        { name: 'sdk_api_version', type: 'string', length: 40, nullable: false },
        { name: 'source_code', type: 'text', nullable: false },
        { name: 'manifest', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'server_bundle', type: 'text', nullable: true },
        { name: 'client_bundle', type: 'text', nullable: true },
        { name: 'checksum', type: 'string', length: 128, nullable: false },
        { name: 'is_active', type: 'boolean', nullable: false, defaultTo: true },
        { name: 'config', type: 'jsonb', nullable: false, defaultTo: '{}' }
    ],
    indexes: [
        { name: 'idx_mhb_modules_attachment', columns: ['attached_to_kind', 'attached_to_id'] },
        { name: 'idx_mhb_modules_module_role', columns: ['module_role'] },
        { name: 'idx_mhb_modules_checksum', columns: ['checksum'] },
        {
            name: 'idx_mhb_modules_codename_active_unique',
            columns: [codenamePrimaryTextSql('codename')],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbModulesV3: SystemTableDef = {
    ...mhbModulesV2,
    indexes: [
        { name: 'idx_mhb_modules_attachment', columns: ['attached_to_kind', 'attached_to_id'] },
        { name: 'idx_mhb_modules_module_role', columns: ['module_role'] },
        { name: 'idx_mhb_modules_checksum', columns: ['checksum'] },
        {
            name: 'idx_mhb_modules_codename_active_unique',
            columns: [
                'attached_to_kind',
                `COALESCE(attached_to_id, '${MODULE_SCOPE_NULL_ATTACHMENT_UUID}'::uuid)`,
                'module_role',
                codenamePrimaryTextSql('codename')
            ],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbModulesV4: SystemTableDef = {
    ...mhbModulesV2,
    columns: [
        ...mhbModulesV2.columns.map((column) => (column.name === 'source_code' ? { ...column, nullable: true } : column)),
        { name: 'storage_mode', type: 'string', length: 20, nullable: false, defaultTo: 'inline' },
        { name: 'source_path', type: 'string', length: 512, nullable: true },
        { name: 'source_checksum', type: 'string', length: 128, nullable: true },
        { name: 'source_last_read_at', type: 'timestamptz', nullable: true },
        { name: 'source_last_compile_at', type: 'timestamptz', nullable: true },
        { name: 'source_last_compile_status', type: 'string', length: 20, nullable: true },
        { name: 'source_last_compile_message_code', type: 'string', length: 128, nullable: true }
    ],
    indexes: [
        { name: 'idx_mhb_modules_attachment', columns: ['attached_to_kind', 'attached_to_id'] },
        { name: 'idx_mhb_modules_module_role', columns: ['module_role'] },
        { name: 'idx_mhb_modules_checksum', columns: ['checksum'] },
        { name: 'idx_mhb_modules_source_path', columns: ['source_path'] },
        {
            name: 'idx_mhb_modules_codename_active_unique',
            columns: [
                'attached_to_kind',
                `COALESCE(attached_to_id, '${MODULE_SCOPE_NULL_ATTACHMENT_UUID}'::uuid)`,
                'module_role',
                codenamePrimaryTextSql('codename')
            ],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_modules_source_path_active_unique',
            columns: ['source_path'],
            unique: true,
            where: "storage_mode = 'file' AND source_path IS NOT NULL AND _upl_deleted = false AND _mhb_deleted = false"
        }
    ]
}

const mhbEntityTypeDefinitions: SystemTableDef = {
    name: '_mhb_entity_type_definitions',
    description: 'Entity-type blueprints stored per metahub branch',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'kind_key', type: 'string', length: 64, nullable: false },
        { name: 'codename', type: 'jsonb', nullable: false },
        { name: 'presentation', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'capabilities', type: 'jsonb', nullable: false },
        { name: 'ui_config', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'config', type: 'jsonb', nullable: false, defaultTo: '{}' }
    ],
    indexes: [
        {
            name: 'idx_mhb_entity_type_definitions_kind_key_active',
            columns: ['kind_key'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_entity_type_definitions_codename_active',
            columns: [`LOWER(${codenamePrimaryTextSql('codename')})`],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbPlayCanvasProjects: SystemTableDef = {
    name: '_mhb_playcanvas_projects',
    description: 'PlayCanvas project authoring records stored in a metahub branch',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'codename', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'display_name', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'description', type: 'jsonb', nullable: true },
        { name: 'package_name', type: 'string', length: 160, nullable: false, defaultTo: '@universo-react/playcanvas-editor-frontend' },
        { name: 'package_version', type: 'string', length: 80, nullable: true },
        { name: 'compatibility_status', type: 'string', length: 40, nullable: false, defaultTo: 'compatible' },
        { name: 'compatibility_notes', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'schema_version', type: 'string', length: 20, nullable: false, defaultTo: '1' },
        { name: 'settings', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'default_scene_id', type: 'uuid', nullable: true },
        { name: 'publication_config', type: 'jsonb', nullable: false, defaultTo: '{}' }
    ],
    indexes: [
        {
            name: 'idx_mhb_playcanvas_projects_codename_active',
            columns: [codenamePrimaryTextSql('codename')],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        { name: 'idx_mhb_playcanvas_projects_package', columns: ['package_name', 'package_version'] },
        { name: 'idx_mhb_playcanvas_projects_compatibility', columns: ['compatibility_status'] }
    ]
}

const mhbPlayCanvasScenes: SystemTableDef = {
    name: '_mhb_playcanvas_scenes',
    description: 'PlayCanvas scene metadata and payload file references',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'project_id', type: 'uuid', nullable: false },
        { name: 'codename', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'display_name', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'payload_schema_version', type: 'string', length: 20, nullable: false, defaultTo: '1' },
        { name: 'payload_file', type: 'jsonb', nullable: true },
        { name: 'payload', type: 'jsonb', nullable: true },
        { name: 'checksum', type: 'string', length: 128, nullable: true },
        { name: 'sort_order', type: 'integer', nullable: false, defaultTo: 0 },
        { name: 'publish', type: 'boolean', nullable: false, defaultTo: true },
        { name: 'status', type: 'string', length: 40, nullable: false, defaultTo: 'ready' }
    ],
    foreignKeys: [{ column: 'project_id', referencesTable: '_mhb_playcanvas_projects', referencesColumn: 'id', onDelete: 'CASCADE' }],
    indexes: [
        { name: 'idx_mhb_playcanvas_scenes_project', columns: ['project_id', 'sort_order'] },
        {
            name: 'idx_mhb_playcanvas_scenes_project_codename_active',
            columns: ['project_id', codenamePrimaryTextSql('codename')],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbPlayCanvasAssets: SystemTableDef = {
    name: '_mhb_playcanvas_assets',
    description: 'PlayCanvas asset metadata and file references',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'project_id', type: 'uuid', nullable: false },
        { name: 'stable_asset_id', type: 'string', length: 160, nullable: false },
        { name: 'asset_type', type: 'string', length: 40, nullable: false },
        { name: 'name', type: 'string', length: 255, nullable: false },
        { name: 'virtual_path', type: 'jsonb', nullable: false, defaultTo: '[]' },
        { name: 'file_ref', type: 'jsonb', nullable: true },
        { name: 'file_hash', type: 'string', length: 128, nullable: true },
        { name: 'mime', type: 'string', length: 160, nullable: true },
        { name: 'size', type: 'integer', nullable: true },
        { name: 'provider', type: 'string', length: 40, nullable: false, defaultTo: 'local' },
        { name: 'metadata', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'publish', type: 'boolean', nullable: false, defaultTo: true },
        { name: 'status', type: 'string', length: 40, nullable: false, defaultTo: 'ready' }
    ],
    foreignKeys: [{ column: 'project_id', referencesTable: '_mhb_playcanvas_projects', referencesColumn: 'id', onDelete: 'CASCADE' }],
    indexes: [
        { name: 'idx_mhb_playcanvas_assets_project', columns: ['project_id'] },
        { name: 'idx_mhb_playcanvas_assets_type', columns: ['asset_type'] },
        { name: 'idx_mhb_playcanvas_assets_file_hash', columns: ['file_hash'] },
        {
            name: 'idx_mhb_playcanvas_assets_stable_active',
            columns: ['project_id', 'stable_asset_id'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_playcanvas_assets_virtual_path_active',
            columns: ['project_id', '(virtual_path::text)'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbPlayCanvasScriptAssets: SystemTableDef = {
    name: '_mhb_playcanvas_script_assets',
    description: 'PlayCanvas script asset metadata mapped to Platformo modules',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'asset_id', type: 'uuid', nullable: false },
        { name: 'module_id', type: 'uuid', nullable: true },
        { name: 'module_codename', type: 'string', length: 160, nullable: true },
        { name: 'module_source_path', type: 'string', length: 512, nullable: true },
        { name: 'script_name', type: 'string', length: 160, nullable: false },
        { name: 'script_kind', type: 'string', length: 20, nullable: false, defaultTo: 'esm' },
        { name: 'parsed_attributes', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'parse_status', type: 'string', length: 40, nullable: false, defaultTo: 'ready' },
        { name: 'parse_diagnostics', type: 'jsonb', nullable: true }
    ],
    foreignKeys: [
        { column: 'asset_id', referencesTable: '_mhb_playcanvas_assets', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'module_id', referencesTable: '_mhb_modules', referencesColumn: 'id', onDelete: 'SET NULL' }
    ],
    indexes: [
        { name: 'idx_mhb_playcanvas_script_assets_asset', columns: ['asset_id'] },
        { name: 'idx_mhb_playcanvas_script_assets_module', columns: ['module_id'] },
        {
            name: 'idx_mhb_playcanvas_script_assets_name_active',
            columns: ['asset_id', 'script_name'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbPlayCanvasSceneScriptBindings: SystemTableDef = {
    name: '_mhb_playcanvas_scene_script_bindings',
    description: 'Per-scene PlayCanvas script component values',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'scene_id', type: 'uuid', nullable: false },
        { name: 'scene_entity_stable_id', type: 'string', length: 160, nullable: false },
        { name: 'script_asset_id', type: 'uuid', nullable: false },
        { name: 'script_name', type: 'string', length: 160, nullable: false },
        { name: 'attribute_values', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'binding_schema_version', type: 'string', length: 20, nullable: false, defaultTo: '1' },
        { name: 'platformo_entity_id', type: 'uuid', nullable: true },
        { name: 'sort_order', type: 'integer', nullable: false, defaultTo: 0 },
        { name: 'enabled', type: 'boolean', nullable: false, defaultTo: true }
    ],
    foreignKeys: [
        { column: 'scene_id', referencesTable: '_mhb_playcanvas_scenes', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'script_asset_id', referencesTable: '_mhb_playcanvas_script_assets', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'platformo_entity_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'SET NULL' }
    ],
    indexes: [
        { name: 'idx_mhb_playcanvas_scene_bindings_scene', columns: ['scene_id', 'sort_order'] },
        { name: 'idx_mhb_playcanvas_scene_bindings_script', columns: ['script_asset_id'] },
        {
            name: 'idx_mhb_playcanvas_scene_binding_script_active',
            columns: ['scene_id', 'script_asset_id'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbPlayCanvasGeneratedArtifacts: SystemTableDef = {
    name: '_mhb_playcanvas_generated_artifacts',
    description: 'Generated PlayCanvas Editor-consumable script artifacts',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'script_asset_id', type: 'uuid', nullable: false },
        { name: 'source_module_id', type: 'uuid', nullable: true },
        { name: 'source_module_codename', type: 'string', length: 160, nullable: true },
        { name: 'source_module_path', type: 'string', length: 512, nullable: true },
        { name: 'source_checksum', type: 'string', length: 128, nullable: true },
        { name: 'output_file', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'output_path', type: 'string', length: 512, nullable: false },
        { name: 'output_checksum', type: 'string', length: 128, nullable: true },
        { name: 'output_mime', type: 'string', length: 160, nullable: true },
        { name: 'script_name', type: 'string', length: 160, nullable: false },
        { name: 'module_export_name', type: 'string', length: 160, nullable: true },
        { name: 'script_kind', type: 'string', length: 20, nullable: false, defaultTo: 'esm' },
        { name: 'parse_status', type: 'string', length: 40, nullable: false, defaultTo: 'ready' },
        { name: 'generated_at', type: 'timestamptz', nullable: true },
        { name: 'parsed_at', type: 'timestamptz', nullable: true }
    ],
    foreignKeys: [
        { column: 'script_asset_id', referencesTable: '_mhb_playcanvas_script_assets', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'source_module_id', referencesTable: '_mhb_modules', referencesColumn: 'id', onDelete: 'SET NULL' }
    ],
    indexes: [
        { name: 'idx_mhb_playcanvas_artifacts_script_asset', columns: ['script_asset_id'] },
        { name: 'idx_mhb_playcanvas_artifacts_source_module', columns: ['source_module_id'] },
        { name: 'idx_mhb_playcanvas_artifacts_output_checksum', columns: ['output_checksum'] }
    ]
}

const mhbPlayCanvasSourceFiles: SystemTableDef = {
    name: '_mhb_playcanvas_sourcefiles',
    description: 'PlayCanvas Editor sourcefile metadata and file references',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'project_id', type: 'uuid', nullable: false },
        { name: 'stable_sourcefile_id', type: 'string', length: 160, nullable: false },
        { name: 'name', type: 'string', length: 255, nullable: false },
        { name: 'virtual_path', type: 'jsonb', nullable: false, defaultTo: '[]' },
        { name: 'file_ref', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'file_path', type: 'string', length: 512, nullable: false },
        { name: 'file_hash', type: 'string', length: 128, nullable: true },
        { name: 'file_mime', type: 'string', length: 160, nullable: true },
        { name: 'file_size', type: 'integer', nullable: true },
        { name: 'script_kind', type: 'string', length: 20, nullable: false, defaultTo: 'esm' },
        { name: 'parsed_attributes', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'parse_status', type: 'string', length: 40, nullable: false, defaultTo: 'ready' },
        { name: 'parse_diagnostics', type: 'jsonb', nullable: true },
        { name: 'publish', type: 'boolean', nullable: false, defaultTo: true },
        { name: 'status', type: 'string', length: 40, nullable: false, defaultTo: 'ready' }
    ],
    foreignKeys: [{ column: 'project_id', referencesTable: '_mhb_playcanvas_projects', referencesColumn: 'id', onDelete: 'CASCADE' }],
    indexes: [
        { name: 'idx_mhb_playcanvas_sourcefiles_project', columns: ['project_id'] },
        { name: 'idx_mhb_playcanvas_sourcefiles_file_hash', columns: ['file_hash'] },
        {
            name: 'idx_mhb_playcanvas_sourcefiles_stable_active',
            columns: ['project_id', 'stable_sourcefile_id'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        },
        {
            name: 'idx_mhb_playcanvas_sourcefiles_path_active',
            columns: ['project_id', 'file_path'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbPlayCanvasPackageCompatibility: SystemTableDef = {
    name: '_mhb_playcanvas_package_compatibility',
    description: 'Compatibility checks and migrations for PlayCanvas project package versions',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'project_id', type: 'uuid', nullable: false },
        { name: 'package_name', type: 'string', length: 160, nullable: false },
        { name: 'package_version', type: 'string', length: 80, nullable: true },
        { name: 'storage_schema_version', type: 'string', length: 20, nullable: false, defaultTo: '1' },
        { name: 'compatibility_status', type: 'string', length: 40, nullable: false },
        { name: 'migration_id', type: 'string', length: 160, nullable: true },
        { name: 'migration_diagnostics', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'checked_at', type: 'timestamptz', nullable: true },
        { name: 'migrated_at', type: 'timestamptz', nullable: true }
    ],
    foreignKeys: [{ column: 'project_id', referencesTable: '_mhb_playcanvas_projects', referencesColumn: 'id', onDelete: 'CASCADE' }],
    indexes: [
        { name: 'idx_mhb_playcanvas_compat_project', columns: ['project_id'] },
        { name: 'idx_mhb_playcanvas_compat_status', columns: ['compatibility_status'] }
    ]
}

const mhbPlayCanvasPublicationManifests: SystemTableDef = {
    name: '_mhb_playcanvas_publication_manifests',
    description: 'Normalized PlayCanvas runtime manifests prepared during metahub publication',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'project_id', type: 'uuid', nullable: false },
        { name: 'selected_scene_id', type: 'uuid', nullable: true },
        { name: 'manifest_schema_version', type: 'string', length: 20, nullable: false, defaultTo: '1' },
        { name: 'runtime_manifest', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'manifest_checksum', type: 'string', length: 128, nullable: false },
        { name: 'source_project_checksum', type: 'string', length: 128, nullable: true },
        { name: 'published', type: 'boolean', nullable: false, defaultTo: false }
    ],
    foreignKeys: [
        { column: 'project_id', referencesTable: '_mhb_playcanvas_projects', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'selected_scene_id', referencesTable: '_mhb_playcanvas_scenes', referencesColumn: 'id', onDelete: 'SET NULL' }
    ],
    indexes: [
        { name: 'idx_mhb_playcanvas_publication_project', columns: ['project_id'] },
        { name: 'idx_mhb_playcanvas_publication_checksum', columns: ['manifest_checksum'] }
    ]
}

const mhbActions: SystemTableDef = {
    name: '_mhb_actions',
    description: 'Executable actions attached to design-time metahub objects',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'object_id', type: 'uuid', nullable: false },
        { name: 'codename', type: 'jsonb', nullable: false },
        { name: 'presentation', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'action_type', type: 'string', length: 32, nullable: false },
        { name: 'module_id', type: 'uuid', nullable: true },
        { name: 'config', type: 'jsonb', nullable: false, defaultTo: '{}' },
        { name: 'sort_order', type: 'integer', nullable: false, defaultTo: 0 }
    ],
    foreignKeys: [
        { column: 'object_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'module_id', referencesTable: '_mhb_modules', referencesColumn: 'id', onDelete: 'SET NULL' }
    ],
    indexes: [
        { name: 'idx_mhb_actions_object_id', columns: ['object_id'] },
        { name: 'idx_mhb_actions_module_id', columns: ['module_id'] },
        { name: 'idx_mhb_actions_object_sort', columns: ['object_id', 'sort_order'] },
        {
            name: 'idx_mhb_actions_object_codename_active',
            columns: ['object_id', codenamePrimaryTextSql('codename')],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

const mhbEventBindings: SystemTableDef = {
    name: '_mhb_event_bindings',
    description: 'Lifecycle event bindings that connect object events to actions',
    columns: [
        { name: 'id', type: 'uuid', primary: true, defaultTo: '$uuid_v7' },
        { name: 'object_id', type: 'uuid', nullable: false },
        { name: 'event_name', type: 'string', length: 64, nullable: false },
        { name: 'action_id', type: 'uuid', nullable: false },
        { name: 'priority', type: 'integer', nullable: false, defaultTo: 0 },
        { name: 'is_active', type: 'boolean', nullable: false, defaultTo: true },
        { name: 'config', type: 'jsonb', nullable: false, defaultTo: '{}' }
    ],
    foreignKeys: [
        { column: 'object_id', referencesTable: '_mhb_objects', referencesColumn: 'id', onDelete: 'CASCADE' },
        { column: 'action_id', referencesTable: '_mhb_actions', referencesColumn: 'id', onDelete: 'CASCADE' }
    ],
    indexes: [
        { name: 'idx_mhb_event_bindings_action_id', columns: ['action_id'] },
        { name: 'idx_mhb_event_bindings_object_event', columns: ['object_id', 'event_name'] },
        {
            name: 'idx_mhb_event_bindings_unique_active',
            columns: ['object_id', 'event_name', 'action_id'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        }
    ]
}

// ─── Version registry ────────────────────────────────────────────────────────

/**
 * System tables with JSONB codename columns and full feature set.
 */
export const SYSTEM_TABLES_V1: SystemTableDef[] = [
    mhbObjects,
    mhbConstants,
    mhbComponentsV2,
    mhbEnumerationValues,
    mhbElements,
    mhbSettings,
    mhbLayouts,
    mhbWidgets,
    mhbLayoutWidgetOverrides,
    mhbSharedEntityOverrides,
    mhbMigrations
]

export const SYSTEM_TABLES_V2: SystemTableDef[] = [...SYSTEM_TABLES_V1, mhbModulesV2]
export const SYSTEM_TABLES_V3: SystemTableDef[] = [...SYSTEM_TABLES_V1, mhbModulesV3]
export const SYSTEM_TABLES_V4: SystemTableDef[] = [
    ...SYSTEM_TABLES_V1,
    mhbModulesV4,
    mhbEntityTypeDefinitions,
    mhbActions,
    mhbEventBindings
]
export const SYSTEM_TABLES_V5: SystemTableDef[] = [
    ...SYSTEM_TABLES_V4,
    mhbPlayCanvasProjects,
    mhbPlayCanvasScenes,
    mhbPlayCanvasAssets,
    mhbPlayCanvasScriptAssets,
    mhbPlayCanvasSceneScriptBindings,
    mhbPlayCanvasGeneratedArtifacts,
    mhbPlayCanvasSourceFiles,
    mhbPlayCanvasPackageCompatibility,
    mhbPlayCanvasPublicationManifests
]
export const SYSTEM_TABLES: SystemTableDef[] = SYSTEM_TABLES_V5
export const ADDITIVE_CURRENT_BASELINE_TABLE_NAMES = ['_mhb_playcanvas_sourcefiles'] as const

export const findSystemTableDefinition = (tableName: string): SystemTableDef | undefined =>
    SYSTEM_TABLES.find((table) => table.name === tableName)

/**
 * Maps a structure version number to its table definitions.
 * Single-version registry — this test-stage project recreates databases from
 * scratch, so all current system tables are part of baseline structure v1.
 */
export const SYSTEM_TABLE_VERSIONS: ReadonlyMap<number, readonly SystemTableDef[]> = new Map([[1, SYSTEM_TABLES]])

export interface SystemStructureSnapshotTable {
    name: string
    columns: SystemColumnDef[]
    indexes: SystemIndexDef[]
    foreignKeys: SystemForeignKeyDef[]
    compositeForeignKeys: SystemCompositeForeignKeyDef[]
    checkConstraints: SystemCheckConstraintDef[]
    uniqueConstraints: string[][]
}

export interface SystemStructureSnapshot {
    version: number
    tables: SystemStructureSnapshotTable[]
}

const cloneColumn = (column: SystemColumnDef): SystemColumnDef => ({ ...column })
const cloneIndex = (index: SystemIndexDef): SystemIndexDef => ({ ...index, columns: [...index.columns] })
const cloneCheckConstraint = (check: SystemCheckConstraintDef): SystemCheckConstraintDef => ({ ...check })
const cloneForeignKey = (foreignKey: SystemForeignKeyDef): SystemForeignKeyDef => ({ ...foreignKey })
const cloneCompositeForeignKey = (foreignKey: SystemCompositeForeignKeyDef): SystemCompositeForeignKeyDef => ({
    ...foreignKey,
    columns: [...foreignKey.columns],
    referencesColumns: [...foreignKey.referencesColumns]
})

/**
 * Builds a JSON-safe structure snapshot from declarative system table definitions.
 * Returns null if the structure version is unknown.
 */
export function buildSystemStructureSnapshot(version: number): SystemStructureSnapshot | null {
    const definitions = SYSTEM_TABLE_VERSIONS.get(version)
    if (!definitions) return null

    return {
        version,
        tables: definitions.map((table) => ({
            name: table.name,
            columns: table.columns.map(cloneColumn),
            indexes: (table.indexes ?? []).map(cloneIndex),
            foreignKeys: (table.foreignKeys ?? []).map(cloneForeignKey),
            compositeForeignKeys: (table.compositeForeignKeys ?? []).map(cloneCompositeForeignKey),
            checkConstraints: (table.checkConstraints ?? []).map(cloneCheckConstraint),
            uniqueConstraints: (table.uniqueConstraints ?? []).map((constraint) => [...constraint])
        }))
    }
}

// ─── Shared column builder ───────────────────────────────────────────────────

/**
 * Builds a raw CREATE INDEX SQL statement from a SystemIndexDef.
 * Shared helper used by both SystemTableDDLGenerator and SystemTableMigrator.
 *
 * @param schemaName - Target schema
 * @param tableName  - Table to index
 * @param idx        - Index definition
 * @returns Complete SQL string ready for knex.raw()
 */
export function buildIndexSQL(schemaName: string, tableName: string, idx: SystemIndexDef): string {
    const qualifiedTable = `"${schemaName}"."${tableName}"`
    const colExpr = idx.columns.map((column) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(column) ? `"${column}"` : column)).join(', ')
    const uniqueStr = idx.unique ? 'UNIQUE ' : ''
    const methodStr = idx.method === 'gin' ? ' USING GIN' : ''
    const whereStr = idx.where ? ` WHERE ${idx.where}` : ''

    return `CREATE ${uniqueStr}INDEX IF NOT EXISTS "${idx.name}" ON ${qualifiedTable}${methodStr}(${colExpr})${whereStr}`
}

/**
 * Builds a Knex column from a SystemColumnDef on a table builder.
 *
 * @param t - Knex table builder (CreateTableBuilder or AlterTableBuilder)
 * @param col - Column definition
 * @param knex - Knex instance (for raw defaults)
 * @param forceNullable - If true, always makes the column nullable (used for ALTER TABLE migrations)
 */
export function buildColumnOnTable(
    t: import('knex').Knex.CreateTableBuilder,
    col: SystemColumnDef,
    knex: import('knex').Knex,
    forceNullable?: boolean
): void {
    let chain: import('knex').Knex.ColumnBuilder

    switch (col.type) {
        case 'uuid':
            chain = t.uuid(col.name)
            break
        case 'string':
            chain = col.length ? t.string(col.name, col.length) : t.string(col.name)
            break
        case 'text':
            chain = t.text(col.name)
            break
        case 'integer':
            chain = t.integer(col.name)
            break
        case 'boolean':
            chain = t.boolean(col.name)
            break
        case 'jsonb':
            chain = t.jsonb(col.name)
            break
        case 'timestamptz':
            chain = t.timestamp(col.name, { useTz: true })
            break
        default:
            throw new Error(`Unsupported column type: ${col.type as string}`)
    }

    if (col.primary && !forceNullable) {
        chain = chain.primary()
    }

    if (forceNullable) {
        chain = chain.nullable()
    } else if (col.nullable === false) {
        chain = chain.notNullable()
    } else if (col.nullable === true) {
        chain = chain.nullable()
    }

    if (col.defaultTo !== undefined) {
        if (col.defaultTo === '$uuid_v7') {
            chain.defaultTo(knex.raw('public.uuid_generate_v7()'))
        } else if (col.defaultTo === '$now') {
            chain.defaultTo(knex.fn.now())
        } else {
            chain.defaultTo(col.defaultTo as import('knex').Knex.Value)
        }
    }
}
