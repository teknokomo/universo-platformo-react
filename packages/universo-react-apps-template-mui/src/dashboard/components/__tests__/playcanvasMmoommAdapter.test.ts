import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PLAYCANVAS_HOST_CONTRACT_VERSION } from '@universo-react/playcanvas-host'
import { createMmoommPlayCanvasAdapter, mountMmoommVisualLabRuntime, type PlayCanvasMmoommRuntimeOptions } from '../playcanvasMmoommAdapter'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

describe('MMOOMM PlayCanvas adapter contract', () => {
    it('implements the versioned generic host lifecycle without a parallel MUI shell', () => {
        const adapter = createMmoommPlayCanvasAdapter({} as PlayCanvasMmoommRuntimeOptions)
        expect(adapter.contractVersion).toBe(PLAYCANVAS_HOST_CONTRACT_VERSION)
        expect(adapter.mount).toBeTypeOf('function')
        expect(mountMmoommVisualLabRuntime).toBeTypeOf('function')

        const adapterFiles = [
            'playcanvasMmoommAdapter.ts',
            'playcanvasMmoommMining.ts',
            'playcanvasMmoommRealtime.ts',
            'playcanvasMmoommRuntimeContract.ts'
        ]
        for (const fileName of adapterFiles) {
            const source = readFileSync(path.resolve(__dirname, '..', fileName), 'utf8')
            expect(source, fileName).not.toMatch(/from ['"]@mui\//)
            expect(source, fileName).not.toContain('StandardDialog')
            expect(source, fileName).not.toContain('EconomyDialog')
            expect(source, fileName).not.toContain('interface PlayCanvasHostBridge')
        }
    })

    it('keeps the generic bridge as a re-export rather than a second DTO', () => {
        const source = readFileSync(path.resolve(__dirname, '../playcanvasRuntimeMath.ts'), 'utf8')
        expect(source).toContain("from '@universo-react/playcanvas-host'")
        expect(source).not.toContain('interface PlayCanvasHostBridge')
    })
})
