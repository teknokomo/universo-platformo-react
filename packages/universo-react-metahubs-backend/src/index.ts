// Template seeder and platform bootstrap helpers
export { seedTemplates } from './domains/templates/services/TemplateSeeder'

// Route exports
export { createMetahubsRoutes } from './domains/metahubs/routes/metahubsRoutes'
export { createEntityComponentRoutes } from './domains/entities/metadata/component/routes'
export { createEntityFixedValueRoutes } from './domains/entities/metadata/fixedValue/routes'
export { createEntityRecordRoutes } from './domains/entities/metadata/record/routes'
export { createPublicMetahubsRoutes } from './domains/metahubs/routes/publicMetahubsRoutes'
export { createMetahubMigrationsRoutes } from './domains/metahubs/routes/metahubMigrationsRoutes'
export { createApplicationMigrationsRoutes } from './domains/applications/routes/applicationMigrationsRoutes'
export {
    loadPublishedPublicationRuntimeSource,
    loadSuiteArchiveMetahubAuthoringSnapshot
} from './domains/publications/services/loadPublishedPublicationRuntimeSource'
export { initializeRateLimiters, getRateLimiters, createMetahubsServiceRoutes, createPublicMetahubsServiceRoutes } from './domains/router'
export { createSuiteArchiveMetahubRestoreHost } from './domains/metahubs/services/SuiteArchiveMetahubRestoreHost'
export type {
    SuiteArchiveMetahubRestoreIdMap,
    SuiteArchiveMetahubRestoreResult,
    SuiteArchiveMetahubSnapshotInput,
    SuiteArchiveMetahubSourceTarget
} from './domains/metahubs/services/SuiteArchiveMetahubRestoreHost'
export type {
    PlayCanvasEditorSceneMetadataProjector,
    PlayCanvasRuntimeManifestMetadataNormalizer
} from './domains/playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
export { attachMetahubPlayCanvasEditorFullBootRuntime } from './domains/playcanvas-projects/realtime/playCanvasEditorFullBootRuntime'
export { playCanvasEditorCompatibilityTokenService } from './domains/playcanvas-projects/services/playCanvasEditorCompatibilityTokenService'

// Package catalog exports
export { ingestGitPackage, validateGitPackageRepositoryUrl } from './domains/packages/services/gitPackageIngestion'
export type { GitPackageIngestionInput } from './domains/packages/services/gitPackageIngestion'

// Guard exports
export { ensureMetahubAccess, ensureHubAccess, assertNotOwner } from './domains/shared/guards'
export {
    createPlayCanvasProjectJsonBodyParser,
    createSnapshotImportJsonBodyParser,
    isRouteScopedJsonBodyRequest
} from './domains/shared/routeScopedJsonBodyParsers'

// Platform migration exports
export {
    createMetahubsSchemaMigrationDefinition,
    finalizeMetahubsSchemaSupportMigrationDefinition,
    prepareMetahubsSchemaSupportMigrationDefinition,
    seedBuiltinTemplatesMigration
} from './platform/migrations'
export { metahubsSystemAppDefinition } from './platform/systemAppDefinition'

// DDL exports (runtime schema management)
// Re-export from @universo-react/schema-ddl for convenience
export {
    SchemaGenerator,
    SchemaMigrator,
    MigrationManager,
    getDDLServices,
    ChangeType,
    calculateSchemaDiff,
    generateSchemaName,
    generateTableName,
    generateColumnName
} from './domains/ddl'
export type {
    EntityDefinition,
    Component,
    SchemaGenerationResult,
    SchemaSnapshot,
    MigrationResult,
    MigrationMeta,
    MigrationRecord,
    MigrationChangeRecord,
    RollbackAnalysis,
    SchemaDiff,
    SchemaChange
} from './domains/ddl'
