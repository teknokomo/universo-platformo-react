import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
    APPLICATION_TEMPLATE_KEYS,
    APPLICATION_TEMPLATE_REGISTRY,
    MARKETING_PAGE_TEMPLATE_KEY,
    MARKETING_PAGE_REQUIRED_LOCALES,
    MARKETING_PRICING_MAX_BENEFITS,
    MARKETING_WIDGET_KEYS,
    MARKETING_COLLECTION_VARIANTS,
    MARKETING_SEMANTIC_KEY_PATTERN,
    marketingWidgetKeySchema,
    marketingCollectionVariantSchema,
    marketingSemanticKeySchema,
    createRuntimeViewModelSchema,
    marketingActionSchema,
    marketingCollectionWidgetConfigSchema,
    marketingHeroWidgetSchema,
    marketingNavigationWidgetSchema,
    marketingImageWidgetSchema,
    marketingImageWidgetConfigSchema,
    marketingFooterWidgetConfigSchema,
    marketingNavigationWidgetConfigSchema,
    marketingMediaSchema,
    marketingMediaReferenceSchema,
    marketingPageConfigSchema,
    marketingPricingTierRecordSchema,
    publicMarketingHeroWidgetSchema,
    publicMarketingCollectionWidgetSchema,
    publicMarketingNavigationWidgetSchema,
    publicMarketingMediaSchema,
    publicMarketingPricingTierRecordSchema,
    marketingPageDataSchema,
    publicMarketingPageDataSchema,
    marketingPersistedIdSchema,
    marketingProvenanceSchema,
    MARKETING_WIDGET_REGISTRY,
    normalizeMarketingNumericText,
    publicMarketingHeaderWidgetSchema,
    marketingBrandWidgetConfigSchema
} from '../common/marketingPage'
import { applicationLayoutConfigSchema, parseApplicationLayoutConfig } from '../common/applicationLayouts'
import { themeContrastRatio, themeHexColorSchema } from '../common/themePreset'
import { getLayoutWidgetDefinition } from '../common/layoutWidgetDefinitions'

const uuidV7 = '0190a9b5-3cde-7abc-8def-0123456789ab'
const uuidV4 = '0190a9b5-3cde-4abc-8def-0123456789ab'

const text = { en: 'Marketing', ru: 'Маркетинг' }
const logo = {
    kind: 'logo' as const,
    resource: { type: 'url' as const, url: 'https://cdn.example.test/logo.svg' },
    alt: text
}

const heroContent = {
    title: text,
    description: text,
    emailLabel: { en: 'Email', ru: 'Электронная почта' },
    emailPlaceholder: { en: 'you@example.com', ru: 'you@example.com' },
    primaryActionLabel: { en: 'Start now', ru: 'Начать' },
    primaryAction: { kind: 'internal' as const, path: '/signup' }
}
const heroData = {
    records: [
        { kind: 'heroContent' as const, semanticKey: 'content' as const, order: 0 as const, isVisible: true as const, content: heroContent }
    ]
}

describe('marketing page contracts', () => {
    it('keeps Pricing call-to-action fields optional while preserving its required title', () => {
        const tiersSlot = getLayoutWidgetDefinition('marketing.pricing')?.bindingSlots?.find(({ key }) => key === 'tiers')
        const actionLabel = tiersSlot?.requirements.components.find(({ field }) => field === 'actionLabel')
        const actionHref = tiersSlot?.requirements.components.find(({ field }) => field === 'actionHref')
        const title = tiersSlot?.requirements.components.find(({ field }) => field === 'title')

        expect(actionLabel?.required).toBe(false)
        expect(actionHref?.required).toBe(false)
        expect(title?.required).toBe(true)
    })

    it('preserves template-owned layout config and validates it by template key', () => {
        const config = {
            allowEmailActions: false,
            allowTelephoneActions: true,
            externalLinkTarget: 'same-tab' as const
        }

        expect(applicationLayoutConfigSchema.parse(config)).toMatchObject(config)
        expect(parseApplicationLayoutConfig('marketing-page', config)).toMatchObject(config)
        expect(() => parseApplicationLayoutConfig('dashboard', config)).toThrow()
    })

    it('keeps application template keys separate from metahub codenames', () => {
        expect(APPLICATION_TEMPLATE_KEYS).toEqual(['dashboard', MARKETING_PAGE_TEMPLATE_KEY, 'messenger-app', 'playcanvas'])
        expect(APPLICATION_TEMPLATE_REGISTRY['marketing-page']).toMatchObject({
            key: 'marketing-page',
            supportsDashboardWidgets: false,
            seedPolicyKey: 'initial-only'
        })
        expect(APPLICATION_TEMPLATE_REGISTRY.dashboard.supportsDashboardWidgets).toBe(true)
        expect(APPLICATION_TEMPLATE_REGISTRY['messenger-app']).toMatchObject({
            key: 'messenger-app',
            supportsDashboardWidgets: true,
            seedPolicyKey: 'messenger-app',
            semanticRegions: ['header', 'main', 'footer']
        })
        expect(MARKETING_WIDGET_REGISTRY['marketing.image'].seamlessAfter).toEqual(['marketing.hero'])
    })

    it('requires UUID v7 for persisted marketing identifiers', () => {
        expect(marketingPersistedIdSchema.safeParse(uuidV7).success).toBe(true)
        expect(marketingPersistedIdSchema.safeParse(uuidV4).success).toBe(false)
        expect(marketingProvenanceSchema.safeParse({ layer: 'metahub', isSeeded: true }).success).toBe(false)
        expect(marketingProvenanceSchema.safeParse({ layer: 'metahub', seedKey: 'hero', isSeeded: true, isAuthored: false }).success).toBe(
            true
        )
    })

    it('rejects unsafe or placeholder actions', () => {
        expect(marketingActionSchema.safeParse({ kind: 'internal', path: '/pricing' }).success).toBe(true)
        expect(marketingActionSchema.safeParse({ kind: 'anchor', href: '#pricing' }).success).toBe(true)
        expect(marketingActionSchema.safeParse({ kind: 'anchor', href: '#' }).success).toBe(false)
        expect(marketingActionSchema.safeParse({ kind: 'internal', path: '//attacker.test' }).success).toBe(false)
        expect(marketingActionSchema.safeParse({ kind: 'internal', path: '/\\attacker.test' }).success).toBe(false)
        expect(marketingActionSchema.safeParse({ kind: 'external', url: 'javascript:alert(1)' }).success).toBe(false)
        expect(marketingActionSchema.safeParse({ kind: 'external', url: 'https://user:pass@example.test' }).success).toBe(false)
    })

    it('requires localized alt text for non-decorative media and reuses safe resources', () => {
        expect(marketingMediaSchema.safeParse(logo).success).toBe(true)
        expect(
            marketingMediaSchema.safeParse({
                kind: 'avatar',
                resource: { type: 'url', url: 'https://cdn.example.test/avatar.png' }
            }).success
        ).toBe(false)
        expect(
            marketingMediaSchema.safeParse({
                kind: 'avatar',
                resource: { type: 'url', url: 'https://cdn.example.test/avatar.png' },
                alt: text,
                decorative: true
            }).success
        ).toBe(false)
        expect(
            marketingMediaSchema.safeParse({
                kind: 'hero',
                resource: { type: 'url', url: 'data:text/plain,unsafe' },
                alt: text
            }).success
        ).toBe(false)
    })

    it('normalizes appearance configuration defaults and rejects composition fields', () => {
        expect(marketingPageConfigSchema.parse({})).toMatchObject({
            allowEmailActions: true,
            allowTelephoneActions: true,
            externalLinkTarget: 'new-tab'
        })
        expect(marketingPageConfigSchema.safeParse({ sectionOrder: ['hero', 'footer'] }).success).toBe(false)
        expect(marketingPageConfigSchema.safeParse({ sectionVisibility: { internal: true } }).success).toBe(false)
        expect(marketingPageConfigSchema.safeParse({ brandLogo: { kind: 'logo' } }).success).toBe(false)
    })

    it('keeps Entity bindings outside renderer configuration', () => {
        expect(marketingNavigationWidgetConfigSchema.safeParse({ maxItems: 24 }).success).toBe(true)
        expect(marketingNavigationWidgetConfigSchema.safeParse({ instanceKey: 'navigation' }).success).toBe(false)
        expect(marketingCollectionWidgetConfigSchema.safeParse({ variant: 'features' }).success).toBe(true)
        expect(
            marketingCollectionWidgetConfigSchema.safeParse({
                variant: 'features',
                source: { entityCodename: 'MarketingPageFeature', entityKind: 'object' }
            }).success
        ).toBe(false)
        expect(
            marketingCollectionWidgetConfigSchema.safeParse({
                variant: 'features',
                copySource: { entityCodename: 'MarketingPageSection', entityKind: 'object' }
            }).success
        ).toBe(false)
    })

    it('limits Navigation runtime records to its declared navigation-link slot', () => {
        const baseWidget = {
            instanceKey: 'navigation',
            zone: 'marketing-header',
            sortOrder: 0,
            isActive: true,
            widgetKey: 'marketing.navigation',
            config: {}
        }
        const navigationLink = {
            kind: 'navigationLink',
            semanticKey: 'home',
            order: 0,
            isVisible: true,
            label: { en: 'Home' },
            action: { kind: 'internal', path: '/' }
        }
        const siteSettings = {
            kind: 'siteSettings',
            id: uuidV7,
            semanticKey: 'site-settings',
            locale: 'en',
            order: 0,
            isVisible: true,
            scope: 'application',
            provenance: { layer: 'metahub', seedKey: 'site-settings', isSeeded: true, isAuthored: false },
            brandName: { en: 'Example' }
        }

        expect(publicMarketingNavigationWidgetSchema.safeParse({ ...baseWidget, data: { records: [navigationLink] } }).success).toBe(true)
        expect(publicMarketingNavigationWidgetSchema.safeParse({ ...baseWidget, data: { records: [siteSettings] } }).success).toBe(false)
        expect(marketingNavigationWidgetSchema.safeParse({ ...baseWidget, data: { records: [siteSettings] } }).success).toBe(false)
    })

    it('uses the same safe item cap in Marketing Page authoring and public runtime contracts', () => {
        expect(marketingCollectionWidgetConfigSchema.safeParse({ variant: 'features', maxItems: 100 }).success).toBe(true)
        expect(marketingCollectionWidgetConfigSchema.safeParse({ variant: 'features', maxItems: 101 }).success).toBe(false)
        expect(
            publicMarketingCollectionWidgetSchema.safeParse({
                instanceKey: 'features',
                zone: 'marketing-main',
                sortOrder: 0,
                isActive: true,
                widgetKey: 'marketing.collection',
                config: { variant: 'features', maxItems: 101 },
                data: { records: [] }
            }).success
        ).toBe(false)
        expect(marketingFooterWidgetConfigSchema.safeParse({ maxItems: 101 }).success).toBe(false)

        const footer = getLayoutWidgetDefinition('marketing.footer')
        expect(footer?.presentationFields?.find(({ key }) => key === 'maxItems')).toMatchObject({ max: 100 })
    })

    it('keeps Pricing relation and DTO benefit limits aligned', () => {
        const benefitKeys = Array.from({ length: MARKETING_PRICING_MAX_BENEFITS }, (_, index) => `benefit-${index}`)
        const benefits = benefitKeys.map((key) => ({ en: key }))
        const relationSlot = getLayoutWidgetDefinition('marketing.pricing')?.bindingSlots?.find(({ key }) => key === 'benefits')

        expect(relationSlot?.maxResolvedRecords).toBe(MARKETING_PRICING_MAX_BENEFITS)
        expect(
            marketingPricingTierRecordSchema.safeParse({
                kind: 'pricingTier',
                id: uuidV7,
                semanticKey: 'tier-pro',
                locale: 'en',
                order: 0,
                isVisible: true,
                scope: 'application',
                provenance: { layer: 'metahub', seedKey: 'tier-pro', isSeeded: true, isAuthored: false },
                title: { en: 'Pro' },
                price: { en: '99' },
                benefitKeys,
                benefits,
                featured: false
            }).success
        ).toBe(true)
        expect(
            publicMarketingPricingTierRecordSchema.safeParse({
                kind: 'pricingTier',
                semanticKey: 'tier-pro',
                order: 0,
                isVisible: true,
                title: { en: 'Pro' },
                price: { en: '99' },
                benefitKeys,
                benefits,
                featured: false
            }).success
        ).toBe(true)

        const tooManyBenefitKeys = [...benefitKeys, 'benefit-over-limit']
        expect(
            publicMarketingPricingTierRecordSchema.safeParse({
                kind: 'pricingTier',
                semanticKey: 'tier-pro',
                order: 0,
                isVisible: true,
                title: { en: 'Pro' },
                price: { en: '99' },
                benefitKeys: tooManyBenefitKeys,
                benefits: tooManyBenefitKeys.map((key) => ({ en: key })),
                featured: false
            }).success
        ).toBe(false)
    })

    it('projects the Entity-owned brand logo into the Marketing footer binding', () => {
        const footerSiteSlot = getLayoutWidgetDefinition('marketing.footer')?.bindingSlots?.find(({ key }) => key === 'site')

        expect(footerSiteSlot?.requirements.components).toContainEqual(
            expect.objectContaining({
                field: 'brandLogo',
                componentCodename: 'BrandLogo',
                valueType: 'json',
                format: 'marketingMediaReference'
            })
        )
    })

    it('keeps image content in the bound Entity instead of widget configuration', () => {
        const media = {
            kind: 'hero' as const,
            resource: { type: 'url' as const, url: 'https://example.test/hero.webp', launchMode: 'inline' as const },
            decorative: true
        }
        expect(marketingImageWidgetConfigSchema.safeParse({}).success).toBe(true)
        expect(marketingImageWidgetConfigSchema.safeParse({ media }).success).toBe(false)
    })

    it('accepts only opaque #RRGGBB theme colors with a WCAG-checkable form', () => {
        expect(themeHexColorSchema.safeParse('#1976d2').success).toBe(true)
        expect(themeHexColorSchema.safeParse('#9c27b0').success).toBe(true)
        expect(themeHexColorSchema.safeParse('#1976d280').success).toBe(false)
        expect(themeHexColorSchema.safeParse('#80').success).toBe(false)
        expect(themeHexColorSchema.safeParse('hsl(0 0% 50%)').success).toBe(false)
        expect(themeContrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5)
        expect(themeContrastRatio('#000000', '#000000')).toBeCloseTo(1, 5)
    })

    it('validates widget-owned record payloads and rejects duplicate widget instances', () => {
        const faqRecord = {
            semanticKey: 'faq',
            order: 0,
            isVisible: true,
            kind: 'faq' as const,
            question: text,
            answer: text
        }
        const runtime = {
            layoutVersion: 1,
            layoutHash: 'a'.repeat(64)
        }
        expect(
            marketingPageDataSchema.safeParse({ templateKey: 'marketing-page', locale: 'en', config: {}, widgets: [], runtime }).success
        ).toBe(true)
        expect(
            marketingPageDataSchema.safeParse({
                templateKey: 'marketing-page',
                locale: 'en',
                config: {},
                widgets: [],
                runtime: { ...runtime, layoutId: uuidV7, sourceLayoutId: uuidV7, sourceContentHash: 'c'.repeat(64) }
            }).success
        ).toBe(false)
        const parsedPublicPage = publicMarketingPageDataSchema.safeParse({
            templateKey: 'marketing-page',
            locale: 'en',
            config: {},
            widgets: [],
            headerPosition: 'fixed',
            headerWidgets: []
        })
        expect(parsedPublicPage.success).toBe(true)
        expect(
            publicMarketingPageDataSchema.safeParse({ templateKey: 'marketing-page', locale: 'en', config: {}, widgets: [] }).success
        ).toBe(false)
        const heroWidget = {
            instanceKey: 'hero',
            zone: 'marketing-main' as const,
            sortOrder: 0,
            isActive: true,
            widgetKey: 'marketing.hero' as const,
            config: {
                showLeadForm: true
            },
            data: heroData
        }
        const parsed = marketingPageDataSchema.safeParse({
            templateKey: 'marketing-page',
            locale: 'en',
            config: {},
            widgets: [
                heroWidget,
                {
                    instanceKey: 'faq',
                    zone: 'marketing-main' as const,
                    sortOrder: 1,
                    isActive: true,
                    widgetKey: 'marketing.collection' as const,
                    config: {
                        variant: 'faq' as const
                    },
                    data: { records: [faqRecord] }
                }
            ],
            runtime
        })
        expect(parsed.success).toBe(true)

        expect(
            marketingPageDataSchema.safeParse({
                templateKey: 'marketing-page',
                locale: 'en',
                config: {},
                widgets: [heroWidget, { ...heroWidget, sortOrder: 1 }],
                runtime
            }).success
        ).toBe(false)

        expect(
            marketingPageDataSchema.safeParse({
                templateKey: 'marketing-page',
                locale: 'en',
                config: {},
                widgets: [heroWidget],
                runtime,
                unexpected: true
            }).success
        ).toBe(false)
    })

    it('creates a strict runtime envelope while leaving dashboard validation to its owner', () => {
        const runtimeSchema = createRuntimeViewModelSchema(z.object({ status: z.literal('ready') }).strict())

        expect(
            runtimeSchema.safeParse({
                templateKey: 'marketing-page',
                marketingPage: {
                    templateKey: 'marketing-page',
                    locale: 'en',
                    config: {},
                    widgets: [
                        {
                            ...{
                                instanceKey: 'hero',
                                zone: 'marketing-main',
                                sortOrder: 0,
                                isActive: true,
                                widgetKey: 'marketing.hero',
                                config: {
                                    showLeadForm: true
                                },
                                data: heroData
                            }
                        }
                    ],
                    runtime: { layoutVersion: 1, layoutHash: 'b'.repeat(64) }
                }
            }).success
        ).toBe(true)
        expect(runtimeSchema.safeParse({ templateKey: 'dashboard', dashboard: { status: 'ready' } }).success).toBe(true)
        expect(runtimeSchema.safeParse({ templateKey: 'dashboard', dashboard: { status: 'not-ready' } }).success).toBe(false)
        expect(runtimeSchema.safeParse({ templateKey: 'marketing-page', dashboard: {} }).success).toBe(false)
        expect(runtimeSchema.safeParse({ templateKey: 'unknown', marketingPage: {} }).success).toBe(false)
    })

    it('keeps remote plain-HTTP media out of the public DTO while allowing the loopback development exception', () => {
        const buildMedia = (url: string) => ({
            kind: 'hero' as const,
            resource: { type: 'url' as const, url, launchMode: 'inline' as const },
            decorative: false,
            alt: { en: 'Alt' }
        })

        expect(publicMarketingMediaSchema.safeParse(buildMedia('https://example.com/image.png')).success).toBe(true)
        expect(publicMarketingMediaSchema.safeParse(buildMedia('http://localhost:3000/image.png')).success).toBe(true)
        expect(publicMarketingMediaSchema.safeParse(buildMedia('http://insecure.example.com/image.png')).success).toBe(false)
        expect(publicMarketingMediaSchema.safeParse(buildMedia('HTTP://INSECURE.EXAMPLE.COM/image.png')).success).toBe(false)
    })

    it('validates the safe URL ResourceSource used by Entity-backed marketing media Components', () => {
        expect(
            marketingMediaReferenceSchema.safeParse({ type: 'url', url: 'https://example.com/image.png', launchMode: 'inline' }).success
        ).toBe(true)
        expect(marketingMediaReferenceSchema.safeParse({ type: 'url', url: 'javascript:alert(1)' }).success).toBe(false)
        expect(marketingMediaReferenceSchema.safeParse({ type: 'file', storageKey: 'marketing/logo.svg' }).success).toBe(false)
        expect(marketingMediaReferenceSchema.safeParse({ type: 'url', url: 'http://insecure.example.com/image.png' }).success).toBe(false)
    })
})

describe('marketing widget primitive exports', () => {
    it('keeps shared marketing primitives available from the marketing page module', () => {
        expect(MARKETING_PAGE_REQUIRED_LOCALES).toEqual(['en', 'ru'])
        expect(marketingWidgetKeySchema.parse(MARKETING_WIDGET_KEYS[0])).toBe('marketing.brand')
        expect(marketingCollectionVariantSchema.parse(MARKETING_COLLECTION_VARIANTS[0])).toBe('logos')
        expect(MARKETING_SEMANTIC_KEY_PATTERN.test('section.intro')).toBe(true)
        expect(marketingSemanticKeySchema.parse('section.intro')).toBe('section.intro')
    })
})

describe('marketing hero and image widget contracts', () => {
    const heroConfig = {
        showLeadForm: true
    }

    const heroEnvelope = (zone: string, data: unknown = heroData) => ({
        instanceKey: 'hero',
        zone,
        widgetKey: 'marketing.hero',
        sortOrder: 0,
        isActive: true,
        config: heroConfig,
        data
    })

    it('rejects a hero widget outside the main zone with the hero-specific reason', () => {
        const result = marketingHeroWidgetSchema.safeParse(heroEnvelope('marketing-footer'))

        expect(result.success).toBe(false)
        expect(result.success ? [] : result.error.issues.map((issue) => issue.message)).toContain('Hero widgets must use the main zone.')
    })

    it('rejects an incomplete Entity projection and renderer-owned source fields', () => {
        expect(marketingHeroWidgetSchema.safeParse(heroEnvelope('marketing-main', { title: heroContent.title })).success).toBe(false)
        expect(
            marketingHeroWidgetSchema.safeParse({
                ...heroEnvelope('marketing-main'),
                config: { ...heroConfig, source: { entityCodename: 'MarketingPageSiteSettings' } }
            }).success
        ).toBe(false)
    })

    it('accepts an Entity-backed Hero in the main zone and keeps image records empty-only', () => {
        expect(marketingHeroWidgetSchema.safeParse(heroEnvelope('marketing-main')).success).toBe(true)
        expect(
            marketingHeroWidgetSchema.safeParse(
                heroEnvelope('marketing-main', {
                    records: [
                        {
                            ...heroData.records[0],
                            content: {
                                ...heroContent,
                                termsText: { en: 'Terms' },
                                termsLinkLabel: { en: 'Read terms' }
                            }
                        }
                    ]
                })
            ).success
        ).toBe(false)

        const imageEnvelope = {
            instanceKey: 'hero-image',
            zone: 'marketing-main',
            widgetKey: 'marketing.image',
            sortOrder: 1,
            isActive: true,
            config: {},
            data: {
                records: [
                    {
                        semanticKey: 'default',
                        order: 0,
                        isVisible: true,
                        kind: 'image',
                        media: {
                            kind: 'hero',
                            resource: { type: 'url', url: 'https://cdn.example.test/hero.png' },
                            alt: text
                        }
                    }
                ]
            }
        }
        expect(marketingImageWidgetSchema.safeParse(imageEnvelope).success).toBe(true)
    })

    it('keeps the public hero projection main-zone only', () => {
        const publicHero = {
            instanceKey: 'hero',
            zone: 'marketing-header',
            widgetKey: 'marketing.hero',
            sortOrder: 0,
            isActive: true,
            config: { showLeadForm: true },
            data: heroData
        }

        expect(publicMarketingHeroWidgetSchema.safeParse(publicHero).success).toBe(false)
        expect(publicMarketingHeroWidgetSchema.safeParse({ ...publicHero, zone: 'marketing-main' }).success).toBe(true)
    })
})

describe('normalizeMarketingNumericText', () => {
    it('strips scaled NUMERIC precision while keeping authored text intact', () => {
        expect(normalizeMarketingNumericText('1.00')).toBe('1')
        expect(normalizeMarketingNumericText('15.50')).toBe('15.5')
        expect(normalizeMarketingNumericText('150,25')).toBe('150.25')
        expect(normalizeMarketingNumericText('-0.10')).toBe('-0.1')
        expect(normalizeMarketingNumericText('0.00')).toBe('0')
        expect(normalizeMarketingNumericText('-0.00')).toBe('0')
        expect(normalizeMarketingNumericText('150–500 млн ₽')).toBe('150–500 млн ₽')
        expect(normalizeMarketingNumericText('RUB 30–90 million')).toBe('RUB 30–90 million')
        expect(normalizeMarketingNumericText('')).toBe('')
    })
})

describe('marketingBrandWidgetConfigSchema', () => {
    const base = {}

    it('contains no placement identity and rejects Entity-owned brand content', () => {
        expect(marketingBrandWidgetConfigSchema.safeParse(base).success).toBe(true)
        expect(marketingBrandWidgetConfigSchema.safeParse({ instanceKey: 'brand' }).success).toBe(false)
        expect(marketingBrandWidgetConfigSchema.safeParse({ ...base, brandName: 'Consortium' }).success).toBe(false)
        expect(marketingBrandWidgetConfigSchema.safeParse({ ...base, brandLogo: {} }).success).toBe(false)
    })

    it('rejects other unknown keys', () => {
        expect(marketingBrandWidgetConfigSchema.safeParse({ ...base, unexpected: true }).success).toBe(false)
    })
})

describe('publicMarketingHeaderWidgetSchema', () => {
    const base = {
        instanceKey: 'language-switcher-1',
        zone: 'marketing-header',
        sortOrder: 1,
        isActive: true
    } as const

    it('accepts a shared switcher with placement identity outside renderer config', () => {
        expect(
            publicMarketingHeaderWidgetSchema.safeParse({
                ...base,
                widgetKey: 'languageSwitcher',
                config: {}
            }).success
        ).toBe(true)
    })

    it('requires the auth row to declare whether auth actions render', () => {
        expect(
            publicMarketingHeaderWidgetSchema.safeParse({
                ...base,
                widgetKey: 'marketing.auth',
                config: {}
            }).success
        ).toBe(false)
        expect(
            publicMarketingHeaderWidgetSchema.safeParse({
                ...base,
                widgetKey: 'marketing.auth',
                config: { showAuthActions: false }
            }).success
        ).toBe(true)
    })

    it('accepts an optional header placement and rejects unknown slots', () => {
        expect(
            publicMarketingHeaderWidgetSchema.safeParse({
                ...base,
                widgetKey: 'languageSwitcher',
                placement: 'start',
                config: {}
            }).success
        ).toBe(true)
        expect(
            publicMarketingHeaderWidgetSchema.safeParse({
                ...base,
                widgetKey: 'languageSwitcher',
                placement: 'middle',
                config: {}
            }).success
        ).toBe(false)
    })

    it('rejects placement identity and other unknown configuration keys', () => {
        expect(
            publicMarketingHeaderWidgetSchema.safeParse({
                ...base,
                widgetKey: 'colorModeSwitcher',
                config: { instanceKey: 'language-switcher-1', theme: 'dark' }
            }).success
        ).toBe(false)
        expect(
            publicMarketingHeaderWidgetSchema.safeParse({
                ...base,
                widgetKey: 'colorModeSwitcher',
                config: { instanceKey: 'other-widget-2' }
            }).success
        ).toBe(false)
    })
})
