import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Page } from '@playwright/test'
import type { ApiContext } from '../mmoomm-app-export/shared'
import enCommonLocale from '../../../../../packages/universo-react-i18n/src/locales/en/core/common.json'
import ruCommonLocale from '../../../../../packages/universo-react-i18n/src/locales/ru/core/common.json'
import enMetahubLocale from '../../../../../packages/universo-react-metahubs-frontend/src/i18n/locales/en/metahubs.json'
import ruMetahubLocale from '../../../../../packages/universo-react-metahubs-frontend/src/i18n/locales/ru/metahubs.json'

const componentLocales = {
    en: enMetahubLocale.components,
    ru: ruMetahubLocale.components
} as const

const commonLocales = {
    en: enCommonLocale.common,
    ru: ruCommonLocale.common
} as const

const getComponentFormLabels = (locale: 'en' | 'ru') => {
    const components = componentLocales[locale]
    return {
        pageTitle: components.title,
        dialog: components.createDialog.title,
        name: commonLocales[locale].fields.name,
        dataType: components.dataType,
        required: components.isRequiredLabel,
        codename: components.codename,
        typeSettings: components.typeSettings.title,
        dataTypeOptions: components.dataTypeOptions,
        numberPrecision: components.typeSettings.number.precision,
        numberScale: components.typeSettings.number.scale,
        stringMaxLength: components.typeSettings.string.maxLength
    }
}

const mocks = vi.hoisted(() => {
    const expectMock = Object.assign(
        vi.fn((actual: unknown, message?: string) => ({
            toBe: (expected: unknown) => {
                if (actual !== expected) throw new Error(message ?? `Expected ${String(actual)} to equal ${String(expected)}`)
            },
            toBeEnabled: async () => undefined,
            toBeVisible: async () => undefined,
            toHaveCount: async () => undefined
        })),
        {
            poll: vi.fn((callback: () => Promise<unknown>) => ({
                toBe: async (expected: unknown) => {
                    const actual = await callback()
                    if (actual !== expected) throw new Error(`Expected polled value ${String(actual)} to equal ${String(expected)}`)
                }
            }))
        }
    )

    return {
        apiGet: vi.fn(),
        expect: expectMock,
        fillLocalizedInlineField: vi.fn(async () => undefined),
        parseJsonResponse: vi.fn(async () => ({ id: 'component-id' })),
        readCodenameText: vi.fn((value: unknown) => (typeof value === 'string' ? value : '')),
        waitForMutation: vi.fn(async () => ({ ok: true }))
    }
})

vi.mock('../../fixtures/test', () => ({ expect: mocks.expect }))
vi.mock('../backend/api-session.mjs', () => ({
    createComponent: vi.fn(),
    createRecord: vi.fn(),
    deleteMetahub: vi.fn(),
    getMetahubEntity: vi.fn(),
    listFixedValues: vi.fn(),
    listMetahubs: vi.fn(),
    listObjectCollections: vi.fn(),
    listOptionLists: vi.fn(),
    listOptionValues: vi.fn(),
    listValueGroups: vi.fn(),
    updateComponent: vi.fn(),
    updateMetahubEntityConfig: vi.fn()
}))
vi.mock('../backend/run-manifest.mjs', () => ({ recordCreatedMetahub: vi.fn() }))
vi.mock('../browser/network', () => ({ waitForSettledMutationResponse: mocks.waitForMutation }))
vi.mock('../browser/runtimeUx', () => ({ expectSemanticFieldControls: vi.fn() }))
vi.mock('@universo-react/utils', () => ({ buildVLC: vi.fn(), createCodenameVLC: vi.fn() }))
vi.mock('../mmoomm-app-export/shared', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../mmoomm-app-export/shared')>()
    return {
        ...actual,
        apiGet: mocks.apiGet,
        fillLocalizedInlineField: mocks.fillLocalizedInlineField,
        parseJsonResponse: mocks.parseJsonResponse,
        readCodenameText: mocks.readCodenameText
    }
})

import { createObjectComponentsThroughBrowser } from '../mmoomm-app-export/metahub-authoring'

type LocatorCall = { action: string; locator: string; value?: string }

type FakeLocator = {
    check: () => Promise<void>
    click: () => Promise<void>
    fill: (value: string) => Promise<void>
    first: () => FakeLocator
    getAttribute: (name: string) => Promise<string | null>
    getByLabel: (name: string) => FakeLocator
    getByRole: (role: string, options?: { name?: string }) => FakeLocator
    getByTestId: (name: string) => FakeLocator
    getByText: (text: string, options?: { exact?: boolean }) => FakeLocator
    isChecked: () => Promise<boolean>
    isEnabled: () => Promise<boolean>
    uncheck: () => Promise<void>
}

type FakePage = FakeLocator & {
    goto: (url: string, options?: { timeout?: number; waitUntil?: string }) => Promise<void>
    locator: (selector: string) => FakeLocator
}

type RequiredSwitchBehavior = {
    checked: boolean
    failedActionsWithoutStateChange: number
}

const createLocator = (label: string, calls: LocatorCall[], locale: string, requiredSwitch: RequiredSwitchBehavior): FakeLocator => {
    const locator: FakeLocator = {
        check: async () => {
            calls.push({ action: 'check', locator: label })
            if (!label.startsWith('switch:')) return
            if (requiredSwitch.failedActionsWithoutStateChange > 0) {
                requiredSwitch.failedActionsWithoutStateChange -= 1
                throw new Error('The switch state did not change')
            }
            requiredSwitch.checked = true
        },
        click: async () => calls.push({ action: 'click', locator: label }),
        fill: async (value) => calls.push({ action: 'fill', locator: label, value }),
        first: () => locator,
        getAttribute: async (name) => {
            if (name === 'lang' && label === 'html') return locale
            if (name === 'aria-expanded') return 'false'
            return null
        },
        getByLabel: (name) => {
            calls.push({ action: 'locate-label', locator: name })
            return createLocator(`label:${name}`, calls, locale, requiredSwitch)
        },
        getByRole: (role, options) => {
            calls.push({ action: 'locate-role', locator: `${role}:${options?.name ?? ''}` })
            return createLocator(`${role}:${options?.name ?? ''}`, calls, locale, requiredSwitch)
        },
        getByTestId: (name) => createLocator(`testid:${name}`, calls, locale, requiredSwitch),
        getByText: (text) => {
            calls.push({ action: 'locate-text', locator: text })
            return createLocator(`text:${text}`, calls, locale, requiredSwitch)
        },
        isChecked: async () => (label.startsWith('switch:') ? requiredSwitch.checked : true),
        isEnabled: async () => true,
        uncheck: async () => {
            calls.push({ action: 'uncheck', locator: label })
            if (label.startsWith('switch:')) requiredSwitch.checked = false
        }
    }
    return locator
}

const createPage = (
    locale: string,
    calls: LocatorCall[],
    requiredSwitch: RequiredSwitchBehavior = { checked: true, failedActionsWithoutStateChange: 0 }
): Page => {
    const page = createLocator('page', calls, locale, requiredSwitch) as FakePage
    page.goto = async (url) => {
        calls.push({ action: 'goto', locator: url })
    }
    page.locator = (selector) => createLocator(selector, calls, locale, requiredSwitch)
    return page as unknown as Page
}

describe('MMOOMM component browser authoring', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(mocks.apiGet).mockResolvedValue({
            ok: true,
            json: async () => ({ items: [{ codename: 'FuelCapacity' }, { codename: 'ManufacturedAt' }] })
        })
    })

    it.each([{ locale: 'en' as const }, { locale: 'ru' as const }])(
        'opens locale-backed Type Settings and fills the requested precision in $locale',
        async ({ locale }) => {
            const calls: LocatorCall[] = []
            const page = createPage(locale, calls)
            const labels = getComponentFormLabels(locale)
            const component = { codename: 'FuelCapacity', dataType: 'NUMBER' as const, precision: 12, scale: 2, required: true }

            await createObjectComponentsThroughBrowser(page, {} as ApiContext, 'metahub-id', 'object-id', [
                component,
                { codename: 'ManufacturedAt', dataType: 'DATE', required: false }
            ])

            expect(vi.mocked(mocks.fillLocalizedInlineField).mock.calls[0]?.[2]).toBe(labels.name)
            expect(calls.filter((call) => call.action === 'locate-text' && call.locator === labels.pageTitle)).toHaveLength(2)
            expect(calls).toContainEqual({ action: 'locate-role', locator: `dialog:${labels.dialog}` })
            expect(calls).toContainEqual({ action: 'locate-label', locator: labels.dataType })
            expect(calls).toContainEqual({ action: 'locate-role', locator: `option:${labels.dataTypeOptions.number}` })
            expect(calls).toContainEqual({ action: 'locate-role', locator: `switch:${labels.required}` })
            expect(calls).toContainEqual({ action: 'locate-label', locator: labels.codename })
            const sectionClick = calls.findIndex((call) => call.action === 'click' && call.locator === `button:${labels.typeSettings}`)
            const precisionFill = calls.findIndex(
                (call) => call.action === 'fill' && call.locator === `label:${labels.numberPrecision}` && call.value === '12'
            )
            const scaleFill = calls.findIndex(
                (call) => call.action === 'fill' && call.locator === `label:${labels.numberScale}` && call.value === '2'
            )

            expect(sectionClick).toBeGreaterThanOrEqual(0)
            expect(precisionFill).toBeGreaterThan(sectionClick)
            expect(scaleFill).toBeGreaterThan(precisionFill)
        }
    )

    it.each([{ locale: 'en' as const }, { locale: 'ru' as const }])(
        'uses locale-backed dialog selectors and clears the string limit in $locale',
        async ({ locale }) => {
            const calls: LocatorCall[] = []
            const page = createPage(locale, calls)
            const labels = getComponentFormLabels(locale)

            await createObjectComponentsThroughBrowser(page, {} as ApiContext, 'metahub-id', 'object-id', [
                { codename: 'FuelCapacity', dataType: 'STRING', required: true }
            ])

            expect(vi.mocked(mocks.fillLocalizedInlineField).mock.calls[0]?.[2]).toBe(labels.name)
            expect(calls).toContainEqual({ action: 'locate-role', locator: `dialog:${labels.dialog}` })
            expect(calls).toContainEqual({ action: 'locate-label', locator: labels.dataType })
            expect(calls).toContainEqual({ action: 'locate-role', locator: `option:${labels.dataTypeOptions.string}` })
            expect(calls).toContainEqual({ action: 'locate-role', locator: `switch:${labels.required}` })
            expect(calls).toContainEqual({ action: 'locate-label', locator: labels.codename })
            expect(calls).toContainEqual({ action: 'fill', locator: `label:${labels.stringMaxLength}`, value: '' })
        }
    )

    it('retries a required switch after the first UI action leaves its state unchanged', async () => {
        const calls: LocatorCall[] = []
        const page = createPage('en', calls, { checked: false, failedActionsWithoutStateChange: 1 })
        vi.mocked(mocks.apiGet).mockResolvedValue({ ok: true, json: async () => ({ items: [{ codename: 'RequestFingerprint' }] }) })

        await createObjectComponentsThroughBrowser(page, {} as ApiContext, 'metahub-id', 'object-id', [
            { codename: 'RequestFingerprint', dataType: 'STRING', required: true }
        ])

        expect(
            calls.filter((call) => call.action === 'check' && call.locator === 'switch:Required'),
            'the helper retries only while the switch remains in the wrong state'
        ).toHaveLength(2)
    })
})
