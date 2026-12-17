import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    listMetahubs: vi.fn(),
    useMetahubDetails: vi.fn(),
    useMetahubSourceDependencies: vi.fn(),
    useAddMetahubSourceDependency: vi.fn(),
    useUpdateMetahubSourceDependency: vi.fn(),
    usePreviewMetahubSourceDependencyUpdate: vi.fn(),
    useRemoveMetahubSourceDependency: vi.fn(),
    updateSource: vi.fn(),
    previewSourceUpdate: vi.fn(),
    usePublicationsList: vi.fn(),
    usePublicationVersions: vi.fn()
}))

const translate = (key: string, fallback?: string, options?: Record<string, unknown>) => {
    const message = fallback ?? key
    return message.replace(/\{\{(\w+)\}\}/gu, (_match, name: string) => String(options?.[name] ?? ''))
}

vi.mock('react-router-dom', () => ({
    useParams: () => ({ metahubId: '01900000-0000-7000-8000-000000000001' })
}))

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: translate, i18n: { language: 'en', resolvedLanguage: 'en' } })
}))

vi.mock('../../api', () => ({ listMetahubs: mocks.listMetahubs }))

vi.mock('../../hooks', () => ({
    useMetahubDetails: mocks.useMetahubDetails,
    useMetahubSourceDependencies: mocks.useMetahubSourceDependencies,
    useAddMetahubSourceDependency: mocks.useAddMetahubSourceDependency,
    useUpdateMetahubSourceDependency: mocks.useUpdateMetahubSourceDependency,
    usePreviewMetahubSourceDependencyUpdate: mocks.usePreviewMetahubSourceDependencyUpdate,
    useRemoveMetahubSourceDependency: mocks.useRemoveMetahubSourceDependency
}))

vi.mock('../../../publications/hooks/usePublications', () => ({ usePublicationsList: mocks.usePublicationsList }))
vi.mock('../../../publications/hooks/usePublicationVersions', () => ({ usePublicationVersions: mocks.usePublicationVersions }))

vi.mock('@universo-react/template-mui', () => ({
    FlowListTable: ({
        data,
        customColumns,
        renderActions
    }: {
        data: Array<Record<string, unknown>>
        customColumns: Array<{
            id: string
            render?: (row: Record<string, unknown>, index: number) => ReactNode
        }>
        renderActions: (row: Record<string, unknown>) => ReactNode
    }) => (
        <table>
            <tbody>
                {data.map((row, index) => (
                    <tr key={String(row.id)}>
                        {customColumns.map((column) => (
                            <td key={column.id}>{column.render ? column.render(row, index) : String(row[column.id] ?? '')}</td>
                        ))}
                        <td>{renderActions(row)}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    ),
    TemplateMainCard: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    ViewHeaderMUI: ({ title }: { title: string }) => <h1>{title}</h1>
}))

vi.mock('@universo-react/template-mui/components/dialogs', () => ({ ConfirmDeleteDialog: () => null }))
vi.mock('@universo-react/template-mui/dropdowns', async () => {
    const { default: MenuList } = await import('@mui/material/MenuList')
    return {
        DropdownAutocomplete: ({
            options,
            getOptionLabel,
            onChange,
            onInputChange,
            renderInput
        }: {
            options: Array<{ id: string }>
            getOptionLabel: (option: { id: string }) => string
            onChange: (event: unknown, option: { id: string } | null) => void
            onInputChange: (event: unknown, value: string, reason: string) => void
            renderInput: (params: Record<string, unknown>) => ReactNode
        }) => (
            <>
                {renderInput({})}
                {options.map((option) => (
                    <button key={option.id} type='button' onClick={() => onChange({}, option)}>
                        Select {getOptionLabel(option)}
                    </button>
                ))}
                <button type='button' onClick={() => onInputChange({}, 'Another source', 'input')}>
                    Change source search
                </button>
            </>
        ),
        DropdownSelect: ({ children }: { children: ReactNode }) => <MenuList>{children}</MenuList>
    }
})

import MetahubSourcesPage from '../MetahubSourcesPage'

const sourceDependency = {
    id: '01900000-0000-7000-8000-000000000099',
    parentMetahubId: '01900000-0000-7000-8000-000000000001',
    namespace: 'shared.catalog',
    sourceMetahubId: '01900000-0000-7000-8000-000000000002',
    publicationId: '01900000-0000-7000-8000-000000000003',
    publicationVersionId: '01900000-0000-7000-8000-000000000004',
    snapshotHash: 'a'.repeat(64),
    updatePolicy: 'track' as const,
    isRequired: true,
    sortOrder: 2,
    version: 4,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    sourceName: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Astral Systems' } } },
    sourceCodename: null,
    publicationName: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Shared Catalog' } } },
    publicationVersionNumber: 3,
    latestPublicationVersionId: '01900000-0000-7000-8000-000000000005',
    latestPublicationVersionNumber: 4,
    hasUpdate: true,
    availability: 'available' as const
}

describe('MetahubSourcesPage', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mocks.listMetahubs.mockResolvedValue({ items: [], pagination: { total: 0, limit: 100, offset: 0, count: 0, hasMore: false } })
        mocks.useMetahubDetails.mockReturnValue({
            data: { permissions: { manageMetahub: true } },
            isLoading: false,
            isError: false
        })
        mocks.useMetahubSourceDependencies.mockReturnValue({
            data: { items: [sourceDependency] },
            isLoading: false,
            isError: false
        })
        mocks.useAddMetahubSourceDependency.mockReturnValue({ mutateAsync: vi.fn(), isPending: false })
        mocks.updateSource.mockResolvedValue({ item: sourceDependency })
        mocks.previewSourceUpdate.mockResolvedValue({
            previewFingerprint: 'c'.repeat(64),
            changed: true,
            currentVersionNumber: 3,
            targetVersionNumber: 4,
            impact: {
                entities: { added: 0, changed: 0, removed: 0, examples: { added: [], changed: [], removed: [] } },
                fields: {
                    added: 1,
                    changed: 1,
                    removed: 1,
                    examples: { added: ['Ship.role'], changed: ['Ship.speed'], removed: ['Ship.legacyCode'] }
                },
                seedRecords: { added: 1, changed: 0, removed: 0, examples: { added: ['Ship #2'], changed: [], removed: [] } },
                modules: { added: 0, changed: 0, removed: 0, examples: { added: [], changed: [], removed: [] } },
                layouts: { added: 0, changed: 0, removed: 0, examples: { added: [], changed: [], removed: [] } },
                runtimeData: 'destructive_schema_changes',
                localSettings: 'preserved'
            }
        })
        mocks.useUpdateMetahubSourceDependency.mockReturnValue({ mutateAsync: mocks.updateSource, isPending: false })
        mocks.usePreviewMetahubSourceDependencyUpdate.mockReturnValue({
            mutateAsync: mocks.previewSourceUpdate,
            isPending: false
        })
        mocks.useRemoveMetahubSourceDependency.mockReturnValue({ mutateAsync: vi.fn(), isPending: false })
        mocks.usePublicationsList.mockReturnValue({ data: { items: [] }, isLoading: false, isError: false })
        mocks.usePublicationVersions.mockReturnValue({ data: { items: [] }, isLoading: false, isError: false })
    })

    it('shows localized source metadata and tracked update actions without exposing identifiers', () => {
        const queryClient = new QueryClient()
        const { container } = render(
            <QueryClientProvider client={queryClient}>
                <MetahubSourcesPage />
            </QueryClientProvider>
        )

        expect(screen.getByText('Astral Systems')).toBeInTheDocument()
        expect(screen.getByText('Shared Catalog · Version 3')).toBeInTheDocument()
        expect(screen.getByText('Update available: Version 4')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Review update for Astral Systems' })).toBeInTheDocument()
        expect(container.textContent).not.toContain(sourceDependency.id)
        expect(container.textContent).not.toContain(sourceDependency.publicationId)
        expect(container.textContent).not.toContain(sourceDependency.publicationVersionId)
        expect(container.textContent).not.toContain(sourceDependency.latestPublicationVersionId)
    })

    it('previews a tracked source update and applies only the reviewed fingerprint', async () => {
        render(
            <QueryClientProvider client={new QueryClient()}>
                <MetahubSourcesPage />
            </QueryClientProvider>
        )

        fireEvent.click(screen.getByRole('button', { name: 'Review update for Astral Systems' }))

        await waitFor(() => expect(screen.getByText('Review source update: version 3 will be replaced by version 4.')).toBeInTheDocument())
        expect(screen.getByText('Published changes')).toBeInTheDocument()
        expect(screen.getByText('Added: Ship.role')).toBeInTheDocument()
        expect(screen.getByText('Changed: Ship.speed')).toBeInTheDocument()
        expect(screen.getByText('Removed: Ship.legacyCode')).toBeInTheDocument()
        expect(
            screen.getByText(
                'Removed entities or fields may require a destructive decision during application sync. Existing runtime data is not deleted by this source update.'
            )
        ).toBeInTheDocument()
        expect(mocks.previewSourceUpdate).toHaveBeenCalledWith({
            metahubId: '01900000-0000-7000-8000-000000000001',
            dependencyId: sourceDependency.id,
            payload: { expectedVersion: sourceDependency.version, refreshLatest: true }
        })

        fireEvent.click(screen.getByRole('button', { name: 'Apply update' }))

        await waitFor(() =>
            expect(mocks.updateSource).toHaveBeenCalledWith({
                metahubId: '01900000-0000-7000-8000-000000000001',
                dependencyId: sourceDependency.id,
                payload: {
                    expectedVersion: sourceDependency.version,
                    refreshLatest: true,
                    previewFingerprint: 'c'.repeat(64)
                }
            })
        )
        await waitFor(() => expect(screen.getByText('Source updated to the reviewed version.')).toBeInTheDocument())
    })

    it('requires manageMetahub permission before showing the authoring form', () => {
        mocks.useMetahubDetails.mockReturnValue({
            data: { permissions: { manageMetahub: false } },
            isLoading: false,
            isError: false
        })
        render(
            <QueryClientProvider client={new QueryClient()}>
                <MetahubSourcesPage />
            </QueryClientProvider>
        )

        expect(screen.getByText('You need metahub management access to manage sources.')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Add source' })).not.toBeInTheDocument()
    })

    it('clears the selected source and dependent publications when the source search changes', async () => {
        const candidate = {
            id: '01900000-0000-7000-8000-000000000002',
            name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Source Metahub' } } },
            codename: null
        }
        mocks.listMetahubs.mockResolvedValue({
            items: [candidate],
            pagination: { total: 1, limit: 100, offset: 0, count: 1, hasMore: false }
        })

        render(
            <QueryClientProvider client={new QueryClient()}>
                <MetahubSourcesPage />
            </QueryClientProvider>
        )

        await waitFor(() => expect(screen.getByRole('button', { name: 'Select Source Metahub' })).toBeInTheDocument())
        fireEvent.click(screen.getByRole('button', { name: 'Select Source Metahub' }))
        await waitFor(() => expect(mocks.usePublicationsList).toHaveBeenLastCalledWith(candidate.id, { enabled: true }))

        fireEvent.click(screen.getByRole('button', { name: 'Change source search' }))

        await waitFor(() => expect(mocks.usePublicationsList).toHaveBeenLastCalledWith('', { enabled: false }))
    })
})
