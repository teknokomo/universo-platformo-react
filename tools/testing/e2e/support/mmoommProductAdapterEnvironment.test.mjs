import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import test from 'node:test'
import { promisify } from 'node:util'
import {
    loadMmoommProductAdapterEnvironment,
    requiresImmutableMmoommProductLock,
    requiresMmoommProductAdapter
} from './mmoommProductAdapterEnvironment.mjs'

const execFileAsync = promisify(execFile)

test('requires the trusted adapter for MMOOMM arguments or an explicit shadow plan', () => {
    assert.equal(requiresMmoommProductAdapter(['--project=generators', 'mmoomm-shadow-generator.spec.ts'], {}), true)
    assert.equal(requiresMmoommProductAdapter(['--project=chromium', '--grep', 'imported MMOOMM app snapshot'], {}), true)
    assert.equal(
        requiresMmoommProductAdapter(['--project', 'generators', '--grep', 'mmoomm playcanvas editor upgrade release screenshots'], {}),
        true
    )
    assert.equal(requiresMmoommProductAdapter(['--project=generators', '--grep', 'product CLI plan'], {}), false)
    assert.equal(
        requiresMmoommProductAdapter(['--project=generators', '--grep', 'product CLI plan'], { MMOOMM_SHADOW_PLAN_PATH: '/tmp/plan.json' }),
        true
    )
})

test('requires immutable Git provenance for suite archive generator and importer specs', () => {
    assert.equal(requiresImmutableMmoommProductLock(['mmoomm-mvp-plus-suite-generator.spec.ts'], {}), true)
    assert.equal(requiresImmutableMmoommProductLock(['mmoomm-mvp-plus-suite-import.spec.ts'], {}), true)
    assert.equal(requiresImmutableMmoommProductLock(['mmoomm-full-window-runtime.spec.ts'], {}), false)
    assert.equal(requiresImmutableMmoommProductLock([], { MMOOMM_REQUIRE_IMMUTABLE_PRODUCT_LOCK: '1' }), true)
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
                            protocolVersion: 2,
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
        assert.equal(env.PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION, '2')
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
                            protocolVersion: 2,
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

test('builds an immutable Git allowlist for suite archive generation', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mmoomm-adapter-env-git-'))
    const repoRoot = path.join(root, 'platformo')
    const productRoot = path.join(root, 'product')
    const repositoryUrl = 'https://github.com/teknokomo/universo-mmoomm-playcanvas.git'
    await fs.mkdir(path.join(productRoot, 'packages/contracts/dist/esm/colyseus'), { recursive: true })
    await fs.writeFile(path.join(productRoot, 'package.json'), JSON.stringify({ name: '@teknokomo/mmoomm-playcanvas', version: '0.1.0' }))
    await execFileAsync('git', ['init', productRoot])
    await execFileAsync('git', ['-C', productRoot, 'add', 'package.json'])
    await execFileAsync('git', [
        '-C',
        productRoot,
        '-c',
        'user.name=MMOOMM E2E',
        '-c',
        'user.email=mmoomm-e2e@example.invalid',
        'commit',
        '-m',
        'test fixture'
    ])
    await execFileAsync('git', ['-C', productRoot, 'remote', 'add', 'origin', repositoryUrl])
    const { stdout: revisionStdout } = await execFileAsync('git', ['-C', productRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    const revision = revisionStdout.trim()
    try {
        const env = await loadMmoommProductAdapterEnvironment({
            repoRoot,
            productRoot,
            requireGitProvenance: true,
            importModule: async (filename) => {
                if (filename.endsWith('protocol.js')) {
                    return {
                        MMOOMM_RUNTIME_ADAPTER_MANIFEST: {
                            productId: 'universo-mmoomm',
                            productVersion: '0.1.0',
                            protocolVersion: 2,
                            schemaFingerprint: 'mmoomm:schema-v1'
                        }
                    }
                }
                return { computeProductRuntimeArtifactIntegrity: async () => 'a'.repeat(64) }
            }
        })

        assert.deepEqual(JSON.parse(env.PRODUCT_RUNTIME_ADAPTER_ALLOWLIST), {
            kind: 'git',
            repositoryUrl,
            revision,
            artifactPath: productRoot,
            integrity: 'a'.repeat(64)
        })

        await fs.writeFile(path.join(productRoot, 'untracked.txt'), 'dirty')
        await assert.rejects(
            loadMmoommProductAdapterEnvironment({
                repoRoot,
                productRoot,
                requireGitProvenance: true,
                importModule: async (filename) =>
                    filename.endsWith('protocol.js')
                        ? {
                              MMOOMM_RUNTIME_ADAPTER_MANIFEST: {
                                  productId: 'universo-mmoomm',
                                  productVersion: '0.1.0',
                                  protocolVersion: 2,
                                  schemaFingerprint: 'mmoomm:schema-v1'
                              }
                          }
                        : { computeProductRuntimeArtifactIntegrity: async () => 'a'.repeat(64) }
            }),
            /must be clean/u
        )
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
                                  protocolVersion: 2,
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
