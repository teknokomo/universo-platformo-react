import type { PlayCanvasFileRecoveryStatus } from '@universo-react/types'
import { playCanvasProjectMetadataSchema, playCanvasProjectParsedAttributesSchema } from '@universo-react/types'

import { MetahubValidationError } from '../../shared/domainErrors'

const PLAYCANVAS_PARSER_DECLARATIONS = `
export class Script {}
export class ScriptType extends Script {}
export class Vec2 {
    x: number;
    y: number;
    constructor(x?: number, y?: number);
}
export class Vec3 {
    x: number;
    y: number;
    z: number;
    constructor(x?: number, y?: number, z?: number);
}
export class Vec4 {
    x: number;
    y: number;
    z: number;
    w: number;
    constructor(x?: number, y?: number, z?: number, w?: number);
}
export class Color {
    r: number;
    g: number;
    b: number;
    constructor(r?: number, g?: number, b?: number);
}
export class Quat {}
export class Entity {}
export class StandardMaterial {}
export class Curve { constructor(...args: any[]); }
`

const PLAYCANVAS_PARSER_MODULE = `
export { Script, ScriptType, Vec2, Vec3, Vec4, Color, Quat, Entity, StandardMaterial, Curve } from '/playcanvas.d.ts';
`

const asRecord = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const boundedText = (value: unknown, fallback: string): string =>
    typeof value === 'string' && value.trim().length > 0 ? value.trim().slice(0, 4096) : fallback

const serializeParserError = (value: unknown): Record<string, unknown> => {
    const error = asRecord(value)
    return {
        name: boundedText(error.attributeName ?? error.name, 'PlayCanvas script parse error'),
        type: boundedText(error.type, 'ParseError'),
        message: boundedText(error.message, 'PlayCanvas script attributes could not be parsed')
    }
}

export type ParsedPlayCanvasSourceFileScript = {
    name: string
    attributes: Record<string, unknown>
    attributesOrder: string[]
    attributesInvalid: Record<string, unknown>[]
}

export type ParsedPlayCanvasSourceFile = {
    scripts: Record<string, ParsedPlayCanvasSourceFileScript>
    parsedAttributes: Record<string, unknown>
    parseStatus: PlayCanvasFileRecoveryStatus
    parseDiagnostics: Record<string, unknown> | null
}

/**
 * Uses the same Node-compatible PlayCanvas attribute parser as the Editor and
 * persists only bounded, serializable metadata. Parser instances are per call so
 * concurrent project writes cannot share virtual TypeScript programs.
 */
export async function parsePlayCanvasSourceFileAttributes(sourceCode: string, fileName: string): Promise<ParsedPlayCanvasSourceFile> {
    const { JSDocParser } = await import('@playcanvas/attribute-parser')
    const parser = await new JSDocParser().init()
    const virtualFileName = `/${fileName.replace(/^\/+/, '')}`
    parser.updateProgram([
        ['/playcanvas.d.ts', PLAYCANVAS_PARSER_DECLARATIONS],
        ['/playcanvas.js', PLAYCANVAS_PARSER_MODULE],
        ['/universo-shared-modules.d.ts', "declare module '@shared/*';"],
        [virtualFileName, sourceCode]
    ])
    const [rawScripts, rawErrors] = parser.parseAttributes(virtualFileName)
    const scriptEntries = Object.entries(asRecord(rawScripts))
    if (scriptEntries.length > 160) {
        throw new MetahubValidationError('PlayCanvas sourcefile contains too many script definitions', {
            messageCode: 'playcanvas.scriptAssets.parsedAttributesInvalid'
        })
    }

    const scripts: Record<string, ParsedPlayCanvasSourceFileScript> = {}
    const scriptDiagnostics: Record<string, unknown> = {}
    let hasErrors = rawErrors.length > 0
    for (const [scriptName, rawScript] of scriptEntries) {
        const script = asRecord(rawScript)
        const rawAttributeErrors = Array.isArray(script.errors) ? script.errors : []
        if (rawAttributeErrors.length > 100) {
            throw new MetahubValidationError('PlayCanvas sourcefile contains too many attribute diagnostics', {
                messageCode: 'playcanvas.scriptAssets.parsedAttributesInvalid'
            })
        }
        const attributesInvalid = rawAttributeErrors.map(serializeParserError)
        const attributes = asRecord(script.attributes)
        scripts[scriptName] = {
            name: scriptName,
            attributes,
            attributesOrder: Object.keys(attributes),
            attributesInvalid
        }
        if (attributesInvalid.length > 0) {
            hasErrors = true
            scriptDiagnostics[scriptName] = attributesInvalid
        }
    }

    const parsedAttributes = playCanvasProjectParsedAttributesSchema.safeParse(scripts)
    if (!parsedAttributes.success) {
        throw new MetahubValidationError('PlayCanvas parsed script attributes are not supported', {
            messageCode: 'playcanvas.scriptAssets.parsedAttributesInvalid',
            issues: parsedAttributes.error.issues.slice(0, 8).map((issue) => issue.message)
        })
    }

    const errors = rawErrors.slice(0, 100).map(serializeParserError)
    if (rawErrors.length > 100) {
        throw new MetahubValidationError('PlayCanvas sourcefile contains too many parse diagnostics', {
            messageCode: 'playcanvas.scriptAssets.parsedAttributesInvalid'
        })
    }
    const diagnostics = hasErrors
        ? playCanvasProjectMetadataSchema.safeParse({
              errors,
              ...(Object.keys(scriptDiagnostics).length > 0 ? { scripts: scriptDiagnostics } : {})
          })
        : null
    if (diagnostics && !diagnostics.success) {
        throw new MetahubValidationError('PlayCanvas script parse diagnostics are not supported', {
            messageCode: 'playcanvas.scriptAssets.parsedAttributesInvalid',
            issues: diagnostics.error.issues.slice(0, 8).map((issue) => issue.message)
        })
    }

    return {
        scripts,
        parsedAttributes: parsedAttributes.data as Record<string, unknown>,
        parseStatus: hasErrors ? 'publishBlocking' : 'ready',
        parseDiagnostics: diagnostics?.success ? (diagnostics.data as Record<string, unknown>) : null
    }
}
