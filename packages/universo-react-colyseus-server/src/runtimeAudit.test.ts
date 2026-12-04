import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const packageRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

const resolvedSchemaVersion = (entry: string): string => {
    const packageDirectory = path.resolve(path.dirname(entry), '..')
    return (JSON.parse(readFileSync(path.join(packageDirectory, 'package.json'), 'utf8')) as { version: string }).version
}

describe('@universo-react/colyseus-server Schema runtime audit', () => {
    it('resolves SDK, core and the direct dependency to one physical Schema 4.0.31 runtime', () => {
        const schemaEntry = require.resolve('@colyseus/schema')
        const serverEntry = require.resolve('@universo-react/colyseus-server')
        const coreEntry = createRequire(serverEntry).resolve('@colyseus/core')
        const coreSchemaEntry = createRequire(coreEntry).resolve('@colyseus/schema')

        expect(resolvedSchemaVersion(schemaEntry)).toBe('4.0.31')
        expect(realpathSync(coreSchemaEntry)).toBe(realpathSync(schemaEntry))
    })

    it('keeps upstream Colyseus external in both server bundles and loads one CJS Schema copy', () => {
        const cjs = readFileSync(path.join(packageRoot, 'dist/index.js'), 'utf8')
        const esm = readFileSync(path.join(packageRoot, 'dist/index.mjs'), 'utf8')

        expect(cjs).toContain('require("@colyseus/core")')
        expect(esm).toContain('from "@colyseus/core"')
        expect(cjs).not.toContain('@colyseus/schema/build/')
        expect(esm).not.toContain('@colyseus/schema/build/')

        require('@universo-react/colyseus-server')
        require('@colyseus/core')

        const loadedSchemaEntries = Object.keys(require.cache).filter((entry) =>
            entry.replaceAll('\\', '/').includes('/@colyseus/schema/build/index.cjs')
        )
        expect(new Set(loadedSchemaEntries.map((entry) => realpathSync(entry)))).toEqual(
            new Set([realpathSync(require.resolve('@colyseus/schema'))])
        )
    })
})
