export {
    createApplicationsSchemaMigrationDefinition,
    prepareApplicationsSchemaSupportMigrationDefinition,
    finalizeApplicationsSchemaSupportMigrationDefinition,
    addApplicationSettingsMigrationDefinition
} from './1800000000000-CreateApplicationsSchema.sql'
export { createGlobalShortLinksMigrationDefinition } from './1800000000290-CreateGlobalShortLinks.sql'
export { createGuestSessionIdempotencyMigrationDefinition } from './1800000000300-CreateGuestSessionIdempotency.sql'
export { bindGlobalShortLinksToAccessLinkIdentityMigrationDefinition } from './1800000000310-BindGlobalShortLinksToAccessLinkIdentity.sql'
export { createApplicationBotBindingsMigrationDefinition } from './1800000000320-CreateApplicationBotBindings.sql'
export { addApplicationCatalogVisibilityAndMembershipRlsMigrationDefinition } from './1800000000340-ApplicationCatalogVisibilityAndMembershipRls.sql'
export { createThemePresetsMigrationDefinition } from './1800000000350-CreateThemePresets.sql'
export { createEconomyIdempotencyMigrationDefinition } from './1800000000370-CreateEconomyIdempotency.sql'
export { createRuntimeCommandOutboxMigrationDefinition } from './1800000000380-CreateRuntimeCommandOutbox.sql'
export { deferRuntimeCommandOutboxWithoutRoomMigrationDefinition } from './1800000000390-DeferRuntimeCommandOutboxWithoutRoom.sql'
export { createRuntimeCommandReceiptsMigrationDefinition } from './1800000000400-CreateRuntimeCommandReceipts.sql'
export { createRingoProviderMigrationDefinition } from './1800000000410-CreateRingoProvider.sql'
export { createRuntimeMmoommExplorationJournalMigrationDefinition } from './1800000000420-CreateRuntimeMmoommExplorationJournal.sql'
export { createRingoPolicyAndRetentionMigrationDefinition } from './1800000000450-RingoPolicyAndRetention.sql'
export { createRingoPrivateSystemEventsMigrationDefinition } from './1800000000460-RingoPrivateSystemEvents.sql'
export { createRuntimeMarketOrdersMigrationDefinition } from './1800000000470-CreateRuntimeMarketOrders.sql'
export { createRuntimeOrganizationTreasuryMigrationDefinition } from './1800000000480-CreateRuntimeOrganizationTreasury.sql'
export { createRuntimeMarketBookStateMigrationDefinition } from './1800000000490-CreateRuntimeMarketBookState.sql'
export { createSuiteArchiveDataTransferReceiptsMigrationDefinition } from './1800000000500-CreateSuiteArchiveDataTransferReceipts.sql'
