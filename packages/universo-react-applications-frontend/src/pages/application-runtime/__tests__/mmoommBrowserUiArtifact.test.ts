import { describe, expect, it, vi } from 'vitest'
import { computeScriptArtifactDigest } from '@universo-react/playcanvas-host'
import { loadMmoommBrowserUiModule, MmoommBrowserUiArtifactError } from '../mmoommBrowserUiArtifact'

const descriptor = {
    artifactType: 'mmoomm-browser-ui',
    browserUiAbiVersion: 1,
    productId: 'universo-mmoomm',
    productVersion: '0.1.0',
    hostContractVersion: 3,
    moduleFormat: 'esm',
    artifactHash: ''
} as const

const moduleDescriptor = {
    artifactType: 'mmoomm-browser-ui',
    browserUiAbiVersion: 1,
    productId: 'universo-mmoomm',
    productVersion: '0.1.0',
    hostContractVersion: 3,
    moduleFormat: 'esm'
} as const

describe('loadMmoommBrowserUiModule', () => {
    it('verifies exact bytes before importing the UI module', async () => {
        const bytes = new TextEncoder().encode('trusted-ui').buffer
        const importModule = vi.fn()

        await expect(
            loadMmoommBrowserUiModule({ descriptor: { ...descriptor, artifactHash: '0'.repeat(64) }, bytes, importModule })
        ).rejects.toMatchObject({ code: 'artifactHashMismatch' })
        expect(importModule).not.toHaveBeenCalled()
    })

    it('accepts only an ABI-compatible product module and exposes its factory', async () => {
        const bytes = new TextEncoder().encode('trusted-ui').buffer
        const createMmoommBrowserUi = vi.fn()
        const importModule = vi.fn().mockResolvedValue({ descriptor: moduleDescriptor, createMmoommBrowserUi })
        const loaded = await loadMmoommBrowserUiModule({
            descriptor: { ...descriptor, artifactHash: await computeScriptArtifactDigest(bytes) },
            bytes,
            importModule
        })

        expect(loaded.descriptor).toEqual(moduleDescriptor)
        expect(loaded.createMmoommBrowserUi).toBe(createMmoommBrowserUi)
        expect(importModule).toHaveBeenCalledWith('trusted-ui')
    })

    it('rejects unknown module exports and incompatible release descriptors', async () => {
        const bytes = new TextEncoder().encode('trusted-ui').buffer
        const importModule = vi.fn().mockResolvedValue({ descriptor: { ...moduleDescriptor, productVersion: '0.2.0' } })

        await expect(
            loadMmoommBrowserUiModule({
                descriptor: { ...descriptor, artifactHash: await computeScriptArtifactDigest(bytes) },
                bytes,
                importModule
            })
        ).rejects.toMatchObject({ code: 'manifestMismatch' } satisfies Partial<MmoommBrowserUiArtifactError>)
    })
})
