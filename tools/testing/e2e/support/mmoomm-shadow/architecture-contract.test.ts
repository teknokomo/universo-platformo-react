import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MMOOMM_APP_FIXTURE_FILENAME } from '../mmoommAppFixtureContract.ts'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../')

const sourceRoots = ['tools/testing', 'docs/en', 'docs/ru', 'package.json', 'README.md', 'README-RU.md'] as const

const scanRoots = (input: string): string[] => {
    const absolute = path.join(repoRoot, input)
    if (!fs.existsSync(absolute)) return []
    const stat = fs.statSync(absolute)
    if (stat.isFile()) return [absolute]
    const results: string[] = []
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
        if (entry.name === '.artifacts' || entry.name === 'node_modules' || entry.name === 'test-results') continue
        results.push(...scanRoots(path.join(input, entry.name)))
    }
    return results
}

const selfPath = path.join(repoRoot, 'tools', 'testing', 'e2e', 'support', 'mmoomm-shadow', 'architecture-contract.test.ts')

const scannedSources = sourceRoots
    .flatMap(scanRoots)
    .filter((filePath) => filePath !== selfPath && /\.(?:ts|tsx|js|mjs|json|md)$/.test(filePath))

describe('MMOOMM Phase 8 architecture contract', () => {
    it('keeps exactly one tracked MMOOMM snapshot fixture', () => {
        const fixtureDirectory = path.join(repoRoot, 'tools', 'fixtures')
        const fixtures = fs
            .readdirSync(fixtureDirectory)
            .filter((name) => /^metahubs-mmoomm.*snapshot\.json$/.test(name))
            .sort()
        expect(fixtures).toEqual([MMOOMM_APP_FIXTURE_FILENAME])
        expect(fs.existsSync(path.join(fixtureDirectory, MMOOMM_APP_FIXTURE_FILENAME))).toBe(true)
    })

    it('removes retired generator, fixture, builtin source and direct writer references', () => {
        const forbidden = [
            'metahubs-mmoomm-app-snapshot.json',
            'metahubs-mmoomm-app-export.spec.ts',
            'generate-mmoomm-app-export.ts',
            'mmoommAppGeneratorData',
            'playcanvasBuiltinScriptParity',
            'builtin-script-assets',
            'applyMmoommNativeSceneScriptBindings'
        ]
        const stale = scannedSources.flatMap((filePath) => {
            const content = fs.readFileSync(filePath, 'utf8')
            return forbidden.filter((token) => content.includes(token)).map((token) => `${path.relative(repoRoot, filePath)}: ${token}`)
        })
        expect(stale).toEqual([])
    })

    it('has no direct script-binding writer implementation', () => {
        const supportDirectory = path.join(repoRoot, 'tools', 'testing', 'e2e', 'support')
        const bindingsModule = fs.readFileSync(
            path.join(supportDirectory, 'mmoomm-app-export', 'mmoommNativeSceneScriptBindings.ts'),
            'utf8'
        )
        expect(bindingsModule).toContain('readMmoommNativeSceneScriptBindings')
        expect(bindingsModule).toContain('assertMmoommNativeSceneScriptBindings')
        expect(bindingsModule).not.toMatch(/export const apply|export function apply/)
    })
})
