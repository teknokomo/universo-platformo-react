// Browser-friendly entrypoint for @universo-react/utils
// Exposes the same public surface as the Node build while stubbing Node-only helpers.

export * as validation from './validation'
export * as delta from './delta'
export * as serialization from './serialization'
export * as math from './math'
export * as updl from './updl'
export * as publish from './publish'
export * as env from './env/index.browser'
export * as uuid from './uuid'
export * as localizedContent from './vlc'
export * as routes from './routes'
export { UPDLProcessor } from './updl/UPDLProcessor'
export {
    getApiBaseURL,
    getUIBaseURL,
    getEnv,
    isDevelopment,
    isProduction,
    parsePositiveInt,
    parseNonNegativeInt
} from './env/index.browser'

// Date formatting utilities (UI-only)
export { formatDate, formatRange } from './ui-utils/formatDate'
export { isSemanticLongTextRuntimeField, type RuntimeFieldSemanticInput } from './ui-utils/fieldSemantics'
export { isRuntimeSensitiveFieldName, isRuntimeTechnicalFieldName } from './ui-utils/runtimeFieldVisibility'
export {
    buildTabularSiblingRowOptions,
    hasTabularRowOrderingField,
    isSafeTabularSiblingLabel,
    normalizeTabularSiblingRowOrder,
    readTabularRowOrderingConfig,
    readTabularSiblingSelectConfig,
    resolveTabularSiblingFieldValue,
    sortTabularSiblingRows,
    type TabularRowOrderingConfig,
    type TabularSiblingField,
    type TabularSiblingRowOption,
    type TabularSiblingRowSource,
    type TabularSiblingSelectConfig
} from './ui-utils/tabularSiblingRows'

// API error handling utilities
export * as api from './api/error-handlers'
export * from './api/error-handlers'
export { extractPaginationMeta, type PaginationMeta as UtilsPaginationMeta } from './api/pagination'
export { fetchAllPaginatedItems, type FetchPageFn, type FetchAllPaginatedOptions } from './api/fetchAllPaginatedItems'
export { SAFE_MENU_HREF_RE, isSafeMenuHref, sanitizeMenuHref } from './validation/menuHref'

// Public routes utilities
export {
    API_WHITELIST_URLS,
    API_WHITELIST_PATH_PATTERNS,
    PUBLIC_UI_ROUTES,
    isPublicRoute,
    isWhitelistedApiPath,
    isPlayCanvasEditorCompatibilityApiPath,
    type ApiWhitelistUrl,
    type ApiWhitelistPathPattern,
    type PublicUiRoute
} from './routes'

// Localized Content utilities
export {
    createLocalizedContent,
    createCodenameVLC,
    updateLocalizedContentLocale,
    resolveLocalizedContent,
    getLocalizedContentLocales,
    filterLocalizedContent,
    isLocalizedContent,
    buildVLC,
    ensureVLC,
    ensureCodenameVLC,
    getVLCString,
    getVLCPrimaryString,
    getCodenamePrimary,
    getVLCStringWithFallback,
    getSimpleLocalizedValue,
    normalizeLocale,
    toLocalizedStringMap
} from './vlc'

// Number validation utilities for precision/scale constraints
export {
    normalizeApplicationCopyOptions,
    normalizeComponentCopyOptions,
    normalizeBranchCopyOptions,
    normalizeRecordCopyOptions,
    normalizeTreeEntityCopyOptions,
    normalizeObjectCollectionCopyOptions,
    normalizeValueGroupCopyOptions,
    normalizeOptionListCopyOptions,
    normalizeLayoutCopyOptions,
    normalizeFixedValueCopyOptions
} from './validation/copyOptions'

export {
    extractObjectCollectionLayoutBehaviorConfig,
    normalizeObjectCollectionRuntimeViewConfig,
    resolveObjectCollectionLayoutBehaviorConfig,
    sanitizeObjectCollectionRuntimeViewConfig,
    setObjectCollectionLayoutBehaviorConfig
} from './validation/objectCollectionRuntimeConfig'
export { normalizeDashboardLayoutConfig, normalizeDashboardSideMenuConfig } from './validation/dashboardLayout'
export {
    uuidV7Schema,
    normalizeRuntimeLayoutTarget,
    normalizeRuntimeTarget,
    parseRuntimeTarget,
    canonicalRuntimeTargetIdentity,
    canonicalRuntimeTargetKey,
    type NormalizedRuntimeLayoutTarget,
    type RuntimeLayoutTargetInput,
    type RuntimeLayoutTargetKind
} from './validation/identity'
export {
    parseMessengerBotUsername,
    type MessengerBotPlatform,
    type MessengerBotUsernameFailureReason,
    type MessengerBotUsernameValidation
} from './validation/messengerBotUsername'
export {
    normalizeMarketingAction,
    parseMarketingActionHref,
    normalizeMarketingLocalizedText,
    normalizeMarketingMedia,
    normalizeMarketingPageConfig,
    normalizeMarketingPageData,
    resolveMarketingLocalizedText,
    toMarketingActionHref,
    toMarketingActionLinkAttributes,
    type MarketingActionLinkAttributes
} from './validation/marketingPage'

export {
    validateMarketingSnapshotLayouts,
    validateMarketingSnapshotTransportLayouts,
    validateSnapshotLayoutNeutralMetadata,
    validateSnapshotLayoutIdentities,
    SnapshotLayoutValidationError,
    MarketingSnapshotValidationError,
    type MarketingSnapshotLike,
    type MarketingSnapshotEntityLike,
    type MarketingSnapshotLayoutLike,
    type MarketingSnapshotWidgetLike,
    type MarketingSnapshotOverrideLike
} from './validation/marketingSnapshot'

export {
    validateNumber,
    validateNumberOrThrow,
    getMaxValueForPrecision,
    toNumberRules,
    NUMBER_DEFAULTS,
    type NumberValidationResult,
    type NumberValidationRules
} from './validation/numberValidation'

// Table constraint text builder
export {
    buildTableConstraintText,
    type TranslateFn,
    type TableConstraintParams,
    type TableConstraintResult
} from './validation/tableConstraints'

// Object system field helpers (browser-safe)
export {
    getObjectSystemComponents,
    getObjectSystemComponent,
    getObjectSystemComponentSeedInputs,
    buildObjectSystemComponentSeedRecord,
    getObjectSystemComponentSeedRecords,
    getReservedObjectSystemFieldCodenames,
    getDefaultObjectSystemFieldStates,
    validateObjectSystemFieldToggleSet,
    deriveApplicationLifecycleContract,
    derivePlatformSystemFieldsContract,
    normalizeApplicationLifecycleContract,
    resolveApplicationLifecycleContractFromConfig,
    resolvePlatformSystemFieldsContractFromConfig
} from './database/objectSystemFields'
export type {
    ObjectSystemFieldToggleValidationResult,
    ObjectSystemComponentSeedInput,
    ObjectSystemComponentSeedRecord,
    PlatformSystemFieldFamilyContract,
    PlatformSystemFieldsContract
} from './database/objectSystemFields'

// Optimistic locking error utilities
export { OptimisticLockError, type ConflictInfo } from './errors/OptimisticLockError'
export { isOptimisticLockConflict, extractConflictInfo, hasAxiosResponse } from './errors/conflictDetection'

// UUID utilities (browser-safe)
export { generateUuidV7, isValidUuid, isUuidV7 } from './uuid'

// Explicit imports to avoid pulling in Node "net" dependency when bundling for the browser.
import { createTimeSyncEstimator } from './net/timeSync'
import { updateSeqState, reconcileAck } from './net/sequencing'

// Provide a no-op stub for ensurePortAvailable so that consumers receive a clear runtime error
// if they accidentally call it in browser environments. We intentionally avoid importing the
// Node-based implementation to keep the bundle tree-shakeable and free of Node built-ins.
async function ensurePortAvailable(): Promise<never> {
    throw new Error('ensurePortAvailable is not available in browser environments')
}

export const net = {
    createTimeSyncEstimator,
    updateSeqState,
    reconcileAck,
    ensurePortAvailable
}

export { createTimeSyncEstimator, updateSeqState, reconcileAck }

// Optimistic update utilities (pure TypeScript, no React deps)
export {
    isPendingEntity,
    getPendingAction,
    isPendingInteractionBlocked,
    shouldShowPendingFeedback,
    makePendingMarkers,
    revealPendingFeedback,
    getNextOptimisticSortOrder,
    stripPendingMarkers
} from './optimistic'
export type { PendingAction, PendingMarkers, MaybePending, SortOrderLike } from './optimistic'

// Optimistic CRUD cache helpers for React Query consumers
export {
    generateOptimisticId,
    applyOptimisticCreate,
    applyOptimisticUpdate,
    applyOptimisticDelete,
    rollbackOptimisticSnapshots,
    cleanupBreadcrumbCache,
    revealPendingEntityFeedback,
    getNextOptimisticSortOrderFromQueries,
    safeInvalidateQueries,
    safeInvalidateQueriesInactive,
    confirmOptimisticUpdate,
    confirmOptimisticCreate
} from './optimisticCrud'
export type {
    ListCache,
    RowsListCache,
    OptimisticSnapshot,
    OptimisticCreateContext,
    OptimisticUpdateContext,
    OptimisticDeleteContext,
    ApplyOptimisticCreateOptions,
    ApplyOptimisticUpdateOptions,
    ApplyOptimisticDeleteOptions,
    RevealPendingEntityFeedbackOptions,
    ConfirmOptimisticCreateOptions,
    ConfirmOptimisticUpdateOptions
} from './optimisticCrud'

export {
    getDuplicateTabularGroupingTargetIds,
    getInvalidTabularSiblingSourceIds,
    getTabularGroupingFieldIds,
    getUnreferencedTabularGroupingTargetIds,
    planTabularGroupingTransition,
    type TabularGroupingField,
    type TabularGroupingTransition
} from './ui-utils/tabularGrouping'
