import type { DbExecutor } from '@universo-react/utils'

const mockResolvePublicApplication = jest.fn()
const mockSetPublicWorkspaceContext = jest.fn()
const mockResolvePublicDashboardWorkspace = jest.fn()

jest.mock('../../services/publicApplicationRuntime', () => ({
    __esModule: true,
    ...jest.requireActual('../../services/publicApplicationRuntime'),
    resolvePublicApplication: (...args: unknown[]) => mockResolvePublicApplication(...args)
}))

jest.mock('../../shared/publicRuntimeAccess', () => ({
    __esModule: true,
    ...jest.requireActual('../../shared/publicRuntimeAccess'),
    setPublicWorkspaceContext: (...args: unknown[]) => mockSetPublicWorkspaceContext(...args)
}))

jest.mock('../../services/applicationWorkspaces', () => ({
    __esModule: true,
    ...jest.requireActual('../../services/applicationWorkspaces'),
    resolvePublicDashboardWorkspace: (...args: unknown[]) => mockResolvePublicDashboardWorkspace(...args)
}))

import { PublicApplicationUnavailableError } from '../../services/publicApplicationRuntime'
import { withPublishedPublicRealtimeApplication } from '../../realtime/realtimePublicRuntimeAccess'

const applicationId = '0190a9b5-3cde-7abc-8def-0123456789ab'
const publicationId = '0190a9b5-3cde-7abc-8def-0123456789ac'
const workspaceId = '0190a9b5-3cde-7abc-8def-0123456789ad'

const createExecutor = () => {
    const transaction = { query: jest.fn(async () => []) } as unknown as DbExecutor
    const executor = {
        transaction: jest.fn(async (work: (tx: DbExecutor) => Promise<unknown>) => work(transaction))
    } as unknown as DbExecutor
    return { executor, transaction }
}

const resolvedPublicApplication = (overrides: Record<string, unknown> = {}) => ({
    application: {
        schemaName: 'app_0190a9b53cde7abc8def0123456789ab',
        workspacesEnabled: true,
        installedReleaseMetadata: { sourceKind: 'publication', publicationId },
        ...overrides
    }
})

describe('withPublishedPublicRealtimeApplication', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockResolvePublicApplication.mockResolvedValue(resolvedPublicApplication())
        mockResolvePublicDashboardWorkspace.mockResolvedValue({ workspaceId })
        mockSetPublicWorkspaceContext.mockResolvedValue(true)
    })

    it('resolves the public workspace server-side and applies its RLS context in one repeatable-read transaction', async () => {
        const { executor, transaction } = createExecutor()
        const work = jest.fn(async (_tx: DbExecutor, context: unknown) => context)

        const context = await withPublishedPublicRealtimeApplication(executor, applicationId, null, work)

        expect(executor.transaction).toHaveBeenCalledTimes(1)
        expect(transaction.query).toHaveBeenCalledWith('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        expect(mockResolvePublicApplication).toHaveBeenCalledWith(transaction, applicationId)
        expect(mockResolvePublicDashboardWorkspace).toHaveBeenCalledWith(transaction, 'app_0190a9b53cde7abc8def0123456789ab')
        expect(mockSetPublicWorkspaceContext).toHaveBeenCalledWith(transaction, 'app_0190a9b53cde7abc8def0123456789ab', workspaceId)
        expect(work).toHaveBeenCalledWith(
            transaction,
            expect.objectContaining({
                schemaName: 'app_0190a9b53cde7abc8def0123456789ab',
                publicationId,
                currentWorkspaceId: workspaceId
            })
        )
        expect(context).toMatchObject({ publicationId, currentWorkspaceId: workspaceId })
    })

    it('does not run realtime reads when the active application publication is unavailable', async () => {
        const { executor } = createExecutor()
        const work = jest.fn()
        mockResolvePublicApplication.mockRejectedValue(new PublicApplicationUnavailableError('application_unpublished'))

        await expect(withPublishedPublicRealtimeApplication(executor, applicationId, workspaceId, work)).rejects.toBeInstanceOf(
            PublicApplicationUnavailableError
        )
        expect(work).not.toHaveBeenCalled()
        expect(mockSetPublicWorkspaceContext).not.toHaveBeenCalled()
    })

    it('rejects a client-selected workspace that differs from the server-resolved public workspace', async () => {
        const { executor } = createExecutor()
        const work = jest.fn()
        const foreignWorkspaceId = '0190a9b5-3cde-7abc-8def-0123456789ae'

        await expect(withPublishedPublicRealtimeApplication(executor, applicationId, foreignWorkspaceId, work)).rejects.toMatchObject({
            statusCode: 403
        })
        expect(mockSetPublicWorkspaceContext).not.toHaveBeenCalled()
        expect(work).not.toHaveBeenCalled()
    })

    it('fails closed when the server cannot resolve a public workspace', async () => {
        const { executor } = createExecutor()
        const work = jest.fn()
        mockResolvePublicDashboardWorkspace.mockResolvedValue(null)

        await expect(withPublishedPublicRealtimeApplication(executor, applicationId, null, work)).rejects.toMatchObject({ statusCode: 403 })
        expect(mockSetPublicWorkspaceContext).not.toHaveBeenCalled()
        expect(work).not.toHaveBeenCalled()
    })

    it('fails closed when the RLS workspace context cannot be applied', async () => {
        const { executor, transaction } = createExecutor()
        const work = jest.fn()
        mockSetPublicWorkspaceContext.mockResolvedValue(false)

        await expect(withPublishedPublicRealtimeApplication(executor, applicationId, null, work)).rejects.toMatchObject({ statusCode: 403 })
        expect(mockSetPublicWorkspaceContext).toHaveBeenCalledWith(transaction, 'app_0190a9b53cde7abc8def0123456789ab', workspaceId)
        expect(work).not.toHaveBeenCalled()
    })

    it('keeps release-bundle applications pinned to the null publication identity', async () => {
        const { executor } = createExecutor()
        mockResolvePublicApplication.mockResolvedValue(
            resolvedPublicApplication({ installedReleaseMetadata: { sourceKind: 'release_bundle', publicationId: null } })
        )

        const context = await withPublishedPublicRealtimeApplication(executor, applicationId, null, async (_tx, value) => value)

        expect(context.publicationId).toBeNull()
    })
})
