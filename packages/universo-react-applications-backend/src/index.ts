// Contracts
export { ApplicationSchemaStatus } from './persistence/contracts'

// Route exports
export { createApplicationsRoutes } from './routes/applicationsRoutes'
export { createApplicationAliasesRoutes } from './routes/applicationAliasesRoutes'
export { createConnectorsRoutes } from './routes/connectorsRoutes'
export { createApplicationSyncRoutes } from './routes/applicationSyncRoutes'
export { createPublicApplicationRuntimeRoutes } from './routes/publicApplicationRuntimeRoutes'
export { createGlobalShortLinksRoutes } from './routes/globalShortLinksRoutes'
export { globalShortLinkResolveResponseSchema, type GlobalShortLinkResolveResponse } from '@universo-react/types'
export { runPublishedApplicationRuntimeSync, seedPredefinedElements } from './routes/applicationSyncRoutes'
export { initializeRateLimiters, getRateLimiters, createApplicationsServiceRoutes } from './routes/index'
export { runGuestSessionIdempotencyCleanup, startGuestSessionIdempotencyCleanup } from './services/guestSessionIdempotencyMaintenance'
export type { GuestSessionIdempotencyCleanupHandle } from './services/guestSessionIdempotencyMaintenance'
export { runEconomyIdempotencyCleanup, startEconomyIdempotencyCleanup } from './services/economyIdempotencyMaintenance'
export type { EconomyIdempotencyCleanupHandle } from './services/economyIdempotencyMaintenance'
export { attachApplicationsRealtimeRuntime } from './realtime/applicationsRealtimeRuntime'
export type { ApplicationsRealtimeRuntimeHandle, ApplicationsRealtimeRuntimeUpgradeOptions } from './realtime/applicationsRealtimeRuntime'
export {
    MAX_MATCHMAKE_BODY_BYTES,
    createSharedServerMatchmakingOriginMiddleware,
    isRealtimeMatchmakingBearerRequest,
    isRealtimeMatchmakingRequestPath
} from './realtime/realtimeMatchmaking'
export { ProductRuntimeAdapterError, ProductRuntimeAdapterRegistry } from './realtime/productRuntimeAdapterRegistry'
export type {
    ProductRuntimeAdapter,
    ProductRuntimeAdapterManifest,
    ProductRuntimeBrowserAdapterArtifact,
    ResolvedProductRuntimeScene,
    PlayCanvasRuntimeRoomCapabilities,
    PlayCanvasRuntimeRoomClient,
    PlayCanvasRuntimeRoomContext,
    PlayCanvasRuntimeRoomPolicy,
    PlayCanvasRuntimeRoomPolicyFactory,
    PlayCanvasRuntimeSceneConfig,
    PlayCanvasVector3Like
} from './realtime/productRuntimeAdapterRegistry'
export { computeProductRuntimeArtifactIntegrity, verifyProductRuntimeArtifact } from './realtime/productRuntimeArtifactIntegrity'
export type { VerifiedProductRuntimeArtifact } from './realtime/productRuntimeArtifactIntegrity'
export { loadProductRuntimeAdapter, readProductRuntimeAdapterEnvironment } from './realtime/productRuntimeAdapterLoader'
export type {
    LoadProductRuntimeAdapterOptions,
    ProductRuntimeAdapterEnvironment,
    ProductRuntimeAdapterSource
} from './realtime/productRuntimeAdapterLoader'

// Guard exports
export { ensureApplicationAccess, ensureConnectorAccess, assertNotOwner } from './routes/guards'
export type { ApplicationRole } from './routes/guards'

// Platform migration exports
export {
    createApplicationsSchemaMigrationDefinition,
    prepareApplicationsSchemaSupportMigrationDefinition,
    finalizeApplicationsSchemaSupportMigrationDefinition,
    addApplicationSettingsMigrationDefinition
} from './platform/migrations'
export { applicationsSystemAppDefinition } from './platform/systemAppDefinition'

// Service exports
export { createLoadPublishedApplicationSyncContext } from './services'
export type {
    LoadPublishedApplicationSyncContext,
    LoadPublishedPublicationRuntimeSource,
    LoadSuiteArchiveMetahubAuthoringSnapshot,
    PublishedApplicationSnapshot,
    PublishedApplicationRuntimeSource,
    PublishedApplicationSyncContext
} from './services'
