export {
    createMetahubsSchemaMigrationDefinition,
    finalizeMetahubsSchemaSupportMigrationDefinition,
    prepareMetahubsSchemaSupportMigrationDefinition
} from './1766351182000-CreateMetahubsSchema.sql'
export { seedBuiltinTemplatesMigration } from './1800000000200-SeedBuiltinTemplates'
export { seedBuiltinPackagesMigration } from './1800000000260-SeedBuiltinPackages'
export { addPackageAuthoringSettingsMigration } from './1800000000270-AddPackageAuthoringSettings'
export { createPlayCanvasEditorDocumentBackupsMigration } from './1800000000280-CreatePlayCanvasEditorDocumentBackups'
export { createThemePresetsMigrationDefinition } from './1800000000360-CreateThemePresets.sql'
export { createMetahubSourceDependenciesMigrationDefinition } from './1800000000430-CreateMetahubSourceDependencies.sql'
export { createMetahubPublicationForkOriginsMigrationDefinition } from './1800000000440-CreateMetahubPublicationForkOrigins.sql'
