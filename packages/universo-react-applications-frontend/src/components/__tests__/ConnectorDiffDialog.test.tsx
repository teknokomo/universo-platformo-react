import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConnectorDiffDialog } from '../ConnectorDiffDialog'
import { useApplicationDiff } from '../../hooks/useConnectorSync'

const { activeApplicationLocale } = vi.hoisted(() => ({ activeApplicationLocale: { value: 'en' } }))

vi.mock('../../hooks/useConnectorSync', () => ({
    useApplicationDiff: vi.fn()
}))

vi.mock('react-i18next', async () => {
    const [enModule, ruModule] = await Promise.all([
        import('../../i18n/locales/en/applications.json'),
        import('../../i18n/locales/ru/applications.json')
    ])
    const copyConflictKey = 'connectors.diffDialog.layoutResolution.copyAsApplicationUnavailable'
    const sourceCompositionInvalidKey = 'connectors.diffDialog.sourceCompositionInvalid'
    const copyConflictMessages = {
        en: enModule.default.connectors.diffDialog.layoutResolution.copyAsApplicationUnavailable,
        ru: ruModule.default.connectors.diffDialog.layoutResolution.copyAsApplicationUnavailable
    }
    const sourceCompositionInvalidMessages = {
        en: enModule.default.connectors.diffDialog.sourceCompositionInvalid,
        ru: ruModule.default.connectors.diffDialog.sourceCompositionInvalid
    }

    return {
        initReactI18next: { type: '3rdParty', init: vi.fn() },
        useTranslation: () => ({
            t: (key: string, fallback?: string, params?: Record<string, unknown>) => {
                const locale = activeApplicationLocale.value as 'en' | 'ru'
                const localized =
                    key === copyConflictKey
                        ? copyConflictMessages[locale]
                        : key === sourceCompositionInvalidKey
                        ? sourceCompositionInvalidMessages[locale]
                        : undefined
                const message = localized ?? fallback ?? key
                if (!params) return message
                return Object.entries(params).reduce(
                    (currentMessage, [paramKey, value]) => currentMessage.replace(`{{${paramKey}}}`, String(value)),
                    message
                )
            }
        })
    }
})

afterEach(() => {
    activeApplicationLocale.value = 'en'
})

const baseConnector = {
    id: 'connector-1',
    applicationId: 'app-1',
    name: { en: 'Connector 1' },
    sortOrder: 1,
    createdAt: '2026-03-12T00:00:00.000Z',
    updatedAt: '2026-03-12T00:00:00.000Z'
}

const vlc = (en: string, ru: string) => ({
    _schema: '1',
    _primary: 'en',
    locales: {
        en: { content: en, version: 1, isActive: true },
        ru: { content: ru, version: 1, isActive: true }
    }
})

const testSourceCompositionLock = {
    schemaVersion: 1,
    orderPolicy: 'connector-publication-sort-order-v1',
    sources: [
        {
            connectorId: 'connector-1',
            linkId: 'private-link-id',
            publicationId: 'private-publication-id',
            publicationVersionId: 'private-version-id',
            snapshotHash: 'a'.repeat(64),
            linkVersion: 1,
            connectorSortOrder: 0,
            publicationSortOrder: 0
        }
    ],
    defaultLayoutSourceLinkId: null
} as const

const testSourcePreview = [
    {
        order: 1,
        connectorName: vlc('Primary connector', 'Основной коннектор'),
        metahubName: vlc('Source Metahub', 'Метахаб-источник'),
        metahubCodename: 'source-metahub',
        publicationName: vlc('Public release', 'Публичная публикация'),
        publicationVersionNumber: 7
    }
]

const createDiffQuery = (overrides?: Record<string, unknown>) => {
    const dataOverrides = (overrides?.data as Record<string, unknown> | undefined) ?? {}
    return {
        isLoading: false,
        isFetching: false,
        error: null,
        refetch: vi.fn(),
        ...overrides,
        data: {
            sourceCompositionLock: testSourceCompositionLock,
            applicationVersion: 1,
            sourcePreview: testSourcePreview,
            schemaExists: true,
            diff: {
                hasChanges: true,
                additive: [],
                destructive: [],
                ...((dataOverrides.diff as Record<string, unknown> | undefined) ?? {})
            },
            ...dataOverrides
        }
    } as unknown as ReturnType<typeof useApplicationDiff>
}

describe('ConnectorDiffDialog', () => {
    it.each([
        [
            'APPLICATION_PUBLICATION_SOURCE_GRAPH_INVALID',
            'en',
            'The linked publications cannot be combined safely. Resolve the source conflicts and refresh the preview.'
        ],
        [
            'APPLICATION_PUBLICATION_SOURCE_GRAPH_STALE',
            'ru',
            'Связанные публикации нельзя безопасно объединить. Разрешите конфликты источников и обновите предварительный просмотр.'
        ]
    ])('shows localized source conflict guidance for %s in %s', (code, locale, message) => {
        activeApplicationLocale.value = locale
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                error: { response: { data: { code } } }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing={false}
                uiLocale={locale}
            />
        )

        expect(screen.getByRole('alert')).toHaveTextContent(message)
        expect(screen.queryByText('Failed to load schema changes')).not.toBeInTheDocument()
    })

    it('previews exact publication source labels and explains that links are read-only', () => {
        vi.mocked(useApplicationDiff).mockReturnValue(createDiffQuery())

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing={false}
                uiLocale='en'
            />
        )

        expect(screen.getByText('Linked publication sources')).toBeInTheDocument()
        expect(
            screen.getByText(
                'These are read-only links. Applying sync materializes the published revisions in this application and does not change the source metahubs.'
            )
        ).toBeInTheDocument()
        expect(screen.getByText('Source Metahub')).toBeInTheDocument()
        expect(screen.getByText('Public release · Version 7 · Primary connector')).toBeInTheDocument()
        expect(screen.queryByText('source-metahub')).not.toBeInTheDocument()
        expect(screen.queryByText('private-link-id')).not.toBeInTheDocument()
        expect(screen.queryByText('private-publication-id')).not.toBeInTheDocument()
        expect(screen.queryByText('private-version-id')).not.toBeInTheDocument()
    })

    it('shows active-revision tracking and readable pinned dependency relationships', () => {
        const dependency = {
            sourceId: 'dependency-source-id',
            namespace: 'shared-core',
            sourceMetahubId: 'dependency-metahub-id',
            publicationId: 'dependency-publication-id',
            publicationVersionId: 'dependency-version-id',
            snapshotHash: 'b'.repeat(64),
            required: true
        }
        const sourceGraphLock = {
            schemaVersion: 1,
            orderPolicy: 'connector-publication-topological-order-v1',
            defaultLayoutSourceLinkId: null,
            sources: [
                {
                    ...dependency,
                    owner: { kind: 'platform', id: 'dependency-owner-id' },
                    dependencies: [],
                    origin: { kind: 'dependency' },
                    accessState: 'available',
                    updatePolicy: 'pinned'
                },
                {
                    sourceId: 'root-source-id',
                    namespace: 'root-content',
                    owner: { kind: 'user', id: 'root-owner-id' },
                    sourceMetahubId: 'root-metahub-id',
                    publicationId: 'private-publication-id',
                    publicationVersionId: 'private-version-id',
                    snapshotHash: 'a'.repeat(64),
                    dependencies: [dependency],
                    origin: {
                        kind: 'connector',
                        connectorId: 'connector-1',
                        linkId: 'private-link-id',
                        connectorSortOrder: 0,
                        publicationSortOrder: 0
                    },
                    accessState: 'available',
                    updatePolicy: 'pinned'
                }
            ]
        }
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    sourceCompositionLock: { ...testSourceCompositionLock, sourceGraphLock }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing={false}
                uiLocale='en'
            />
        )

        expect(screen.getByText('Available')).toBeInTheDocument()
        expect(screen.getByText('Tracks the active publication between previews; sync pins the version shown above.')).toBeInTheDocument()
        expect(screen.getByText('Depends on pinned sources: shared-core')).toBeInTheDocument()
        expect(screen.queryByText('dependency-source-id')).not.toBeInTheDocument()
        expect(screen.queryByText('dependency-publication-id')).not.toBeInTheDocument()
    })

    it('applies safe changes with confirmDestructive=false', async () => {
        const onSync = vi.fn().mockResolvedValue(undefined)
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: true,
                    diff: {
                        hasChanges: true,
                        additive: ['add column'],
                        destructive: []
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={onSync}
                isSyncing={false}
                uiLocale='en'
            />
        )

        await userEvent.click(screen.getByRole('button', { name: 'Apply Changes' }))

        expect(onSync).toHaveBeenCalledWith(false, undefined, undefined, testSourceCompositionLock, 1)
    })

    it('offers safe-only and destructive apply actions when destructive changes exist', async () => {
        const safeSync = vi.fn().mockResolvedValue(undefined)
        const destructiveSync = vi.fn().mockResolvedValue(undefined)

        vi.mocked(useApplicationDiff)
            .mockReturnValueOnce(
                createDiffQuery({
                    data: {
                        schemaExists: true,
                        diff: {
                            hasChanges: true,
                            additive: ['safe change'],
                            destructive: ['drop column']
                        }
                    }
                })
            )
            .mockReturnValueOnce(
                createDiffQuery({
                    data: {
                        schemaExists: true,
                        diff: {
                            hasChanges: true,
                            additive: ['safe change'],
                            destructive: ['drop column']
                        }
                    }
                })
            )

        const { rerender } = render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={safeSync}
                isSyncing={false}
                uiLocale='en'
            />
        )

        await userEvent.click(screen.getByRole('button', { name: 'Apply Safe Changes Only' }))
        expect(safeSync).toHaveBeenCalledWith(false, undefined, undefined, testSourceCompositionLock, 1)

        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: true,
                    diff: {
                        hasChanges: true,
                        additive: ['safe change'],
                        destructive: ['drop column']
                    }
                }
            })
        )

        rerender(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={destructiveSync}
                isSyncing={false}
                uiLocale='en'
            />
        )

        await userEvent.click(screen.getByRole('button', { name: 'Apply Including Destructive' }))
        expect(destructiveSync).toHaveBeenCalledWith(true, undefined, undefined, testSourceCompositionLock, 1)
    })

    it('requires an explicit layout conflict policy before enabling sync for structured layout conflicts', async () => {
        const onSync = vi.fn().mockResolvedValue(undefined)
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: true,
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: [],
                        details: {
                            layoutChanges: [
                                {
                                    type: 'LAYOUT_CONFLICT',
                                    scope: 'global',
                                    sourceLayoutId: 'layout-source-1',
                                    applicationLayoutId: 'layout-app-1',
                                    title: { en: 'Homepage' },
                                    message: 'Conflict detected.'
                                }
                            ]
                        }
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={onSync}
                isSyncing={false}
                uiLocale='en'
            />
        )

        const applyButton = screen.getByRole('button', { name: 'Apply Changes' })
        expect(applyButton).toBeDisabled()

        await userEvent.click(screen.getAllByRole('combobox')[0])
        await userEvent.click(screen.getByRole('option', { name: 'Keep the application layout' }))

        expect(applyButton).toBeEnabled()

        await userEvent.click(applyButton)

        expect(onSync).toHaveBeenCalledWith(
            false,
            {
                default: 'keep_local'
            },
            undefined,
            testSourceCompositionLock,
            1
        )
    })

    it('explains when a required Entity binding cannot become application-owned and only offers safe resolutions', async () => {
        const onSync = vi.fn().mockResolvedValue(undefined)
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: true,
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: [],
                        details: {
                            layoutChanges: [
                                {
                                    type: 'LAYOUT_CONFLICT',
                                    scope: 'global',
                                    sourceLayoutId: 'layout-source-hero',
                                    applicationLayoutId: 'layout-app-hero',
                                    title: { en: 'Homepage' },
                                    message: 'Both layout versions changed.',
                                    recommendedResolution: 'keep_local',
                                    copyAsApplicationUnavailable: true
                                }
                            ]
                        }
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={onSync}
                isSyncing={false}
                uiLocale='en'
            />
        )

        expect(
            screen.getByText(
                'This layout contains a widget with Entity-backed content that cannot become application-owned content. Keep the application layout or skip this source update.'
            )
        ).toBeInTheDocument()

        await userEvent.click(screen.getAllByRole('combobox')[0]!)
        expect(screen.queryByRole('option', { name: 'Copy metahub source as a new application layout' })).not.toBeInTheDocument()
        await userEvent.click(screen.getByRole('option', { name: 'Keep the application layout' }))

        const applyButton = screen.getByRole('button', { name: 'Apply Changes' })
        expect(applyButton).toBeEnabled()
        await userEvent.click(applyButton)
        expect(onSync).toHaveBeenCalledWith(false, { default: 'keep_local' }, undefined, testSourceCompositionLock, 1)
    })

    it.each(['en', 'ru'] as const)('shows the localized copy conflict and refreshes the diff after a %s sync rejection', async (locale) => {
        activeApplicationLocale.value = locale
        const refetch = vi.fn().mockResolvedValue(undefined)
        const onSync = vi.fn().mockRejectedValue({
            response: {
                data: {
                    error: 'APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT',
                    message: 'This layout contains entity-backed data and cannot be copied.'
                }
            }
        })
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                refetch,
                data: {
                    schemaExists: true,
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: [],
                        details: {
                            layoutChanges: [
                                {
                                    type: 'LAYOUT_CONFLICT',
                                    scope: 'global',
                                    sourceLayoutId: 'layout-source-hero',
                                    applicationLayoutId: 'layout-app-hero',
                                    title: { en: 'Homepage' },
                                    message: 'Both layout versions changed.',
                                    recommendedResolution: 'keep_local',
                                    copyAsApplicationUnavailable: true
                                }
                            ]
                        }
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={onSync}
                isSyncing={false}
                uiLocale={locale}
            />
        )

        await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))
        await userEvent.click(screen.getAllByRole('combobox')[0]!)
        await userEvent.click(screen.getByRole('option', { name: 'Keep the application layout' }))
        await userEvent.click(screen.getByRole('button', { name: 'Apply Changes' }))

        expect(onSync).toHaveBeenCalledWith(false, { default: 'keep_local' }, undefined, testSourceCompositionLock, 1)
        const expectedMessage =
            locale === 'ru'
                ? 'В этом макете есть виджет с содержимым из Сущности, которое нельзя передать в собственность приложения. Сохраните макет приложения или пропустите это обновление источника.'
                : 'This layout contains a widget with Entity-backed content that cannot become application-owned content. Keep the application layout or skip this source update.'
        await waitFor(() => expect(screen.getAllByText(expectedMessage, { exact: true }).length).toBeGreaterThanOrEqual(2))
        expect(screen.queryByText('This layout contains entity-backed data and cannot be copied.')).not.toBeInTheDocument()
        await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2))
    })

    it('uses a human-readable fallback when a layout diff has no title', () => {
        const sourceLayoutId = '018f8a78-7b8f-7c1d-a111-2222333344c1'
        const applicationLayoutId = '018f8a78-7b8f-7c1d-a111-2222333344c2'
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: true,
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: [],
                        details: {
                            layoutChanges: [
                                {
                                    type: 'LAYOUT_WARNING',
                                    scope: 'global',
                                    sourceLayoutId,
                                    applicationLayoutId,
                                    message: 'Review this layout.'
                                }
                            ]
                        }
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing={false}
                uiLocale='en'
            />
        )

        expect(screen.getByText('Application layout')).toBeInTheDocument()
        expect(screen.queryByText(sourceLayoutId)).not.toBeInTheDocument()
        expect(screen.queryByText(applicationLayoutId)).not.toBeInTheDocument()
        expect(screen.getByText('Layout scope: Global layout')).toBeInTheDocument()
    })

    it('disables sync actions while syncing is in progress', () => {
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: true,
                    diff: {
                        hasChanges: true,
                        additive: ['safe change'],
                        destructive: ['drop column']
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing
                uiLocale='en'
            />
        )

        expect(screen.getByRole('button', { name: 'Apply Safe Changes Only' })).toBeDisabled()
        expect(screen.getByRole('button', { name: 'Loading...' })).toBeDisabled()
    })

    it('renders predefined TABLE child field values in schema creation preview', async () => {
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: false,
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: [],
                        details: {
                            create: {
                                tables: [
                                    {
                                        id: 'object-1',
                                        codename: 'Resources',
                                        tableName: 'obj_resources',
                                        fields: [
                                            {
                                                id: 'field-name',
                                                codename: 'Name',
                                                dataType: 'STRING',
                                                isRequired: true,
                                                parentComponentId: null
                                            },
                                            {
                                                id: 'field-table',
                                                codename: 'NestedResources',
                                                dataType: 'TABLE',
                                                isRequired: false,
                                                parentComponentId: null
                                            },
                                            {
                                                id: 'field-child-name',
                                                codename: 'NestedTitle',
                                                dataType: 'STRING',
                                                isRequired: true,
                                                parentComponentId: 'field-table'
                                            },
                                            {
                                                id: 'field-child-amount',
                                                codename: 'NestedAmount',
                                                dataType: 'NUMBER',
                                                isRequired: false,
                                                parentComponentId: 'field-table'
                                            }
                                        ],
                                        recordsCount: 1,
                                        recordsPreview: [
                                            {
                                                id: 'row-1',
                                                sortOrder: 0,
                                                data: {
                                                    Name: {
                                                        _schema: '1',
                                                        _primary: 'ru',
                                                        locales: {
                                                            ru: {
                                                                content: 'Лимонад',
                                                                version: 1,
                                                                isActive: true
                                                            }
                                                        }
                                                    },
                                                    NestedResources: [
                                                        {
                                                            NestedTitle: {
                                                                _schema: '1',
                                                                _primary: 'ru',
                                                                locales: {
                                                                    ru: {
                                                                        content: 'Чистая вода',
                                                                        version: 1,
                                                                        isActive: true
                                                                    }
                                                                }
                                                            },
                                                            NestedAmount: 0.7
                                                        },
                                                        {
                                                            NestedTitle: {
                                                                _schema: '1',
                                                                _primary: 'ru',
                                                                locales: {
                                                                    ru: {
                                                                        content: 'Сахар',
                                                                        version: 1,
                                                                        isActive: true
                                                                    }
                                                                }
                                                            },
                                                            NestedAmount: 0.2
                                                        }
                                                    ]
                                                }
                                            }
                                        ]
                                    }
                                ]
                            }
                        }
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing={false}
                uiLocale='ru'
                schemaStatus='draft'
            />
        )

        await userEvent.click(screen.getByText('Resources'))

        expect(screen.getByText('Чистая вода, Сахар')).toBeInTheDocument()
        expect(screen.getByText('0.7, 0.2')).toBeInTheDocument()
    })

    it('renders direct child preview values safely when parent lookup metadata is missing', async () => {
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: false,
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: [],
                        details: {
                            create: {
                                tables: [
                                    {
                                        id: 'object-1',
                                        codename: 'Resources',
                                        tableName: 'obj_resources',
                                        fields: [
                                            {
                                                id: 'field-child-name',
                                                codename: 'NestedTitle',
                                                dataType: 'STRING',
                                                isRequired: true,
                                                parentComponentId: 'missing-parent'
                                            }
                                        ],
                                        recordsCount: 1,
                                        recordsPreview: [
                                            {
                                                id: 'row-1',
                                                sortOrder: 0,
                                                data: {
                                                    NestedTitle: {
                                                        _schema: '1',
                                                        _primary: 'ru',
                                                        locales: {
                                                            ru: {
                                                                content: 'Чистая вода',
                                                                version: 1,
                                                                isActive: true
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        ]
                                    }
                                ]
                            }
                        }
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing={false}
                uiLocale='ru'
                schemaStatus='draft'
            />
        )

        await userEvent.click(screen.getByText('Resources'))

        expect(screen.getByText('Чистая вода')).toBeInTheDocument()
    })

    it('renders full entity groups with localized labels in schema creation preview', async () => {
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: false,
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: [],
                        summaryKey: 'schema.create.summary',
                        summaryParams: { entitiesCount: 2, tablesCount: 1 },
                        details: {
                            create: {
                                entityGroups: [
                                    {
                                        kindKey: 'hub',
                                        typeName: vlc('Hubs', 'Хабы'),
                                        typeCodename: vlc('Hub', 'Хаб'),
                                        entities: [
                                            {
                                                id: 'hub-1',
                                                kind: 'hub',
                                                name: vlc('Learning', 'Обучение'),
                                                codename: vlc('Learning', 'Обучение'),
                                                fields: [],
                                                recordsCount: 0,
                                                recordsPreview: [],
                                                metrics: [{ key: 'linkedEntities', count: 2 }]
                                            }
                                        ]
                                    },
                                    {
                                        kindKey: 'page',
                                        typeName: vlc('Pages', 'Страницы'),
                                        typeCodename: vlc('Page', 'Страница'),
                                        entities: [
                                            {
                                                id: 'page-1',
                                                kind: 'page',
                                                name: vlc('Welcome', 'Добро пожаловать'),
                                                codename: vlc('LearnerHome', 'ДоброПожаловать'),
                                                fields: [],
                                                recordsCount: 0,
                                                recordsPreview: [],
                                                metrics: [{ key: 'blocks', count: 2 }]
                                            }
                                        ]
                                    },
                                    {
                                        kindKey: 'object',
                                        typeName: vlc('Objects', 'Каталоги'),
                                        typeCodename: vlc('Object', 'Каталог'),
                                        entities: [
                                            {
                                                id: 'object-1',
                                                kind: 'object',
                                                name: vlc('Classes', 'Классы'),
                                                codename: vlc('Classes', 'Классы'),
                                                fields: [
                                                    {
                                                        id: 'field-name',
                                                        codename: vlc('Name', 'Название'),
                                                        name: vlc('Name', 'Название'),
                                                        dataType: 'STRING',
                                                        isRequired: true,
                                                        parentComponentId: null
                                                    }
                                                ],
                                                recordsCount: 1,
                                                recordsPreview: [
                                                    {
                                                        id: 'row-1',
                                                        sortOrder: 0,
                                                        data: {
                                                            Name: vlc('Learning Design Cohort', 'Когорта учебного дизайна')
                                                        }
                                                    }
                                                ],
                                                metrics: [
                                                    { key: 'fields', count: 1 },
                                                    { key: 'elements', count: 1 }
                                                ]
                                            }
                                        ]
                                    },
                                    {
                                        kindKey: 'set',
                                        typeName: vlc('Sets', 'Наборы'),
                                        typeCodename: vlc('Set', 'Набор'),
                                        entities: [
                                            {
                                                id: 'set-1',
                                                kind: 'set',
                                                name: vlc('LMS Settings', 'Настройки LMS'),
                                                codename: vlc('LmsConfiguration', 'НастройкиLMS'),
                                                fields: [],
                                                recordsCount: 0,
                                                recordsPreview: [],
                                                metrics: [{ key: 'constants', count: 2 }]
                                            }
                                        ]
                                    },
                                    {
                                        kindKey: 'enumeration',
                                        typeName: vlc('Enumerations', 'Перечисления'),
                                        typeCodename: vlc('Enumeration', 'Перечисление'),
                                        entities: [
                                            {
                                                id: 'enum-1',
                                                kind: 'enumeration',
                                                name: vlc('Module Status', 'Статус модуля'),
                                                codename: vlc('ModuleStatus', 'СтатусМодуля'),
                                                fields: [],
                                                recordsCount: 0,
                                                recordsPreview: [],
                                                metrics: [{ key: 'values', count: 3 }]
                                            }
                                        ]
                                    }
                                ]
                            }
                        }
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing={false}
                uiLocale='ru'
                schemaStatus='draft'
            />
        )

        expect(screen.getByText('Entities to be created')).toBeInTheDocument()
        expect(screen.getByText('Хабы')).toBeInTheDocument()
        expect(screen.getAllByText('2 linked entities').length).toBeGreaterThan(0)
        expect(screen.getByText('Страницы')).toBeInTheDocument()
        expect(screen.getByText('Страница')).toBeInTheDocument()
        expect(screen.getByText('ДоброПожаловать')).toBeInTheDocument()
        expect(screen.getAllByText('2 blocks').length).toBeGreaterThan(0)
        expect(screen.getByText('Каталоги')).toBeInTheDocument()
        expect(screen.getByText('Наборы')).toBeInTheDocument()
        expect(screen.getAllByText('2 constants').length).toBeGreaterThan(0)
        expect(screen.getByText('Перечисления')).toBeInTheDocument()
        expect(screen.getAllByText('3 values').length).toBeGreaterThan(0)
        expect(screen.queryByText('0 fields, 0 elements')).not.toBeInTheDocument()
        const localizedClassLabels = screen.getAllByText('Классы')
        expect(localizedClassLabels.length).toBeGreaterThanOrEqual(2)
        await userEvent.click(localizedClassLabels[0])
        expect(screen.getAllByText('Название').length).toBeGreaterThan(0)
        expect(screen.getByText('Когорта учебного дизайна')).toBeInTheDocument()
    })

    it('uses primary VLC labels in schema creation preview when localized labels are disabled', () => {
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: false,
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: [],
                        details: {
                            create: {
                                entityGroups: [
                                    {
                                        kindKey: 'object',
                                        typeName: vlc('Objects', 'Каталоги'),
                                        typeCodename: vlc('Object', 'Каталог'),
                                        entities: [
                                            {
                                                id: 'object-1',
                                                kind: 'object',
                                                name: vlc('Classes', 'Классы'),
                                                codename: vlc('Classes', 'Классы'),
                                                fields: [],
                                                recordsCount: 0,
                                                recordsPreview: []
                                            }
                                        ]
                                    }
                                ]
                            }
                        }
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={vi.fn()}
                isSyncing={false}
                uiLocale='ru'
                schemaStatus='draft'
                useLocalizedSchemaDiffLabels={false}
            />
        )

        expect(screen.getByText('Objects')).toBeInTheDocument()
        expect(screen.getAllByText('Classes').length).toBeGreaterThan(0)
        expect(screen.queryByText('Каталоги')).not.toBeInTheDocument()
        expect(screen.queryByText('Классы')).not.toBeInTheDocument()
    })

    it('requires acknowledgement before first-time optional workspace enablement', async () => {
        const onSync = vi.fn().mockResolvedValue(undefined)
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: false,
                    workspaceMode: {
                        policy: 'optional',
                        requested: null,
                        applicationWorkspacesEnabled: false,
                        effectiveWorkspacesEnabled: false,
                        schemaAlreadyInstalled: false,
                        requiresAcknowledgement: true,
                        canChoose: true
                    },
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: []
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={onSync}
                isSyncing={false}
                uiLocale='en'
                schemaStatus='draft'
            />
        )

        await userEvent.click(screen.getByRole('radio', { name: 'Create application workspaces' }))
        const applyButton = screen.getByRole('button', { name: 'Create Schema' })
        expect(applyButton).toBeDisabled()

        await userEvent.click(
            screen.getByRole('checkbox', {
                name: 'I understand that workspaces cannot be turned off after they are enabled for this application.'
            })
        )
        expect(applyButton).toBeEnabled()

        await userEvent.click(applyButton)

        expect(onSync).toHaveBeenCalledWith(
            false,
            undefined,
            {
                workspaceModeRequested: 'enabled',
                acknowledgeIrreversibleWorkspaceEnablement: true
            },
            testSourceCompositionLock,
            1
        )
    })

    it('locks workspace mode on without acknowledgement when required publication policy enables workspaces', async () => {
        const onSync = vi.fn().mockResolvedValue(undefined)
        vi.mocked(useApplicationDiff).mockReturnValue(
            createDiffQuery({
                data: {
                    schemaExists: false,
                    workspaceMode: {
                        policy: 'required',
                        requested: 'enabled',
                        applicationWorkspacesEnabled: false,
                        effectiveWorkspacesEnabled: true,
                        schemaAlreadyInstalled: false,
                        requiresAcknowledgement: false,
                        canChoose: false
                    },
                    diff: {
                        hasChanges: true,
                        additive: [],
                        destructive: []
                    }
                }
            })
        )

        render(
            <ConnectorDiffDialog
                open
                connector={baseConnector}
                applicationId='app-1'
                onClose={vi.fn()}
                onSync={onSync}
                isSyncing={false}
                uiLocale='en'
                schemaStatus='draft'
            />
        )

        const applyButton = screen.getByRole('button', { name: 'Create Schema' })
        expect(applyButton).toBeEnabled()
        expect(screen.queryByRole('checkbox', { name: /workspaces cannot be turned off/i })).not.toBeInTheDocument()
        expect(screen.getByRole('switch', { name: 'Application workspaces are enabled by the source metahub' })).toBeDisabled()
        expect(
            screen.getByText(
                'Application workspaces are enabled because the source metahub requires workspace-isolated application data. The schema will be created with workspace isolation automatically.'
            )
        ).toBeInTheDocument()

        await userEvent.click(applyButton)

        expect(onSync).toHaveBeenCalledWith(
            false,
            undefined,
            {
                workspaceModeRequested: 'enabled'
            },
            testSourceCompositionLock,
            1
        )
    })
})
