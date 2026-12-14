import { describe, expect, it } from 'vitest'
import { APPLICATION_TEMPLATE_REGISTRY } from '../common/applicationTemplates'
import { parseApplicationLayoutConfig } from '../common/applicationLayoutConfig'
import { applicationTemplateKeySchema } from '../common/marketingPagePrimitives'
import { publicApplicationRuntimeSchema } from '../common/publicApplicationRuntime'

describe('PlayCanvas application template metadata', () => {
    it('is a distinct application template with no dashboard widget surface', () => {
        expect(applicationTemplateKeySchema.parse('playcanvas')).toBe('playcanvas')
        expect(APPLICATION_TEMPLATE_REGISTRY.playcanvas).toMatchObject({
            key: 'playcanvas',
            supportsDashboardWidgets: false,
            semanticRegions: ['main']
        })
    })

    it('accepts only a strict optional published-manifest binding', () => {
        const runtimeManifest = {
            source: 'publishedManifest',
            projectId: '00000000-0000-7000-8000-000000000001',
            sceneId: null,
            checksum: 'a'.repeat(64),
            widgetId: '00000000-0000-7000-8000-000000000002',
            failClosed: true
        }
        expect(parseApplicationLayoutConfig('playcanvas', {})).toEqual({})
        expect(parseApplicationLayoutConfig('playcanvas', { runtimeManifest })).toEqual({ runtimeManifest })
        expect(() => parseApplicationLayoutConfig('playcanvas', { runtimeManifest, productId: 'browser-supplied' })).toThrow()
        expect(() => parseApplicationLayoutConfig('playcanvas', { runtimeManifest: { ...runtimeManifest, failClosed: false } })).toThrow()
        expect(() => parseApplicationLayoutConfig('playcanvas', { runtimeManifest: { ...runtimeManifest, widgetId: undefined } })).toThrow()
        expect(() =>
            parseApplicationLayoutConfig('playcanvas', { runtimeManifest: { ...runtimeManifest, widgetId: 'not-a-uuid' } })
        ).toThrow()
        expect(() =>
            parseApplicationLayoutConfig('playcanvas', {
                runtimeManifest: { ...runtimeManifest, widgetId: '00000000-0000-4000-8000-000000000002' }
            })
        ).toThrow()
    })

    it('does not expose the authenticated renderer through the public runtime contract', () => {
        expect(
            publicApplicationRuntimeSchema.safeParse({
                templateKey: 'playcanvas',
                applicationId: '00000000-0000-7000-8000-000000000001'
            }).success
        ).toBe(false)
    })
})
