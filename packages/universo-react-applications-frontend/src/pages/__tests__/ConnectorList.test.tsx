import { vi } from 'vitest'

const { listConnectorsApi, publicationSourceOrderApi } = vi.hoisted(() => ({
    listConnectorsApi: vi.fn(),
    publicationSourceOrderApi: vi.fn()
}))

// Mock rehype/remark libraries to prevent jsdom 20.0.3 from loading
// rehype-mathjax 4.0.3 has jsdom 20.0.3 as a direct dependency
vi.mock('rehype-mathjax', () => ({ default: () => () => {} }))
vi.mock('rehype-raw', () => ({ default: () => () => {} }))
vi.mock('remark-gfm', () => ({ default: () => () => {} }))
vi.mock('remark-math', () => ({ default: () => () => {} }))

let mockUsePaginatedResult: any = null

const createConnectorMutate = vi.fn()
const updateConnectorMutateAsync = vi.fn(async () => ({}))
const deleteConnectorMutate = vi.fn()
const deleteConnectorMutateAsync = vi.fn(async () => undefined)

vi.mock('../../api/connectors', async (importOriginal) => {
    const actual = await importOriginal<any>()
    return {
        ...actual,
        listConnectors: listConnectorsApi,
        getNextPublicationSourceOrder: publicationSourceOrderApi
    }
})

vi.mock('../../hooks/useConnectorPublications', () => ({
    useAvailablePublications: () => ({ data: [], isLoading: false, isError: false })
}))

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<any>()
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, arg2?: unknown) => {
                if (typeof arg2 === 'string') return arg2
                if (arg2 && typeof arg2 === 'object') {
                    const options = arg2 as Record<string, unknown>
                    const message = typeof options.defaultValue === 'string' ? options.defaultValue : key
                    return Object.entries(options).reduce(
                        (text, [name, value]) => (name === 'defaultValue' ? text : text.split(`{{${name}}}`).join(String(value))),
                        message
                    )
                }
                return key
            },
            i18n: { language: 'en' }
        })
    }
})

vi.mock('@universo-react/i18n', async (importOriginal) => {
    const actual = await importOriginal<any>()
    return {
        ...actual,
        useCommonTranslations: () => ({
            t: (key: string, fallback?: string) => fallback ?? key
        })
    }
})

vi.mock('@universo-react/template-mui', async () => {
    const actual = await vi.importActual<any>('@universo-react/template-mui')

    const t = (key: string, fallback?: string) => fallback ?? key

    return {
        ...actual,
        gridSpacing: 2,
        APIEmptySVG: 'svg',

        // NOTE: @universo-react/template-mui package.json exports maps "./components/dialogs" to dist/index,
        // so consumers importing "@universo-react/template-mui/components/dialogs" will still receive this mocked module.
        EntityFormDialog: (props: any) => {
            if (!props?.open) return null

            const baseValues = props.initialExtraValues ?? {}
            const errors = (typeof props.validate === 'function' ? props.validate(baseValues) : null) ?? {}

            return (
                <div data-testid='entity-form-dialog'>
                    <div data-testid='entity-form-title'>{props.title}</div>
                    <div data-testid='entity-form-errors'>{JSON.stringify(errors)}</div>
                    {typeof props.extraFields === 'function'
                        ? props.extraFields({
                              values: baseValues,
                              setValue: () => {},
                              isLoading: Boolean(props.loading),
                              errors: errors || {}
                          })
                        : null}
                    <button
                        type='button'
                        onClick={() =>
                            props.onSave?.({
                                ...baseValues,
                                codename: 'test-connector',
                                nameVlc: {
                                    _schema: 'v1',
                                    _primary: 'en',
                                    locales: { en: { content: 'Test Connector' } }
                                },
                                descriptionVlc: {
                                    _schema: 'v1',
                                    _primary: 'en',
                                    locales: { en: { content: 'Test Description' } }
                                },
                                publicationIds: ['publication-1']
                            })
                        }
                    >
                        {props.saveButtonText ?? 'Save'}
                    </button>
                    <button type='button' onClick={() => props.onClose?.()}>
                        {props.cancelButtonText ?? 'Cancel'}
                    </button>
                </div>
            )
        },

        TemplateMainCard: ({ children }: any) => <div data-testid='main-card'>{children}</div>,
        ItemCard: ({ data, headerAction }: any) => (
            <div data-testid={`item-${data?.id ?? 'unknown'}`}>
                <div>{data?.name}</div>
                {headerAction}
            </div>
        ),
        ViewHeaderMUI: ({ title, children }: any) => (
            <div>
                <div data-testid='view-header-title'>{title}</div>
                {children}
            </div>
        ),
        ToolbarControls: ({ primaryAction, onViewModeChange }: any) => (
            <div>
                <button type='button' disabled={primaryAction?.disabled} onClick={() => primaryAction?.onClick?.()}>
                    {primaryAction?.label ?? 'add'}
                </button>
                <button type='button' onClick={() => onViewModeChange?.('table')}>
                    table
                </button>
            </div>
        ),
        EmptyListState: ({ title, description, action }: any) => (
            <div>
                <div data-testid='empty-title'>{title}</div>
                <div data-testid='empty-desc'>{description}</div>
                {action?.label ? (
                    <button type='button' onClick={() => action.onClick?.()}>
                        {action.label}
                    </button>
                ) : null}
            </div>
        ),
        SkeletonGrid: () => <div data-testid='skeleton-grid' />,
        PaginationControls: () => <div data-testid='pagination-controls' />,
        ConfirmDialog: () => null,

        FlowListTable: (props: any) => {
            const rows = Array.isArray(props?.data) ? props.data : []
            const firstRow = rows[0]
            const cols = Array.isArray(props?.customColumns) ? props.customColumns : []
            const renderedCells = firstRow ? cols.map((c: any) => (typeof c?.render === 'function' ? c.render(firstRow) : null)) : []
            const actions = firstRow && typeof props?.renderActions === 'function' ? props.renderActions(firstRow) : null

            return (
                <div data-testid='flow-list-table'>
                    <div data-testid='flow-list-table-cells'>
                        {renderedCells.map((cell: any, idx: number) => (
                            <div key={idx}>{cell}</div>
                        ))}
                    </div>
                    <div data-testid='flow-list-table-actions'>{actions}</div>
                </div>
            )
        },

        usePaginated: () => mockUsePaginatedResult,
        useDebouncedSearch: ({ onSearchChange }: any) => ({
            handleSearchChange: (value: any) => onSearchChange?.(value)
        }),
        useConfirm: () => ({ confirm: vi.fn(async () => true) }),

        LocalizedInlineField: ({ label }: any) => <div data-testid='localized-field'>{label}</div>,
        useCodenameAutoFill: () => undefined,
        CodenameField: ({ label }: any) => <div data-testid='codename-field'>{label}</div>,
        notifyError: vi.fn(() => undefined),

        BaseEntityMenu: (props: any) => {
            const ctx = props?.createContext?.({ entity: props.entity, t })
            const descriptors = Array.isArray(props?.descriptors) ? props.descriptors : []
            const edit = descriptors.find((d: any) => d?.id === 'edit')
            const del = descriptors.find((d: any) => d?.id === 'delete')

            return (
                <div data-testid='entity-menu'>
                    <button
                        type='button'
                        onClick={() => {
                            const dialogProps = edit?.dialog?.buildProps?.(ctx)
                            dialogProps?.validate?.(dialogProps?.initialExtraValues ?? {})
                            dialogProps?.extraFields?.({
                                values: dialogProps?.initialExtraValues ?? {},
                                setValue: () => {},
                                isLoading: false,
                                errors: dialogProps?.validate?.(dialogProps?.initialExtraValues ?? {}) ?? {}
                            })
                            void dialogProps?.onSave?.({
                                ...(dialogProps?.initialExtraValues ?? {}),
                                nameVlc: {
                                    _schema: 'v1',
                                    _primary: 'en',
                                    locales: { en: { content: 'Edited Connector' } }
                                },
                                descriptionVlc: {
                                    _schema: 'v1',
                                    _primary: 'en',
                                    locales: { en: { content: 'Edited Description' } }
                                }
                            })
                        }}
                    >
                        edit
                    </button>
                    <button type='button' onClick={async () => del?.enabled?.(ctx) !== false && del?.onSelect?.(ctx)}>
                        delete
                    </button>
                </div>
            )
        }
    }
})

vi.mock('@universo-react/template-mui/components/dialogs', async (importOriginal) => {
    const actual = await importOriginal<any>()

    return {
        ...actual,
        EntityFormDialog: (props: any) => {
            if (!props?.open) return null

            const baseValues = props.initialExtraValues ?? {}
            const errors = (typeof props.validate === 'function' ? props.validate(baseValues) : null) ?? {}

            return (
                <div data-testid='entity-form-dialog'>
                    <div data-testid='entity-form-title'>{props.title}</div>
                    <div data-testid='entity-form-errors'>{JSON.stringify(errors)}</div>
                    {typeof props.tabs === 'function'
                        ? props
                              .tabs({
                                  values: baseValues,
                                  setValue: () => {},
                                  isLoading: Boolean(props.loading),
                                  errors: errors || {}
                              })
                              .map((tab: any) => <div key={tab.id}>{tab.content}</div>)
                        : null}
                    <button
                        type='button'
                        onClick={() =>
                            props.onSave?.({
                                ...baseValues,
                                codename: 'test-connector',
                                nameVlc: {
                                    _schema: 'v1',
                                    _primary: 'en',
                                    locales: { en: { content: 'Test Connector' } }
                                },
                                descriptionVlc: {
                                    _schema: 'v1',
                                    _primary: 'en',
                                    locales: { en: { content: 'Test Description' } }
                                },
                                publicationIds: ['publication-1']
                            })
                        }
                    >
                        {props.saveButtonText ?? 'Save'}
                    </button>
                    <button type='button' onClick={() => props.onClose?.()}>
                        {props.cancelButtonText ?? 'Cancel'}
                    </button>
                </div>
            )
        },
        ConflictResolutionDialog: () => null
    }
})

vi.mock('../../hooks/mutations', () => ({
    useCreateConnector: () => ({ mutate: createConnectorMutate, mutateAsync: vi.fn(), isPending: false }),
    useUpdateConnector: () => ({ mutateAsync: updateConnectorMutateAsync, isPending: false }),
    useDeleteConnector: () => ({ mutate: deleteConnectorMutate, mutateAsync: deleteConnectorMutateAsync, isPending: false })
}))

import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { SnackbarProvider } from 'notistack'

import ConnectorList from '../ConnectorList'

const createTestQueryClient = () =>
    new QueryClient({
        defaultOptions: {
            queries: { retry: false, retryDelay: 0 },
            mutations: { retry: false }
        }
    })

const LocationDisplay = () => {
    const location = useLocation()
    return <div data-testid='location-display'>{location.pathname}</div>
}

const renderWithProviders = (route: string) => {
    const queryClient = createTestQueryClient()

    return render(
        <QueryClientProvider client={queryClient}>
            <SnackbarProvider>
                <MemoryRouter initialEntries={[route]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                    <Routes>
                        <Route path='/a/:applicationId/admin/connectors' element={<ConnectorList />} />
                        <Route
                            path='/a/:applicationId/admin/connector/:connectorId'
                            element={<div data-testid='connector-detail-route' />}
                        />
                        <Route path='/connectors' element={<ConnectorList />} />
                    </Routes>
                    <LocationDisplay />
                </MemoryRouter>
            </SnackbarProvider>
        </QueryClientProvider>
    )
}

beforeEach(() => {
    createConnectorMutate.mockReset()
    updateConnectorMutateAsync.mockReset()
    updateConnectorMutateAsync.mockResolvedValue({})
    deleteConnectorMutate.mockReset()
    deleteConnectorMutateAsync.mockReset()
    deleteConnectorMutateAsync.mockResolvedValue(undefined)
    listConnectorsApi.mockReset()
    listConnectorsApi.mockResolvedValue({
        items: [
            {
                id: 'conn-order-1',
                applicationId: 'app-1',
                codename: 'source-one',
                name: { en: 'Source One' },
                sortOrder: 4,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            }
        ],
        pagination: { total: 1, limit: 1000, offset: 0, count: 1, hasMore: false }
    })
    publicationSourceOrderApi.mockReset()
    publicationSourceOrderApi.mockResolvedValue({ nextSortOrder: 5 })
    mockUsePaginatedResult = {
        data: [
            {
                id: 'conn-1',
                applicationId: 'app-1',
                codename: 'connector-one',
                name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Connector One' } } },
                description: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Desc' } } },
                sortOrder: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            }
        ],
        isLoading: false,
        error: null,
        pagination: { total: 1, limit: 20, offset: 0, count: 1, hasMore: false },
        actions: {
            setSearch: vi.fn(),
            goToPage: vi.fn(),
            setLimit: vi.fn(),
            nextPage: vi.fn(),
            prevPage: vi.fn()
        }
    }
})

describe('ConnectorList page', () => {
    it('submits localized connector create payload with the selected publication', async () => {
        const user = userEvent.setup()
        renderWithProviders('/a/app-1/admin/connectors')

        await user.click(await screen.findByRole('button', { name: 'create' }))
        expect(await screen.findByTestId('entity-form-dialog')).toBeInTheDocument()
        expect(
            await screen.findByText('Each named connector is one publication source. Add another connector for each source.')
        ).toBeInTheDocument()
        expect(publicationSourceOrderApi).toHaveBeenCalledWith('app-1')

        await user.click(screen.getByRole('button', { name: 'Create' }))

        await waitFor(() => {
            expect(createConnectorMutate).toHaveBeenCalledWith({
                applicationId: 'app-1',
                data: {
                    name: { en: 'Test Connector' },
                    description: { en: 'Test Description' },
                    namePrimaryLocale: 'en',
                    descriptionPrimaryLocale: 'en',
                    publicationId: 'publication-1',
                    sortOrder: 5
                }
            })
        })
    })

    it('does not treat the number of connectors as the number of linked publication sources', async () => {
        const user = userEvent.setup()
        mockUsePaginatedResult = {
            ...mockUsePaginatedResult,
            pagination: { ...mockUsePaginatedResult.pagination, total: 1000 }
        }
        renderWithProviders('/a/app-1/admin/connectors')

        await user.click(await screen.findByRole('button', { name: 'create' }))
        expect(await screen.findByTestId('entity-form-dialog')).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Create' }))

        await waitFor(() => {
            expect(createConnectorMutate).toHaveBeenCalledWith({
                applicationId: 'app-1',
                data: expect.objectContaining({
                    publicationId: 'publication-1',
                    sortOrder: 5
                })
            })
        })
    })

    it('renders connectors and can open create + delete flows (smoke)', async () => {
        const user = userEvent.setup()
        renderWithProviders('/a/app-1/admin/connectors')

        expect(await screen.findByTestId('view-header-title')).toHaveTextContent('connectors.title')
        expect(screen.getByRole('button', { name: 'create' })).toBeEnabled()

        // Card view renders ItemCard
        expect(screen.getByTestId('item-conn-1')).toBeInTheDocument()

        // Trigger create dialog
        await user.click(screen.getByRole('button', { name: 'create' }))
        expect(await screen.findByTestId('entity-form-dialog')).toBeInTheDocument()
        expect(screen.getByTestId('entity-form-title')).toHaveTextContent('Create Connector')
        expect(
            await screen.findByText('Each named connector is one publication source. Add another connector for each source.')
        ).toBeInTheDocument()

        // Execute create flow (covers ConnectorList.handleCreateConnector)
        await user.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => {
            expect(createConnectorMutate).toHaveBeenCalled()
        })
        await waitFor(() => {
            expect(screen.queryByTestId('entity-form-dialog')).not.toBeInTheDocument()
        })

        // Switch to table view to exercise FlowListTable branch
        await user.click(screen.getByRole('button', { name: 'table' }))
        expect(await screen.findByTestId('flow-list-table')).toBeInTheDocument()
        await waitFor(() => {
            expect(screen.queryByRole('dialog', { name: 'Create Connector' })).not.toBeInTheDocument()
        })

        // Trigger actions menu buttons (exercises ConnectorActions wiring + opens delete dialog)
        await user.click(screen.getByRole('button', { name: 'edit' }))
        await user.click(screen.getByRole('button', { name: 'delete' }))

        // Delete dialog should render once openDeleteDialog is called
        await waitFor(() => {
            expect(screen.getByText('Remove publication source?')).toBeInTheDocument()
        })
        expect(
            screen.getByText(
                'Remove “Connector One” from this application? The linked publication and its source metahub will remain unchanged.'
            )
        ).toBeInTheDocument()

        // Confirm delete (covers ConnectorDeleteDialog.handleConfirm + onConfirm)
        await user.click(screen.getByRole('button', { name: 'Remove source' }))
        await waitFor(() => {
            expect(deleteConnectorMutateAsync).toHaveBeenCalledWith({ applicationId: 'app-1', connectorId: 'conn-1' })
        })
    })

    it('keeps the source confirmation open and shows a localized error when removal fails', async () => {
        const user = userEvent.setup()
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        deleteConnectorMutateAsync.mockRejectedValueOnce(new Error('delete failed'))
        try {
            renderWithProviders('/a/app-1/admin/connectors')

            await user.click(screen.getByRole('button', { name: 'table' }))
            await user.click(await screen.findByRole('button', { name: 'delete' }))
            await user.click(await screen.findByRole('button', { name: 'Remove source' }))

            expect(await screen.findByText('Could not remove this source. Try again.')).toBeInTheDocument()
            expect(screen.getByText('Remove publication source?')).toBeInTheDocument()
        } finally {
            consoleError.mockRestore()
        }
    })

    it('submits localized connector update payload from the page action menu', async () => {
        const user = userEvent.setup()
        renderWithProviders('/a/app-1/admin/connectors')

        await user.click(await screen.findByRole('button', { name: 'edit' }))

        await waitFor(() => {
            expect(updateConnectorMutateAsync).toHaveBeenCalledWith({
                applicationId: 'app-1',
                connectorId: 'conn-1',
                data: {
                    name: { en: 'Edited Connector' },
                    description: { en: 'Edited Description' },
                    namePrimaryLocale: 'en',
                    descriptionPrimaryLocale: 'en',
                    sortOrder: 1,
                    expectedVersion: undefined
                }
            })
        })
    })

    it('navigates to the connector admin route from the rendered connector link', async () => {
        const user = userEvent.setup()
        renderWithProviders('/a/app-1/admin/connectors')

        expect(await screen.findByTestId('location-display')).toHaveTextContent('/a/app-1/admin/connectors')

        await user.click(screen.getByRole('button', { name: 'table' }))
        expect(await screen.findByTestId('flow-list-table')).toBeInTheDocument()

        await user.click(screen.getByRole('link', { name: 'Connector One' }))

        await waitFor(() => {
            expect(screen.getByTestId('location-display')).toHaveTextContent('/a/app-1/admin/connector/conn-1')
        })
    })

    it('shows invalid-application empty state when applicationId is missing', async () => {
        renderWithProviders('/connectors')

        expect(await screen.findByTestId('empty-title')).toHaveTextContent('applications:errors.invalidApplication')
    })

    it('shows connection error empty state when pagination hook returns error', async () => {
        mockUsePaginatedResult = {
            ...mockUsePaginatedResult,
            error: new Error('boom')
        }

        renderWithProviders('/a/app-1/admin/connectors')
        expect(await screen.findByTestId('empty-title')).toHaveTextContent('errors.connectionFailed')
    })
})
