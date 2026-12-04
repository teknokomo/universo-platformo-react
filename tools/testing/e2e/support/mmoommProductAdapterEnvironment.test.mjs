import assert from 'node:assert/strict'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import test from 'node:test'
import { loadMmoommProductAdapterEnvironment, requiresMmoommProductAdapter } from './mmoommProductAdapterEnvironment.mjs'

test('requires the trusted adapter for MMOOMM arguments or an explicit shadow plan', () => {
    assert.equal(requiresMmoommProductAdapter(['--project=generators', 'mmoomm-shadow-generator.spec.ts'], {}), true)
    assert.equal(requiresMmoommProductAdapter(['--project=chromium', '--grep', 'imported MMOOMM app snapshot'], {}), true)
    assert.equal(requiresMmoommProductAdapter(['--project=generators', '--grep', 'product CLI plan'], {}), false)
    assert.equal(
        requiresMmoommProductAdapter(['--project=generators', '--grep', 'product CLI plan'], { MMOOMM_SHADOW_PLAN_PATH: '/tmp/plan.json' }),
        true
    )
})

test('builds an exact file allowlist from the product manifest and verified artifact digest', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mmoomm-adapter-env-'))
    const repoRoot = path.join(root, 'platformo')
    const productRoot = path.join(root, 'product')
    await fs.mkdir(path.join(productRoot, 'packages/contracts/dist/esm/colyseus'), { recursive: true })
    await fs.writeFile(path.join(productRoot, 'package.json'), JSON.stringify({ name: '@teknokomo/mmoomm-playcanvas', version: '0.1.0' }))
    try {
        const env = await loadMmoommProductAdapterEnvironment({
            repoRoot,
            productRoot,
            importModule: async (filename) => {
                if (filename.endsWith('protocol.js')) {
                    return {
                        MMOOMM_RUNTIME_ADAPTER_MANIFEST: {
                            productId: 'universo-mmoomm',
                            productVersion: '0.1.0',
                            protocolVersion: 1,
                            schemaFingerprint: 'mmoomm:schema-v1'
                        }
                    }
                }
                return { computeProductRuntimeArtifactIntegrity: async (artifactPath) => `digest:${path.basename(artifactPath)}` }
            }
        })
        assert.equal(env.PRODUCT_RUNTIME_ADAPTER_PACKAGE, '@teknokomo/mmoomm-playcanvas')
        assert.equal(env.PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID, 'universo-mmoomm')
        assert.equal(env.PRODUCT_RUNTIME_ADAPTER_VERSION, '0.1.0')
        assert.equal(env.PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION, '1')
        assert.equal(env.PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT, 'mmoomm:schema-v1')
        assert.deepEqual(JSON.parse(env.PRODUCT_RUNTIME_ADAPTER_ALLOWLIST), {
            kind: 'file',
            artifactPath: productRoot,
            integrity: 'digest:product'
        })
    } finally {
        await fs.rm(root, { recursive: true, force: true })
    }
})

test('uses the pinned product checkout path supplied to the CI workflow', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mmoomm-adapter-env-ci-'))
    const repoRoot = path.join(root, 'platformo')
    const productRoot = path.join(root, '.products', 'universo-mmoomm-playcanvas')
    await fs.mkdir(path.join(productRoot, 'packages/contracts/dist/esm/colyseus'), { recursive: true })
    await fs.writeFile(path.join(productRoot, 'package.json'), JSON.stringify({ name: '@teknokomo/mmoomm-playcanvas', version: '0.1.0' }))
    try {
        const env = await loadMmoommProductAdapterEnvironment({
            repoRoot,
            environment: { MMOOMM_PRODUCT_REPO_PATH: productRoot },
            importModule: async (filename) => {
                if (filename.endsWith('protocol.js')) {
                    return {
                        MMOOMM_RUNTIME_ADAPTER_MANIFEST: {
                            productId: 'universo-mmoomm',
                            productVersion: '0.1.0',
                            protocolVersion: 1,
                            schemaFingerprint: 'mmoomm:schema-v1'
                        }
                    }
                }
                return { computeProductRuntimeArtifactIntegrity: async (artifactPath) => `digest:${path.basename(artifactPath)}` }
            }
        })

        assert.deepEqual(JSON.parse(env.PRODUCT_RUNTIME_ADAPTER_ALLOWLIST), {
            kind: 'file',
            artifactPath: productRoot,
            integrity: 'digest:universo-mmoomm-playcanvas'
        })
    } finally {
        await fs.rm(root, { recursive: true, force: true })
    }
})

test('fails closed when package and adapter versions differ', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mmoomm-adapter-env-'))
    const repoRoot = path.join(root, 'platformo')
    const productRoot = path.join(root, 'product')
    await fs.mkdir(path.join(productRoot, 'packages/contracts/dist/esm/colyseus'), { recursive: true })
    await fs.writeFile(path.join(productRoot, 'package.json'), JSON.stringify({ name: '@teknokomo/mmoomm-playcanvas', version: '0.2.0' }))
    try {
        await assert.rejects(
            loadMmoommProductAdapterEnvironment({
                repoRoot,
                productRoot,
                importModule: async (filename) =>
                    filename.endsWith('protocol.js')
                        ? {
                              MMOOMM_RUNTIME_ADAPTER_MANIFEST: {
                                  productId: 'universo-mmoomm',
                                  productVersion: '0.1.0',
                                  protocolVersion: 1,
                                  schemaFingerprint: 'mmoomm:schema-v1'
                              }
                          }
                        : { computeProductRuntimeArtifactIntegrity: async () => 'unused' }
            }),
            /versions do not match/u
        )
    } finally {
        await fs.rm(root, { recursive: true, force: true })
    }
})
