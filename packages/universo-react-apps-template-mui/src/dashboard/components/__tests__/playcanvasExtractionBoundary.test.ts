import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const componentDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageDirectory = path.resolve(componentDirectory, '../../..')
const productPackageName = ['@teknokomo', 'mmoomm-playcanvas'].join('/')
const extractedProductSources = [
    'playcanvasMmoommAdapter.ts',
    'playcanvasMmoommMining.ts',
    'playcanvasMmoommRealtime.ts',
    'playcanvasMmoommRuntimeContract.ts',
    'playcanvasRuntimeMath.ts',
    'visualLinkupLabRuntime.ts'
]

const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === '__tests__') return []
        const filePath = path.join(directory, entry.name)
        if (entry.isDirectory()) return sourceFiles(filePath)
        return /\.(ts|tsx)$/.test(entry.name) ? [filePath] : []
    })

describe('PlayCanvas template extraction boundary', () => {
    it('does not retain extracted MMOOMM runtime source modules', () => {
        for (const fileName of extractedProductSources) {
            expect(existsSync(path.join(componentDirectory, fileName)), fileName).toBe(false)
        }
    })

    it('does not compile against or depend directly on the extracted product package', () => {
        for (const filePath of sourceFiles(componentDirectory)) {
            expect(readFileSync(filePath, 'utf8'), filePath).not.toContain(productPackageName)
        }

        const packageJson = JSON.parse(readFileSync(path.join(packageDirectory, 'package.json'), 'utf8')) as {
            dependencies?: Record<string, string>
        }
        expect(packageJson.dependencies).not.toHaveProperty(productPackageName)
    })

    it('keeps the runtime hook generic and injects a verified product adapter into the host', () => {
        const runtimeSource = readFileSync(path.join(componentDirectory, 'playcanvasCanvasWidgetRuntime.ts'), 'utf8')

        expect(runtimeSource).toContain('PlayCanvasBrowserProductAdapter')
        expect(runtimeSource).toContain('createPlayCanvasHostRuntime')
        expect(runtimeSource).not.toContain('createMmoommPlayCanvasAdapter')
    })
})
