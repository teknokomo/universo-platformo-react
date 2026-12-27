import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { createInstance } from 'i18next'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import applicationsEn from '../../i18n/locales/en/applications.json'
import SuiteArchiveImport from '../SuiteArchiveImport'
import { applySuiteArchive, inspectSuiteArchive, previewSuiteArchive } from '../../api/suiteArchiveImport'

vi.mock('../../api/suiteArchiveImport', () => ({
    applySuiteArchive: vi.fn(),
    getSuiteArchiveBlockerTranslationKey: vi.fn(() => 'suiteArchiveImport.blockers.generic'),
    getSuiteArchiveImportErrorTranslationKey: vi.fn(() => 'suiteArchiveImport.errors.unknown'),
    inspectSuiteArchive: vi.fn(),
    isSuiteArchivePreviewReadyToApply: (preview: { status?: string; previewFingerprint?: string } | null, blockers: string[]) =>
        preview?.status === 'ready' && Boolean(preview.previewFingerprint) && blockers.length === 0,
    previewSuiteArchive: vi.fn()
}))

vi.mock('@universo-react/template-mui', () => ({
    TemplateMainCard: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    ViewHeaderMUI: ({ title, description }: { title: string; description: string }) => (
        <header>
            <h1>{title}</h1>
            <p>{description}</p>
        </header>
    ),
    PAGE_CONTENT_GUTTER_MX: 0
}))

vi.mock('@universo-react/template-mui/components/dialogs', () => ({
    StandardDialog: ({ actions, children, open, title }: { actions?: ReactNode; children?: ReactNode; open: boolean; title: string }) =>
        open ? (
            <section role='dialog' aria-label={title}>
                <h2>{title}</h2>
                {children}
                {actions}
            </section>
        ) : null
}))

const applicationIds = ['00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000002'] as const

const createI18n = async () => {
    const i18n = createInstance()
    await i18n.init({
        lng: 'en',
        fallbackLng: false,
        resources: { en: { applications: applicationsEn } },
        ns: ['applications'],
        defaultNS: 'applications'
    })
    return i18n
}

describe('SuiteArchiveImport', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(inspectSuiteArchive).mockResolvedValue({
            applications: [
                {
                    sourceApplicationId: applicationIds[0],
                    applicationKey: 'first-app',
                    applicationSurface: 'runtime',
                    sourceKind: 'application'
                },
                {
                    sourceApplicationId: applicationIds[1],
                    applicationKey: 'second-app',
                    applicationSurface: 'configuration',
                    sourceKind: 'application'
                }
            ],
            metahubCount: 2,
            files: [],
            blockerCodes: []
        })
        vi.mocked(previewSuiteArchive).mockResolvedValue({
            status: 'ready',
            previewFingerprint: 'a'.repeat(64),
            applications: 2,
            runtimeApplications: 1,
            configurationApplications: 1,
            metahubs: 2,
            files: 0,
            ringoProviderLinks: 0,
            destructiveChanges: 0,
            requiresDestructiveConfirmation: false,
            blockerCodes: []
        })
        vi.mocked(applySuiteArchive).mockResolvedValue({ status: 'imported', applicationsImported: 2 })
    })

    it('clears the previous import result when another archived application is selected', async () => {
        const user = userEvent.setup()
        const i18n = await createI18n()

        render(
            <I18nextProvider i18n={i18n}>
                <SuiteArchiveImport />
            </I18nextProvider>
        )

        await user.upload(screen.getByLabelText('Suite archive ZIP file'), new File(['suite'], 'suite.zip', { type: 'application/zip' }))
        await user.click(screen.getByRole('button', { name: 'Inspect archive' }))
        const applicationSelect = await screen.findByRole('combobox', { name: 'Application used for preview' })

        await user.click(screen.getByRole('button', { name: 'Preview clean suite import' }))
        await user.click(screen.getByRole('button', { name: 'Import all applications' }))
        await user.click(screen.getByRole('button', { name: 'Confirm and import' }))
        expect(
            await screen.findByText(
                'Imported 2 archived applications (1 launchable, 1 configuration-only) and restored 2 metahubs as a suite.'
            )
        ).toBeInTheDocument()

        fireEvent.mouseDown(applicationSelect)
        await user.click(await screen.findByRole('option', { name: 'second-app · application' }))
        await user.click(screen.getByRole('button', { name: 'Preview clean suite import' }))

        expect(await screen.findByRole('heading', { name: 'Import preview' })).toBeInTheDocument()
        expect(
            screen.queryByText('Imported 2 archived applications (1 launchable, 1 configuration-only) and restored 2 metahubs as a suite.')
        ).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Import all applications' })).toBeEnabled()
        expect(previewSuiteArchive).toHaveBeenCalledWith(expect.any(File), applicationIds[1])
    })
})
