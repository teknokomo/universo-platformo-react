import { Router, raw as expressRaw, type Request, type RequestHandler } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import type { DbExecutor } from '@universo-react/utils'
import { asyncHandler } from '../shared/asyncHandler'
import { createApplicationsController } from '../controllers/applicationsController'
import { createApplicationMembershipController } from '../controllers/applicationMembershipController'
import { createApplicationBotBindingsController } from '../controllers/applicationBotBindingsController'
import { createRuntimeRowsController } from '../controllers/runtimeRowsController'
import { createRuntimeChildRowsController } from '../controllers/runtimeChildRowsController'
import { createRuntimeLedgersController } from '../controllers/runtimeLedgersController'
import { createRuntimeEconomyController } from '../controllers/runtimeEconomyController'
import { createRuntimeReportsController } from '../controllers/runtimeReportsController'
import { createRuntimeModulesController } from '../controllers/runtimeModulesController'
import { createRuntimeWorkspaceController } from '../controllers/runtimeWorkspaceController'
import { createRuntimeInterpretationNetworkController } from '../controllers/runtimeInterpretationNetworkController'
import { createRuntimeInterpretationNetworkTemplateApplyController } from '../controllers/runtimeInterpretationNetworkTemplateApplyController'
import { createRuntimeInterpretationNetworkMatrixController } from '../controllers/runtimeInterpretationNetworkMatrixController'
import { createApplicationLayoutsController } from '../controllers/applicationLayoutsController'
import { createRuntimePlayCanvasController } from '../controllers/runtimePlayCanvasController'
import { createRuntimeMmoommCommandController } from '../controllers/runtimeMmoommCommandController'
import { createRuntimeMmoommActivityController } from '../controllers/runtimeMmoommActivityController'
import { createRuntimeMarketingPageController } from '../controllers/runtimeMarketingPageController'
import { createEffectiveLayoutController } from '../controllers/effectiveLayoutController'
import { createApplicationPublicEntryWorkspaceController } from '../controllers/applicationPublicEntryWorkspaceController'
import { createApplicationRuntimeReferenceController } from '../controllers/applicationRuntimeReferenceController'
import { createSuiteArchiveController } from '../controllers/suiteArchiveController'
import { createSuiteArchiveImportController } from '../controllers/suiteArchiveImportController'
import { suiteArchiveImportAdmission } from './suiteArchiveImportAdmission'
import { SUITE_ARCHIVE_ZIP_LIMITS } from '../services/suiteArchiveZip'
import { createRuntimeInterpretationNetworkFavoritesRoutes } from './runtimeInterpretationNetworkFavoritesRoutes'
import type { LoadPublishedApplicationSyncContext, LoadSuiteArchiveMetahubAuthoringSnapshot } from '../services/applicationSyncContracts'
import type { SuiteArchiveMetahubRestoreHost } from '../services/suiteArchiveImportService'

export function createApplicationsRoutes(
    ensureAuth: RequestHandler,
    getDbExecutor: () => DbExecutor,
    readLimiter: RateLimitRequestHandler,
    writeLimiter: RateLimitRequestHandler,
    getRequestDbExecutor?: (req: Request) => DbExecutor,
    loadPublishedApplicationSyncContext?: LoadPublishedApplicationSyncContext,
    suiteArchiveMetahubRestoreHost?: SuiteArchiveMetahubRestoreHost,
    loadSuiteArchiveMetahubAuthoringSnapshot?: LoadSuiteArchiveMetahubAuthoringSnapshot,
    preAuthorizeSuiteArchiveImport?: RequestHandler
): Router {
    const router = Router({ mergeParams: true })

    const app = createApplicationsController(getDbExecutor)
    const membership = createApplicationMembershipController(getDbExecutor)
    const botBindings = createApplicationBotBindingsController(getRequestDbExecutor)
    const runtime = createRuntimeRowsController(getDbExecutor)
    const childRows = createRuntimeChildRowsController(getDbExecutor)
    const ledgers = createRuntimeLedgersController(getDbExecutor)
    const economy = createRuntimeEconomyController(getDbExecutor)
    const reports = createRuntimeReportsController(getDbExecutor)
    const runtimeModules = createRuntimeModulesController(getDbExecutor)
    const workspace = createRuntimeWorkspaceController(getDbExecutor)
    const interpretationNetwork = createRuntimeInterpretationNetworkController(getDbExecutor)
    const interpretationNetworkTemplateApply = createRuntimeInterpretationNetworkTemplateApplyController(getDbExecutor)
    const interpretationNetworkMatrix = createRuntimeInterpretationNetworkMatrixController(getDbExecutor)
    const layouts = createApplicationLayoutsController(getDbExecutor, getRequestDbExecutor)
    const playCanvasRuntime = createRuntimePlayCanvasController(getDbExecutor)
    const mmoommCommands = createRuntimeMmoommCommandController(getDbExecutor)
    const mmoommActivity = createRuntimeMmoommActivityController(getDbExecutor, getRequestDbExecutor)
    const marketingPageRuntime = createRuntimeMarketingPageController(getDbExecutor)
    const effectiveLayoutRuntime = createEffectiveLayoutController()
    const publicEntryWorkspace = createApplicationPublicEntryWorkspaceController(getDbExecutor)
    const runtimeReference = createApplicationRuntimeReferenceController(getDbExecutor, getRequestDbExecutor)

    if (getRequestDbExecutor) {
        const suiteArchiveImport = createSuiteArchiveImportController(
            getRequestDbExecutor,
            getDbExecutor,
            suiteArchiveMetahubRestoreHost,
            loadPublishedApplicationSyncContext
        )
        const importBodyParser = expressRaw({
            type: ['application/zip', 'application/x-zip-compressed'],
            limit: SUITE_ARCHIVE_ZIP_LIMITS.compressedArchiveBytes,
            inflate: false
        })
        const separatePreAuthorization = preAuthorizeSuiteArchiveImport === ensureAuth ? undefined : preAuthorizeSuiteArchiveImport

        if (separatePreAuthorization) {
            router.post(
                '/suite-archive/import/:targetApplicationId',
                writeLimiter,
                // A distinct lightweight middleware validates the session before upload, then admission runs before RLS pins a connection.
                separatePreAuthorization,
                suiteArchiveImportAdmission,
                ensureAuth,
                suiteArchiveImport.authorize,
                importBodyParser,
                asyncHandler(suiteArchiveImport.importArchive)
            )
        } else {
            router.post(
                '/suite-archive/import/:targetApplicationId',
                writeLimiter,
                // Preserve the single-auth middleware contract for callers without a distinct pre-authorization handler.
                ensureAuth,
                suiteArchiveImportAdmission,
                suiteArchiveImport.authorize,
                importBodyParser,
                asyncHandler(suiteArchiveImport.importArchive)
            )
        }
    }

    router.use(ensureAuth)

    if (getRequestDbExecutor && loadPublishedApplicationSyncContext) {
        const suiteArchive = createSuiteArchiveController(
            getRequestDbExecutor,
            loadPublishedApplicationSyncContext,
            loadSuiteArchiveMetahubAuthoringSnapshot
        )
        router.post('/suite-archive/export', readLimiter, asyncHandler(suiteArchive.export))
    }

    // ── Application CRUD ──
    // Resolve UUIDs and aliases before the dynamic UUID-based Application routes.
    router.get('/runtime-reference/:applicationRef', readLimiter, asyncHandler(runtimeReference.resolve))
    router.get('/', readLimiter, asyncHandler(app.list))
    router.get('/:applicationId', readLimiter, asyncHandler(app.get))
    router.post('/', writeLimiter, asyncHandler(app.create))
    router.post('/:applicationId/copy', writeLimiter, asyncHandler(app.copy))
    router.patch('/:applicationId', writeLimiter, asyncHandler(app.update))
    router.delete('/:applicationId', writeLimiter, asyncHandler(app.remove))

    // ── Manual MAX and Telegram bot bindings ──
    router.get('/:applicationId/bot-bindings', readLimiter, asyncHandler(botBindings.list))
    router.post('/:applicationId/bot-bindings', writeLimiter, asyncHandler(botBindings.create))
    router.patch('/:applicationId/bot-bindings/:bindingId', writeLimiter, asyncHandler(botBindings.update))
    router.delete('/:applicationId/bot-bindings/:bindingId', writeLimiter, asyncHandler(botBindings.release))

    // ── Membership ──
    router.post('/:applicationId/join', writeLimiter, asyncHandler(membership.join))
    router.post('/:applicationId/leave', writeLimiter, asyncHandler(membership.leave))

    // ── Settings ──
    router.get('/:applicationId/settings/limits', readLimiter, asyncHandler(membership.getLimits))
    router.put('/:applicationId/settings/limits', writeLimiter, asyncHandler(membership.updateLimits))
    router.get('/:applicationId/settings/public-entry-workspace', readLimiter, asyncHandler(publicEntryWorkspace.get))
    router.patch('/:applicationId/settings/public-entry-workspace', writeLimiter, asyncHandler(publicEntryWorkspace.update))

    // ── Application layouts ──
    router.get('/:applicationId/layout-scopes', readLimiter, asyncHandler(layouts.listScopes))
    router.get('/:applicationId/layouts', readLimiter, asyncHandler(layouts.list))
    router.post('/:applicationId/layouts', writeLimiter, asyncHandler(layouts.create))
    // Keep the collection-level reset route before the :layoutId route below;
    // otherwise Express treats "zone-widgets" as a layout id.
    router.post('/:applicationId/layouts/zone-widgets/config/reset', writeLimiter, asyncHandler(layouts.resetWidgetConfigsBatch))
    router.patch('/:applicationId/layouts/:layoutId/zone-settings/:zone/:settingKey', writeLimiter, asyncHandler(layouts.updateZoneSetting))
    router.post(
        '/:applicationId/layouts/:layoutId/zone-settings/:zone/:settingKey/reset',
        writeLimiter,
        asyncHandler(layouts.resetZoneSetting)
    )
    router.get('/:applicationId/layouts/:layoutId', readLimiter, asyncHandler(layouts.detail))
    router.patch('/:applicationId/layouts/:layoutId', writeLimiter, asyncHandler(layouts.update))
    router.post('/:applicationId/layouts/:layoutId/config/reset', writeLimiter, asyncHandler(layouts.resetConfig))
    router.delete('/:applicationId/layouts/:layoutId', writeLimiter, asyncHandler(layouts.remove))
    router.post('/:applicationId/layouts/:layoutId/copy', writeLimiter, asyncHandler(layouts.copy))
    router.get('/:applicationId/layouts/:layoutId/zone-widgets', readLimiter, asyncHandler(layouts.listWidgets))
    router.get('/:applicationId/layouts/:layoutId/zone-widgets/object', readLimiter, asyncHandler(layouts.listWidgetObject))
    router.put('/:applicationId/layouts/:layoutId/zone-widget', writeLimiter, asyncHandler(layouts.upsertWidget))
    router.patch('/:applicationId/layouts/zone-widgets/config/batch', writeLimiter, asyncHandler(layouts.updateWidgetConfigsBatch))
    router.patch('/:applicationId/layouts/:layoutId/zone-widgets/move', writeLimiter, asyncHandler(layouts.moveWidget))
    router.patch('/:applicationId/layouts/:layoutId/zone-widget/:widgetId/config', writeLimiter, asyncHandler(layouts.updateWidgetConfig))
    router.patch('/:applicationId/layouts/:layoutId/zone-widget/:widgetId/toggle-active', writeLimiter, asyncHandler(layouts.toggleWidget))
    router.delete('/:applicationId/layouts/:layoutId/zone-widget/:widgetId', writeLimiter, asyncHandler(layouts.removeWidget))

    // ── Members ──
    router.get('/:applicationId/members', readLimiter, asyncHandler(membership.listMembers))
    router.post('/:applicationId/members', writeLimiter, asyncHandler(membership.addMember))
    router.patch('/:applicationId/members/:memberId', writeLimiter, asyncHandler(membership.updateMember))
    router.delete('/:applicationId/members/:memberId', writeLimiter, asyncHandler(membership.removeMember))

    // ── Runtime rows ──
    router.get('/:applicationId/runtime/effective-layout', readLimiter, asyncHandler(effectiveLayoutRuntime.getEffectiveLayout))
    router.get('/:applicationId/runtime/marketing-page', readLimiter, asyncHandler(marketingPageRuntime.getMarketingPage))
    router.get('/:applicationId/runtime', readLimiter, asyncHandler(runtime.getRuntime))
    router.get('/:applicationId/runtime/playcanvas-manifests', readLimiter, asyncHandler(playCanvasRuntime.listManifests))
    router.get('/:applicationId/runtime/playcanvas-browser-adapter', readLimiter, asyncHandler(playCanvasRuntime.getBrowserAdapter))
    router.post('/:applicationId/runtime/mmoomm/commands', writeLimiter, asyncHandler(mmoommCommands.execute))
    router.get('/:applicationId/runtime/mmoomm/activity', readLimiter, asyncHandler(mmoommActivity.list))
    router.get('/:applicationId/runtime/playcanvas-browser-ui', readLimiter, asyncHandler(playCanvasRuntime.getBrowserUi))
    router.get('/:applicationId/runtime/interpretation-network', readLimiter, asyncHandler(interpretationNetwork.getRuntime))
    router.get(
        '/:applicationId/runtime/interpretation-network/material-associations',
        readLimiter,
        asyncHandler(interpretationNetwork.listMaterialAssociations)
    )
    router.use(
        '/:applicationId/runtime/interpretation-network/favorites',
        createRuntimeInterpretationNetworkFavoritesRoutes(getDbExecutor, readLimiter, writeLimiter)
    )
    router.post(
        '/:applicationId/runtime/interpretation-network/system-structure/ensure',
        writeLimiter,
        asyncHandler(interpretationNetwork.ensureSystemStructure)
    )
    router.get('/:applicationId/runtime/interpretation-network/templates', readLimiter, asyncHandler(interpretationNetwork.listTemplates))
    router.get(
        '/:applicationId/runtime/interpretation-network/templates/:templateId',
        readLimiter,
        asyncHandler(interpretationNetwork.getTemplateDetail)
    )
    router.post('/:applicationId/runtime/interpretation-network/templates', writeLimiter, asyncHandler(interpretationNetwork.saveTemplate))
    router.patch(
        '/:applicationId/runtime/interpretation-network/templates/:templateId',
        writeLimiter,
        asyncHandler(interpretationNetwork.updateTemplate)
    )
    router.delete(
        '/:applicationId/runtime/interpretation-network/templates/:templateId',
        writeLimiter,
        asyncHandler(interpretationNetwork.deleteTemplate)
    )
    router.post(
        '/:applicationId/runtime/interpretation-network/templates/:templateId/instantiate',
        writeLimiter,
        asyncHandler(interpretationNetwork.instantiateTemplate)
    )
    router.post(
        '/:applicationId/runtime/interpretation-network/templates/:templateId/apply',
        writeLimiter,
        asyncHandler(interpretationNetworkTemplateApply.applyTemplate)
    )
    router.post(
        '/:applicationId/runtime/interpretation-network/materials',
        writeLimiter,
        asyncHandler(interpretationNetwork.createMaterial)
    )
    router.patch(
        '/:applicationId/runtime/interpretation-network/materials/:materialId',
        writeLimiter,
        asyncHandler(interpretationNetwork.updateMaterial)
    )
    router.delete(
        '/:applicationId/runtime/interpretation-network/materials/:materialId',
        writeLimiter,
        asyncHandler(interpretationNetwork.deleteMaterial)
    )
    router.put(
        '/:applicationId/runtime/interpretation-network/materials/primary',
        writeLimiter,
        asyncHandler(interpretationNetwork.setPrimaryMaterial)
    )
    router.post(
        '/:applicationId/runtime/interpretation-network/structures',
        writeLimiter,
        asyncHandler(interpretationNetwork.createStructure)
    )
    router.post(
        '/:applicationId/runtime/interpretation-network/matrix/cells',
        writeLimiter,
        asyncHandler(interpretationNetworkMatrix.createCell)
    )
    router.post(
        '/:applicationId/runtime/interpretation-network/matrix/cells/move',
        writeLimiter,
        asyncHandler(interpretationNetworkMatrix.moveCells)
    )
    router.patch(
        '/:applicationId/runtime/interpretation-network/matrix/cells/:cellId',
        writeLimiter,
        asyncHandler(interpretationNetworkMatrix.updateCell)
    )
    router.delete(
        '/:applicationId/runtime/interpretation-network/matrix/cells/:cellId',
        writeLimiter,
        asyncHandler(interpretationNetworkMatrix.deleteCell)
    )
    router.delete(
        '/:applicationId/runtime/interpretation-network/structures/:structureId',
        writeLimiter,
        asyncHandler(interpretationNetwork.deleteStructure)
    )
    router.post('/:applicationId/runtime/datasources/records/union', readLimiter, asyncHandler(runtime.listRecordsUnionDatasource))
    router.get('/:applicationId/runtime/rows/:rowId', readLimiter, asyncHandler(runtime.getRow))
    router.post('/:applicationId/runtime/rows', writeLimiter, asyncHandler(runtime.createRow))
    router.post('/:applicationId/runtime/rows/reorder', writeLimiter, asyncHandler(runtime.reorderRows))
    router.post('/:applicationId/runtime/rows/:rowId/copy', writeLimiter, asyncHandler(runtime.copyRow))
    router.post('/:applicationId/runtime/rows/:rowId/compensate-create', writeLimiter, asyncHandler(runtime.deleteRow))
    router.post('/:applicationId/runtime/rows/:rowId/restore', writeLimiter, asyncHandler(runtime.restoreRow))
    router.post('/:applicationId/runtime/rows/:rowId/library/:relationKey', writeLimiter, asyncHandler(runtime.setLibraryRelation))
    router.post('/:applicationId/runtime/progress/content', writeLimiter, asyncHandler(runtime.updateContentProgress))
    router.post('/:applicationId/runtime/rows/:rowId/workflow/:actionCodename', writeLimiter, asyncHandler(runtime.runWorkflowAction))
    router.post('/:applicationId/runtime/rows/:rowId/post', writeLimiter, asyncHandler(runtime.postRow))
    router.post('/:applicationId/runtime/rows/:rowId/unpost', writeLimiter, asyncHandler(runtime.unpostRow))
    router.post('/:applicationId/runtime/rows/:rowId/void', writeLimiter, asyncHandler(runtime.voidRow))
    router.patch('/:applicationId/runtime/rows/:rowId', writeLimiter, asyncHandler(runtime.bulkUpdateRow))
    router.patch('/:applicationId/runtime/:rowId', writeLimiter, asyncHandler(runtime.updateCell))
    router.delete('/:applicationId/runtime/rows/:rowId', writeLimiter, asyncHandler(runtime.deleteRow))
    router.get('/:applicationId/runtime/modules', readLimiter, asyncHandler(runtimeModules.listModules))
    router.get('/:applicationId/runtime/modules/:moduleId/client', readLimiter, asyncHandler(runtimeModules.getClientBundle))
    router.post('/:applicationId/runtime/modules/:moduleId/call', writeLimiter, asyncHandler(runtimeModules.callMethod))
    router.post('/:applicationId/runtime/reports/run', readLimiter, asyncHandler(reports.runReport))
    router.post('/:applicationId/runtime/reports/export', readLimiter, asyncHandler(reports.exportReport))
    router.get('/:applicationId/runtime/ledgers', readLimiter, asyncHandler(ledgers.listLedgers))
    router.get('/:applicationId/runtime/ledgers/:ledgerId/facts', readLimiter, asyncHandler(ledgers.listFacts))
    router.patch('/:applicationId/runtime/ledgers/:ledgerId/facts/:factId', writeLimiter, asyncHandler(ledgers.updateFact))
    router.delete('/:applicationId/runtime/ledgers/:ledgerId/facts/:factId', writeLimiter, asyncHandler(ledgers.deleteFact))
    router.post('/:applicationId/runtime/ledgers/:ledgerId/facts/reverse', writeLimiter, asyncHandler(ledgers.reverseFacts))
    router.post('/:applicationId/runtime/ledgers/:ledgerId/facts', writeLimiter, asyncHandler(ledgers.appendFacts))
    router.post('/:applicationId/runtime/ledgers/:ledgerId/query', writeLimiter, asyncHandler(ledgers.queryProjection))
    router.get(
        '/:applicationId/runtime/ledgers/:ledgerId/projections/:projectionCodename',
        readLimiter,
        asyncHandler(ledgers.getProjection)
    )

    // ── Runtime economy (MMOOMM) ──
    router.get('/:applicationId/runtime/economy/summary', readLimiter, asyncHandler(economy.getSummary))
    router.post('/:applicationId/runtime/economy/sell', writeLimiter, asyncHandler(economy.sellTrade))
    router.post('/:applicationId/runtime/economy/buy', writeLimiter, asyncHandler(economy.buyTrade))
    // ── Runtime economy mining (MMOOMM, TZ DOC-2026-006 §8) ──
    router.get('/:applicationId/runtime/economy/mining/state', readLimiter, asyncHandler(economy.getMiningState))
    router.post('/:applicationId/runtime/economy/mining/fire', writeLimiter, asyncHandler(economy.fireMining))

    // ── Runtime workspaces ──
    router.get('/:applicationId/runtime/workspaces', readLimiter, asyncHandler(workspace.listWorkspaces))
    router.post('/:applicationId/runtime/workspaces', writeLimiter, asyncHandler(workspace.createWorkspace))
    router.get('/:applicationId/runtime/workspaces/:workspaceId', readLimiter, asyncHandler(workspace.getWorkspace))
    router.patch('/:applicationId/runtime/workspaces/:workspaceId', writeLimiter, asyncHandler(workspace.updateWorkspaceDetails))
    router.post('/:applicationId/runtime/workspaces/:workspaceId/copy', writeLimiter, asyncHandler(workspace.copyWorkspaceDetails))
    router.post('/:applicationId/runtime/workspaces/:workspaceId/convert', writeLimiter, asyncHandler(workspace.convertWorkspaceToShared))
    router.delete('/:applicationId/runtime/workspaces/:workspaceId', writeLimiter, asyncHandler(workspace.deleteWorkspaceDetails))
    router.patch('/:applicationId/runtime/workspaces/:workspaceId/default', writeLimiter, asyncHandler(workspace.updateDefaultWorkspace))
    router.get('/:applicationId/runtime/workspaces/:workspaceId/settings', readLimiter, asyncHandler(workspace.listSettings))
    router.put('/:applicationId/runtime/workspaces/:workspaceId/settings', writeLimiter, asyncHandler(workspace.updateSettings))
    router.post('/:applicationId/runtime/workspaces/:workspaceId/seed/reset', writeLimiter, asyncHandler(workspace.resetSeededContent))
    router.get('/:applicationId/runtime/workspaces/:workspaceId/members', readLimiter, asyncHandler(workspace.getMembers))
    router.post('/:applicationId/runtime/workspaces/:workspaceId/members', writeLimiter, asyncHandler(workspace.inviteMember))
    router.delete('/:applicationId/runtime/workspaces/:workspaceId/members/:userId', writeLimiter, asyncHandler(workspace.deleteMember))

    // ── Runtime child rows (tabular) ──
    router.get('/:applicationId/runtime/rows/:recordId/tabular/:componentId', readLimiter, asyncHandler(childRows.listChildRows))
    router.post('/:applicationId/runtime/rows/:recordId/tabular/:componentId', writeLimiter, asyncHandler(childRows.createChildRow))
    router.post(
        '/:applicationId/runtime/rows/:recordId/tabular/:componentId/batch',
        writeLimiter,
        asyncHandler(childRows.batchUpdateChildRows)
    )
    router.patch(
        '/:applicationId/runtime/rows/:recordId/tabular/:componentId/:childRowId',
        writeLimiter,
        asyncHandler(childRows.updateChildRow)
    )
    router.post(
        '/:applicationId/runtime/rows/:recordId/tabular/:componentId/:childRowId/copy',
        writeLimiter,
        asyncHandler(childRows.copyChildRow)
    )
    router.delete(
        '/:applicationId/runtime/rows/:recordId/tabular/:componentId/:childRowId',
        writeLimiter,
        asyncHandler(childRows.deleteChildRow)
    )

    return router
}
