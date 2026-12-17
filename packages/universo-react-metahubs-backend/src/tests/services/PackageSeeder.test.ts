import type { DbExecutor } from '@universo-react/utils'
import { builtinPackageSeeds } from '../../domains/packages/data'
import {
    PackageSeeder,
    isLegacyBuiltinPackageSeed,
    legacyBuiltinPackageSeedChecksumSource,
    packageAuthoringSettingsSeedChecksumSource
} from '../../domains/packages/services/PackageSeeder'

describe('PackageSeeder', () => {
    const exec: DbExecutor = {
        query: jest.fn()
    }

    beforeEach(() => {
        jest.clearAllMocks()
        jest.mocked(exec.query).mockResolvedValue([{ id: 'pkg-1' }])
    })

    it('idempotently upserts the built-in package registry entries', async () => {
        const logger = { info: jest.fn(), error: jest.fn() }

        await new PackageSeeder(exec, { logger, failFast: true }).seed()

        expect(exec.query).toHaveBeenCalledTimes(5)
        expect(builtinPackageSeeds.map((seed) => seed.packageName)).toEqual([
            '@universo-react/colyseus-client',
            '@universo-react/colyseus-server',
            '@universo-react/playcanvas-engine',
            '@universo-react/playcanvas-editor-frontend'
        ])
        expect(exec.query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT (package_name, version)'), expect.any(Array))
        expect(logger.error).not.toHaveBeenCalled()
        expect(logger.info).toHaveBeenCalledWith('[PackageSeeder] Seed complete: 4 upserted, 0 errors')
    })

    it('keeps the legacy seed migration checksum immutable for already-applied migrations', () => {
        expect(legacyBuiltinPackageSeedChecksumSource).toContain('@universo-react/colyseus-client')
        expect(legacyBuiltinPackageSeedChecksumSource).toContain('@universo-react/colyseus-server')
        expect(legacyBuiltinPackageSeedChecksumSource).toContain('@universo-react/playcanvas-engine')
        expect(legacyBuiltinPackageSeedChecksumSource).not.toContain('@universo-react/playcanvas-editor-frontend')
        expect(legacyBuiltinPackageSeedChecksumSource).not.toContain('playcanvasEditor')
    })

    it('can run the legacy seed subset without seeding the authoring-only editor package', async () => {
        const logger = { info: jest.fn(), error: jest.fn() }

        await new PackageSeeder(exec, { logger, failFast: true, packageFilter: isLegacyBuiltinPackageSeed }).seed()

        expect(exec.query).toHaveBeenCalledTimes(3)
        expect(logger.info).toHaveBeenCalledWith('[PackageSeeder] Seed complete: 3 upserted, 0 errors')
        expect(JSON.stringify(jest.mocked(exec.query).mock.calls)).not.toContain('@universo-react/playcanvas-editor-frontend')
    })

    it('ties the authoring settings migration checksum to the current package seed contract', () => {
        expect(packageAuthoringSettingsSeedChecksumSource).toContain('@universo-react/playcanvas-editor-frontend')
        expect(packageAuthoringSettingsSeedChecksumSource).toContain('playcanvasEditor')
    })

    it('keeps PlayCanvas Engine product naming untranslated in Russian seed content', () => {
        const playcanvas = builtinPackageSeeds.find((seed) => seed.packageName === '@universo-react/playcanvas-engine')

        expect(playcanvas?.displayName.locales.ru.content).toBe('PlayCanvas Engine')
        expect(playcanvas?.description?.locales.ru.content).toContain('PlayCanvas Engine')
    })

    it('seeds the PlayCanvas Engine wrapper against the upgraded upstream runtime', () => {
        const playcanvas = builtinPackageSeeds.find((seed) => seed.packageName === '@universo-react/playcanvas-engine')

        expect(playcanvas?.source.kind).toBe('workspace')
        expect(playcanvas?.source.upstreamPackageName).toBe('playcanvas')
        expect(playcanvas?.source.upstreamVersion).toBe('2.21.4')
        expect(playcanvas?.source.integrity).toBe(
            'sha512-L4UGy3z/YT8AaNBEY4ITsZup548UFMabF7loh0YQ0DRwQLdjIW8grmZPoQ1+B83+N6sejRS0/XlXV2Vfb11+fw=='
        )
        expect(playcanvas?.source.runtimeTargets).toEqual(['client'])
    })

    it('seeds immutable package integrity for every built-in runtime dependency', () => {
        const byName = new Map(builtinPackageSeeds.map((seed) => [seed.packageName, seed]))

        expect(byName.get('@universo-react/colyseus-client')?.source.integrity).toBe(
            'sha512-aXefQuh7esEZbtd11TzKMqoLmUjKIfWVDr7ytPR7atV2QgnVyOHof3WIX7B8MDfr9ShyFFVEy2BseCGIfzzvBA=='
        )
        expect(byName.get('@universo-react/colyseus-server')?.source.integrity).toBe(
            'sha512-COC4RDnGp/xmYttr51+fPCU8O72fNSWyz5SAlDRnivN/1vtEzRo6zLjCpwpfNT28c23iZDsyhqUSl1l5U9Lerg=='
        )
        expect(byName.get('@universo-react/playcanvas-engine')?.source.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/u)
    })

    it('seeds PlayCanvas Editor with an authoring-only display config contract', () => {
        const playcanvasEditor = builtinPackageSeeds.find((seed) => seed.packageName === '@universo-react/playcanvas-editor-frontend')

        expect(playcanvasEditor?.source).toMatchObject({
            kind: 'workspace',
            upstreamPackageName: '@playcanvas/editor',
            upstreamVersion: '2.30.4',
            repositoryUrl: 'https://github.com/playcanvas/editor',
            revision: 'cf296bcb669bdcb168778bf2979160a9fe8f67de',
            integrity: 'c6e97281c491be00db875c7a0a1a956f2ce941c29e9ecd0ea22481d0eae232dc'
        })
        expect(playcanvasEditor?.source.runtimeTargets).toEqual([])
        expect(playcanvasEditor?.authoringSurface).toMatchObject({
            schemaVersion: '1',
            kind: 'playcanvasEditor',
            packageSlug: 'playcanvas-editor',
            supportedDisplayModes: ['disabled', 'embeddedIframe', 'openSeparately', 'developmentUrl'],
            defaultConfig: {
                schemaVersion: '1',
                kind: 'display',
                display: {
                    mode: 'embeddedIframe',
                    developmentUrl: null,
                    showArtifactOnlyNotice: true
                }
            },
            artifact: {
                packageName: '@universo-react/playcanvas-editor-frontend',
                manifestFileName: 'universo-artifact-manifest.json',
                outputRoot: 'dist/editor',
                smokeMode: 'universo-full-upstream-ui'
            }
        })
    })

    it('rejects malformed package authoring surface seed descriptors before upsert', async () => {
        const logger = { info: jest.fn(), error: jest.fn() }
        const playcanvasEditor = builtinPackageSeeds.find((seed) => seed.packageName === '@universo-react/playcanvas-editor-frontend')
        expect(playcanvasEditor).toBeDefined()
        if (!playcanvasEditor) {
            throw new Error('PlayCanvas Editor seed is missing')
        }
        const malformedSeed = {
            ...playcanvasEditor,
            packageName: '@universo-react/playcanvas-editor-frontend-malformed',
            authoringSurface: {
                schemaVersion: '1',
                kind: 'playcanvasEditor',
                packageSlug: '../playcanvas-editor',
                supportedDisplayModes: ['embeddedIframe'],
                defaultConfig: {
                    schemaVersion: '1',
                    kind: 'display',
                    display: {
                        mode: 'embeddedIframe',
                        developmentUrl: null,
                        showArtifactOnlyNotice: true
                    }
                },
                artifact: {
                    packageName: '@universo-react/playcanvas-editor-frontend',
                    manifestFileName: 'universo-artifact-manifest.json',
                    outputRoot: 'dist/editor',
                    smokeMode: 'artifact-only'
                }
            }
        } as (typeof builtinPackageSeeds)[number]
        builtinPackageSeeds.push(malformedSeed)

        try {
            await expect(
                new PackageSeeder(exec, {
                    logger,
                    failFast: true,
                    packageFilter: (seed) => seed.packageName === malformedSeed.packageName
                }).seed()
            ).rejects.toThrow('Invalid package authoring surface descriptor')
        } finally {
            builtinPackageSeeds.pop()
        }

        expect(exec.query).not.toHaveBeenCalled()
    })
})
