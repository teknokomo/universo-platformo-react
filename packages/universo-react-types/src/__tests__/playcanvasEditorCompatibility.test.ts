import { describe, expect, it } from 'vitest'
import {
    PLAYCANVAS_EDITOR_COMPATIBILITY_MAX_ASSET_DOCUMENT_KEYS,
    isSafePlayCanvasEditorScriptAttributeName,
    playCanvasEditorCompatibilityAssetDocumentSchema,
    playCanvasEditorCompatibilitySceneSaveRequestSchema
} from '../common/playcanvasEditorCompatibility'

const sceneSaveRequestId = '019e9147-27e7-7ad4-b4e4-02174d3bcfad'
const localizedString = (en: string, ru?: string) => ({
    _schema: '1' as const,
    _primary: 'en',
    locales: {
        en: {
            content: en,
            version: 1,
            isActive: true,
            createdAt: '2026-06-05T00:00:00.000Z',
            updatedAt: '2026-06-05T00:00:00.000Z'
        },
        ...(ru === undefined
            ? {}
            : {
                  ru: {
                      content: ru,
                      version: 1,
                      isActive: true,
                      createdAt: '2026-06-05T00:00:00.000Z',
                      updatedAt: '2026-06-05T00:00:00.000Z'
                  }
              })
    }
})

describe('PlayCanvas Editor compatibility scene save requests', () => {
    const payloadOnlyRequest = {
        requestId: sceneSaveRequestId,
        expectedCurrentChecksum: null,
        payload: { schemaVersion: '1', entities: [] }
    }

    it('keeps payload-only saves valid and accepts localized scene metadata', () => {
        expect(playCanvasEditorCompatibilitySceneSaveRequestSchema.safeParse(payloadOnlyRequest).success).toBe(true)

        const codename = localizedString('flight_deck')
        const displayName = localizedString('Flight Deck', 'Полётная палуба')
        const parsed = playCanvasEditorCompatibilitySceneSaveRequestSchema.parse({
            ...payloadOnlyRequest,
            codename,
            displayName
        })

        expect(parsed.codename).toEqual(codename)
        expect(parsed.displayName).toEqual(displayName)
    })

    it('requires a UUIDv7 request id and an explicit current checksum precondition', () => {
        expect(
            playCanvasEditorCompatibilitySceneSaveRequestSchema.safeParse({
                requestId: sceneSaveRequestId.replace('-7', '-4'),
                expectedCurrentChecksum: null,
                payload: payloadOnlyRequest.payload
            }).success
        ).toBe(false)
        expect(
            playCanvasEditorCompatibilitySceneSaveRequestSchema.safeParse({
                requestId: sceneSaveRequestId,
                payload: payloadOnlyRequest.payload
            }).success
        ).toBe(false)
    })

    it.each([
        ['plain codename', { codename: 'flight_deck' }],
        ['blank primary codename', { codename: localizedString('   ') }],
        ['legacy display name map', { displayName: { en: 'Flight Deck', ru: 'Полётная палуба' } }],
        ['empty localized display name', { displayName: localizedString('') }],
        ['display name without locales', { displayName: { ...localizedString('Flight Deck'), locales: {} } }]
    ])('rejects malformed scene metadata: %s', (_label, metadata) => {
        expect(playCanvasEditorCompatibilitySceneSaveRequestSchema.safeParse({ ...payloadOnlyRequest, ...metadata }).success).toBe(false)
    })
})

describe('PlayCanvas Editor compatibility asset documents', () => {
    it('accepts bounded editor documents and safe script attribute names', () => {
        const parsed = playCanvasEditorCompatibilityAssetDocumentSchema.safeParse({
            item_id: 100,
            name: 'flight-control.mjs',
            scripts: {
                FlightControl: {
                    attributes: [{ name: 'speed', type: 'number', default: 2 }]
                }
            }
        })

        expect(parsed.success).toBe(true)
        expect(isSafePlayCanvasEditorScriptAttributeName('FlightControl')).toBe(true)
        expect(isSafePlayCanvasEditorScriptAttributeName('flight-control_2')).toBe(true)
    })

    it('rejects prototype-pollution keys and unsafe script names', () => {
        const payload = JSON.parse('{"scripts":{"__proto__":{"polluted":true}}}') as Record<string, unknown>

        expect(playCanvasEditorCompatibilityAssetDocumentSchema.safeParse(payload).success).toBe(false)
        expect(isSafePlayCanvasEditorScriptAttributeName('__proto__')).toBe(false)
        expect(isSafePlayCanvasEditorScriptAttributeName('constructor')).toBe(false)
        expect(isSafePlayCanvasEditorScriptAttributeName('script name')).toBe(false)
    })

    it('rejects oversized, deeply nested, and excessively wide documents', () => {
        const deep: Record<string, unknown> = {}
        let cursor = deep
        for (let index = 0; index < 25; index += 1) {
            const child: Record<string, unknown> = {}
            cursor.child = child
            cursor = child
        }

        const wide = Object.fromEntries(
            Array.from({ length: PLAYCANVAS_EDITOR_COMPATIBILITY_MAX_ASSET_DOCUMENT_KEYS + 1 }, (_, index) => [`field-${index}`, index])
        )

        expect(playCanvasEditorCompatibilityAssetDocumentSchema.safeParse({ deep }).success).toBe(false)
        expect(playCanvasEditorCompatibilityAssetDocumentSchema.safeParse({ wide }).success).toBe(false)
        expect(playCanvasEditorCompatibilityAssetDocumentSchema.safeParse({ source: 'x'.repeat(4097) }).success).toBe(false)
    })
})
