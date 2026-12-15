import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const resolvedSchemaVersion = (entry: string): string => {
    const packageDirectory = path.resolve(path.dirname(entry), '..')
    return (JSON.parse(readFileSync(path.join(packageDirectory, 'package.json'), 'utf8')) as { version: string }).version
}

describe('@universo-react/colyseus-client Schema runtime audit', () => {
    it('loads the generated CommonJS entrypoint and exposes the SDK API', () => {
        const sdk = require(path.join(packageRoot, 'dist/index.js')) as { Client?: unknown; Room?: unknown }

        expect(sdk.Client).toBeTypeOf('function')
        expect(sdk.Room).toBeTypeOf('function')
    })

    it('resolves the SDK and direct dependency to one physical Schema 4.0.31 runtime', () => {
        const schemaEntry = require.resolve('@colyseus/schema')
        const sdkEntry = require.resolve('@colyseus/sdk')
        const sdkSchemaEntry = createRequire(sdkEntry).resolve('@colyseus/schema')

        expect(resolvedSchemaVersion(schemaEntry)).toBe('4.0.31')
        expect(realpathSync(sdkSchemaEntry)).toBe(realpathSync(schemaEntry))
    })

    it('keeps the upstream SDK external in both client bundles', () => {
        const cjs = readFileSync(path.join(packageRoot, 'dist/index.js'), 'utf8')
        const esm = readFileSync(path.join(packageRoot, 'dist/index.mjs'), 'utf8')

        expect(cjs).toContain('require("@colyseus/sdk")')
        expect(esm).toContain('from "@colyseus/sdk"')
        expect(cjs).not.toContain('@colyseus/schema/build/')
        expect(esm).not.toContain('@colyseus/schema/build/')
    })

    it('emits exactly one Schema 4.0.31 module in a real browser bundle containing the SDK and direct Schema import', async () => {
        const virtualEntry = 'virtual:colyseus-schema-browser-audit'
        const browserModuleIds: string[] = []
        let browserBundleCode = ''
        await build({
            root: packageRoot,
            configFile: false,
            logLevel: 'silent',
            resolve: {
                dedupe: ['@colyseus/schema']
            },
            build: {
                write: false,
                minify: false,
                sourcemap: false,
                rollupOptions: {
                    input: virtualEntry,
                    output: { format: 'es' }
                }
            },
            plugins: [
                {
                    name: 'colyseus-schema-browser-audit',
                    resolveId(id) {
                        return id === virtualEntry ? virtualEntry : null
                    },
                    load(id) {
                        if (id !== virtualEntry) return null
                        return `
                                import { Client } from '@universo-react/colyseus-client';
                                import { Schema, defineTypes } from '@colyseus/schema';
                                class AuditState extends Schema {
                                    value = 0;
                                    constructor() { super(); }
                                }
                                defineTypes(AuditState, { value: 'number' });
                                export const audit = [Client, new AuditState()];
                            `
                    },
                    generateBundle(_options, bundle) {
                        for (const output of Object.values(bundle)) {
                            if (output.type === 'chunk') {
                                browserModuleIds.push(...Object.keys(output.modules))
                                browserBundleCode += output.code
                            }
                        }
                    }
                }
            ]
        })

        const schemaModules = [...new Set(browserModuleIds)].filter((id) => id.replaceAll('\\', '/').includes('/@colyseus/schema/'))

        expect(schemaModules).toHaveLength(1)
        expect(schemaModules[0]).toContain('@colyseus+schema@4.0.31')
        expect(browserModuleIds.join('\n')).not.toContain('@colyseus+schema@4.0.25')
        expect(browserBundleCode).toMatch(/registerSerializer\(["']schema["']/)
        expect(browserBundleCode).toMatch(/registerSerializer\(["']none["']/)
    }, 20_000)
})
