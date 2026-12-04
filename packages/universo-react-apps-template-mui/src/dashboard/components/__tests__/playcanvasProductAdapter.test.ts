import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createMmoommPlayCanvasAdapter, createMmoommVisualLabAdapter } from '@teknokomo/mmoomm-playcanvas/runtime'
import type { MmoommPlayCanvasRuntimeOptions } from '@teknokomo/mmoomm-playcanvas/runtime'
import type { MmoommVisualLabScene } from '@teknokomo/mmoomm-playcanvas/contracts'
import { PLAYCANVAS_HOST_CONTRACT_VERSION } from '@universo-react/playcanvas-host'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

describe('MMOOMM product adapter boundary', () => {
    it('loads both product adapters through the shared versioned host contract', () => {
        const runtimeAdapter = createMmoommPlayCanvasAdapter({} as MmoommPlayCanvasRuntimeOptions)
        const visualLabAdapter = createMmoommVisualLabAdapter({
            visualLabScene: {} as MmoommVisualLabScene,
            requiresRuntimeModule: false
        })

        expect(runtimeAdapter.contractVersion).toBe(PLAYCANVAS_HOST_CONTRACT_VERSION)
        expect(visualLabAdapter.contractVersion).toBe(PLAYCANVAS_HOST_CONTRACT_VERSION)
        expect(runtimeAdapter.mount).toBeTypeOf('function')
        expect(visualLabAdapter.mount).toBeTypeOf('function')
    })

    it('routes the React canvas hook through the product package and generic host', () => {
        const source = readFileSync(path.resolve(__dirname, '../playcanvasCanvasWidgetRuntime.ts'), 'utf8')

        expect(source).toContain("from '@teknokomo/mmoomm-playcanvas/runtime'")
        expect(source).toContain('createPlayCanvasHostRuntime')
        expect(source).not.toContain("from './playcanvasMmoommAdapter'")
    })
})
