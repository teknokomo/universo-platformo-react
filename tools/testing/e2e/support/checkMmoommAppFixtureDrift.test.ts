import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { computeSnapshotHash } from '@universo-react/utils'
import { seedSnapshotEntityUuidTokens } from './mmoommSnapshotEntityUuidTokens.ts'
import { MMOOMM_APP_FIXTURE_FILENAME } from './mmoommAppFixtureContract.ts'

type FixtureRecord = Record<string, unknown>

const repoRoot = process.cwd()
const fixturePath = path.resolve(repoRoot, 'tools', 'fixtures', MMOOMM_APP_FIXTURE_FILENAME)
const driftScriptPath = path.resolve(repoRoot, 'tools', 'testing', 'e2e', 'support', 'checkMmoommAppFixtureDrift.ts')

const readFixture = (): FixtureRecord => JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as FixtureRecord

const requireRecord = (value: unknown, label: string): FixtureRecord => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`MMOOMM drift test fixture is missing ${label}`)
    }
    return value as FixtureRecord
}

const requireFirstProjectDocument = (fixture: FixtureRecord): FixtureRecord => {
    const snapshot = requireRecord(fixture.snapshot, 'snapshot')
    const playcanvasProjects = requireRecord(snapshot.playcanvasProjects, 'playcanvasProjects')
    if (!Array.isArray(playcanvasProjects.projects) || playcanvasProjects.projects.length === 0) {
        throw new Error('MMOOMM drift test fixture is missing PlayCanvas projects')
    }
    const project = requireRecord(playcanvasProjects.projects[0], 'first PlayCanvas project')
    const settings = requireRecord(project.settings, 'first PlayCanvas project settings')
    const realtime = requireRecord(settings.playCanvasEditorRealtime, 'PlayCanvas Editor realtime settings')
    const documents = requireRecord(realtime.documents, 'PlayCanvas Editor realtime documents')
    const documentKey = Object.keys(documents).find((key) => /^project_\d+$/.test(key))
    if (!documentKey) {
        throw new Error('MMOOMM drift test fixture is missing a project ShareDB document')
    }
    return requireRecord(documents[documentKey], 'project ShareDB document')
}

const addFirstProjectDocument = (fixture: FixtureRecord): FixtureRecord => {
    const snapshot = requireRecord(fixture.snapshot, 'snapshot')
    const playcanvasProjects = requireRecord(snapshot.playcanvasProjects, 'playcanvasProjects')
    if (!Array.isArray(playcanvasProjects.projects) || playcanvasProjects.projects.length === 0) {
        throw new Error('MMOOMM drift test fixture is missing PlayCanvas projects')
    }
    const project = requireRecord(playcanvasProjects.projects[0], 'first PlayCanvas project')
    const settings = requireRecord(project.settings, 'first PlayCanvas project settings')
    const realtime = requireRecord(settings.playCanvasEditorRealtime, 'PlayCanvas Editor realtime settings')
    realtime.documents = {
        project_123: {
            data: {
                id: 'project_123',
                project: 123,
                scripts: [],
                width: 1280,
                height: 720,
                useLegacyScripts: false,
                engineV2: true
            },
            version: 1,
            updatedAt: '2026-01-01T00:00:00.000Z'
        }
    }
    return requireFirstProjectDocument(fixture)
}

const writeFixture = (fixture: FixtureRecord, directory: string, filename: string): string => {
    const snapshot = requireRecord(fixture.snapshot, 'snapshot')
    fixture.snapshotHash = computeSnapshotHash(snapshot)
    const outputPath = path.join(directory, filename)
    fs.writeFileSync(outputPath, JSON.stringify(fixture))
    return outputPath
}

const getFirstRuntimeManifestMaterial = (
    fixture: FixtureRecord
): { asset: FixtureRecord; material: FixtureRecord; payload: FixtureRecord } => {
    const snapshot = requireRecord(fixture.snapshot, 'snapshot')
    const playcanvasProjects = requireRecord(snapshot.playcanvasProjects, 'playcanvasProjects')
    if (!Array.isArray(playcanvasProjects.runtimeManifests) || playcanvasProjects.runtimeManifests.length === 0) {
        throw new Error('MMOOMM drift test fixture is missing runtime manifests')
    }
    const manifest = requireRecord(playcanvasProjects.runtimeManifests[0], 'first runtime manifest')
    if (!Array.isArray(manifest.assets) || manifest.assets.length === 0) {
        throw new Error('MMOOMM drift test fixture is missing runtime manifest assets')
    }
    const asset = requireRecord(manifest.assets[0], 'first runtime manifest asset')
    if (typeof asset.url !== 'string' || !asset.url.startsWith('data:application/json;base64,')) {
        throw new Error('MMOOMM drift test fixture runtime manifest asset is not JSON data URL')
    }
    const payload = JSON.parse(
        Buffer.from(asset.url.slice('data:application/json;base64,'.length), 'base64').toString('utf8')
    ) as FixtureRecord
    if (!Array.isArray(payload.assets)) {
        throw new Error('MMOOMM drift test fixture runtime manifest payload is missing assets')
    }
    const material = payload.assets
        .map((entry) => requireRecord(entry, 'runtime payload asset'))
        .find((entry) => {
            if (entry.type !== 'material') return false
            return !Object.hasOwn(requireRecord(entry.data, 'material data'), 'alphaDither')
        })
    if (!material) {
        throw new Error('MMOOMM drift test fixture has no material missing alphaDither')
    }
    return { asset, material, payload }
}

const writeRuntimeManifestPayload = (asset: FixtureRecord, payload: FixtureRecord): void => {
    asset.url = `data:application/json;base64,${Buffer.from(JSON.stringify(payload)).toString('base64')}`
}

const reorderObjectKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) {
        return value.map(reorderObjectKeys)
    }
    if (!value || typeof value !== 'object') {
        return value
    }
    return Object.fromEntries(
        Object.entries(value)
            .reverse()
            .map(([key, item]) => [key, reorderObjectKeys(item)])
    )
}

const runDriftCheck = (generatedPath: string, trackedPath = fixturePath) =>
    spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', driftScriptPath, '--', generatedPath], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: {
            ...process.env,
            MMOOMM_APP_FIXTURE_TRACKED_PATH: trackedPath
        }
    })

test('normalizes entity UUIDs by semantic identity and preserves localized content', () => {
    const createEntity = (id: string, kind: string, englishCodename: string, russianCodename: string, hubs: string[] = []) => ({
        id,
        kind,
        codename: { locales: { en: { content: englishCodename }, ru: { content: russianCodename } } },
        config: { parentTreeEntityId: null },
        hubs
    })
    const trackedScopeA = '00000000-0000-7000-8000-000000000001'
    const trackedScopeB = '00000000-0000-7000-8000-000000000002'
    const trackedSetMain = '00000000-0000-7000-8000-000000000003'
    const trackedEnumerationMain = '00000000-0000-7000-8000-000000000004'
    const trackedItemA = '00000000-0000-7000-8000-000000000005'
    const trackedItemB = '00000000-0000-7000-8000-000000000006'
    const trackedEntities = {
        [trackedScopeA]: createEntity(trackedScopeA, 'hub', 'Scope A', 'Область А'),
        [trackedScopeB]: createEntity(trackedScopeB, 'hub', 'Scope B', 'Область Б'),
        [trackedSetMain]: createEntity(trackedSetMain, 'set', 'Main', 'Основной'),
        [trackedEnumerationMain]: createEntity(trackedEnumerationMain, 'enumeration', 'Main', 'Основное'),
        [trackedItemA]: createEntity(trackedItemA, 'object', 'Item', 'Элемент', [trackedScopeA]),
        [trackedItemB]: createEntity(trackedItemB, 'object', 'Item', 'Элемент', [trackedScopeB])
    }
    const generatedScopeA = 'ffffffff-ffff-7fff-8fff-ffffffffffff'
    const generatedScopeB = 'ffffffff-ffff-7fff-8fff-fffffffffffe'
    const generatedSetMain = 'ffffffff-ffff-7fff-8fff-fffffffffffd'
    const generatedEnumerationMain = 'ffffffff-ffff-7fff-8fff-fffffffffffc'
    const generatedItemA = 'ffffffff-ffff-7fff-8fff-fffffffffffb'
    const generatedItemB = 'ffffffff-ffff-7fff-8fff-fffffffffffa'
    const generatedEntities = {
        [generatedScopeA]: createEntity(generatedScopeA, 'hub', 'Scope A', 'Область А'),
        [generatedScopeB]: createEntity(generatedScopeB, 'hub', 'Scope B', 'Область Б'),
        [generatedSetMain]: createEntity(generatedSetMain, 'set', 'Main', 'Основной'),
        [generatedEnumerationMain]: createEntity(generatedEnumerationMain, 'enumeration', 'Main', 'Основное'),
        [generatedItemA]: createEntity(generatedItemA, 'object', 'Item', 'Элемент', [generatedScopeA]),
        [generatedItemB]: createEntity(generatedItemB, 'object', 'Item', 'Элемент', [generatedScopeB])
    }

    const mapEntityIds = (entities: Record<string, unknown>) => {
        const uuidMap = new Map<string, string>()
        seedSnapshotEntityUuidTokens(entities, uuidMap, (uuid) => {
            uuidMap.set(uuid, `<uuid:${uuidMap.size + 1}>`)
        })
        return Object.fromEntries(
            Object.entries(entities).map(([uuid, entity]) => {
                const normalizedEntity = structuredClone(entity) as {
                    id: string
                    hubs: string[]
                    config: { parentTreeEntityId: string | null }
                }
                normalizedEntity.id = uuidMap.get(uuid.toLowerCase()) ?? ''
                normalizedEntity.hubs = normalizedEntity.hubs.map((hubId) => uuidMap.get(hubId.toLowerCase()) ?? hubId)
                if (normalizedEntity.config.parentTreeEntityId) {
                    normalizedEntity.config.parentTreeEntityId =
                        uuidMap.get(normalizedEntity.config.parentTreeEntityId.toLowerCase()) ?? normalizedEntity.config.parentTreeEntityId
                }
                return [uuidMap.get(uuid.toLowerCase()), normalizedEntity]
            })
        )
    }

    assert.deepEqual(mapEntityIds(trackedEntities), mapEntityIds(generatedEntities))
    const trackedUuidMap = new Map<string, string>()
    const generatedUuidMap = new Map<string, string>()
    seedSnapshotEntityUuidTokens(trackedEntities, trackedUuidMap, (uuid) => trackedUuidMap.set(uuid, `<uuid:${trackedUuidMap.size + 1}>`))
    seedSnapshotEntityUuidTokens(generatedEntities, generatedUuidMap, (uuid) =>
        generatedUuidMap.set(uuid, `<uuid:${generatedUuidMap.size + 1}>`)
    )
    assert.equal(trackedUuidMap.get(trackedItemA), generatedUuidMap.get(generatedItemA))
    assert.equal(trackedUuidMap.get(trackedItemB), generatedUuidMap.get(generatedItemB))
    assert.notEqual(trackedUuidMap.get(trackedItemA), trackedUuidMap.get(trackedItemB))

    const changedTranslation = structuredClone(generatedEntities)
    changedTranslation[generatedItemA].codename.locales.ru.content = 'Главный'
    assert.notDeepEqual(mapEntityIds(trackedEntities), mapEntityIds(changedTranslation))
})

test('ignores only the volatile ShareDB project document revision', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-drift-version-'))
    try {
        const trackedFixture = readFixture()
        addFirstProjectDocument(trackedFixture)
        const trackedPath = writeFixture(trackedFixture, directory, 'tracked.json')
        const generatedFixture = structuredClone(trackedFixture)
        const document = requireFirstProjectDocument(generatedFixture)
        document.version = Number(document.version ?? 0) + 97
        const generatedPath = writeFixture(generatedFixture, directory, 'generated.json')

        const result = runDriftCheck(generatedPath, trackedPath)

        assert.equal(result.status, 0, result.stderr || result.stdout)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('continues to reject semantic changes inside the ShareDB project document', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-drift-semantic-'))
    try {
        const trackedFixture = readFixture()
        addFirstProjectDocument(trackedFixture)
        const trackedPath = writeFixture(trackedFixture, directory, 'tracked.json')
        const generatedFixture = structuredClone(trackedFixture)
        const document = requireFirstProjectDocument(generatedFixture)
        const data = requireRecord(document.data, 'project ShareDB document data')
        data.width = Number(data.width ?? 0) + 1
        const generatedPath = writeFixture(generatedFixture, directory, 'generated.json')

        const result = runDriftCheck(generatedPath, trackedPath)

        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /playCanvasEditorRealtime\.documents\.project_<number>\.data\.width/)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('ignores JSON object key order while preserving normalized value relationships', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-drift-key-order-'))
    try {
        const trackedPath = writeFixture(readFixture(), directory, 'tracked.json')
        const trackedFixture = JSON.parse(fs.readFileSync(trackedPath, 'utf8')) as FixtureRecord
        const generatedFixture = reorderObjectKeys(structuredClone(trackedFixture)) as FixtureRecord
        const generatedPath = writeFixture(generatedFixture, directory, 'generated.json')

        const result = runDriftCheck(generatedPath, trackedPath)

        assert.equal(result.status, 0, result.stderr || result.stdout)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('normalizes alphaDither only to its PlayCanvas migration default', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-drift-alpha-dither-'))
    try {
        const trackedPath = writeFixture(readFixture(), directory, 'tracked.json')
        const generatedFixture = JSON.parse(fs.readFileSync(trackedPath, 'utf8')) as FixtureRecord
        const { asset, material, payload } = getFirstRuntimeManifestMaterial(generatedFixture)
        const data = requireRecord(material.data, 'material data')
        data.alphaDither = 1
        writeRuntimeManifestPayload(asset, payload)
        const generatedPath = writeFixture(generatedFixture, directory, 'generated-default.json')

        const defaultResult = runDriftCheck(generatedPath, trackedPath)

        assert.equal(defaultResult.status, 0, defaultResult.stderr || defaultResult.stdout)

        data.alphaDither = 0.5
        writeRuntimeManifestPayload(asset, payload)
        const generatedNondefaultPath = writeFixture(generatedFixture, directory, 'generated-nondefault.json')
        const nondefaultResult = runDriftCheck(generatedNondefaultPath, trackedPath)

        assert.notEqual(nondefaultResult.status, 0)
        assert.match(nondefaultResult.stderr, /data\.alphaDither/)

        const trackedDitherFixture = readFixture()
        const generatedDitherFixture = structuredClone(trackedDitherFixture)
        const trackedDither = getFirstRuntimeManifestMaterial(trackedDitherFixture)
        const generatedDither = getFirstRuntimeManifestMaterial(generatedDitherFixture)
        const trackedDitherData = requireRecord(trackedDither.material.data, 'tracked dither material data')
        const generatedDitherData = requireRecord(generatedDither.material.data, 'generated dither material data')
        trackedDitherData.opacityDither = 'bayer8'
        generatedDitherData.opacityDither = 'bayer8'
        assert.equal(typeof generatedDitherData.opacity, 'number')
        generatedDitherData.alphaDither = generatedDitherData.opacity
        writeRuntimeManifestPayload(trackedDither.asset, trackedDither.payload)
        writeRuntimeManifestPayload(generatedDither.asset, generatedDither.payload)
        const trackedDitherPath = writeFixture(trackedDitherFixture, directory, 'tracked-dither.json')
        const generatedDitherPath = writeFixture(generatedDitherFixture, directory, 'generated-dither-default.json')

        const ditherDefaultResult = runDriftCheck(generatedDitherPath, trackedDitherPath)

        assert.equal(ditherDefaultResult.status, 0, ditherDefaultResult.stderr || ditherDefaultResult.stdout)

        generatedDitherData.alphaDither = 1
        writeRuntimeManifestPayload(generatedDither.asset, generatedDither.payload)
        const generatedDitherNondefaultPath = writeFixture(generatedDitherFixture, directory, 'generated-dither-nondefault.json')
        const ditherNondefaultResult = runDriftCheck(generatedDitherNondefaultPath, trackedDitherPath)

        assert.notEqual(ditherNondefaultResult.status, 0)
        assert.match(ditherNondefaultResult.stderr, /data\.alphaDither/)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('ignores generated module property order when normalizing checksums', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-drift-module-key-order-'))
    try {
        const trackedPath = writeFixture(readFixture(), directory, 'tracked.json')
        const generatedFixture = structuredClone(JSON.parse(fs.readFileSync(trackedPath, 'utf8'))) as FixtureRecord
        const snapshot = requireRecord(generatedFixture.snapshot, 'snapshot')
        assert.ok(Array.isArray(snapshot.modules) && snapshot.modules.length > 0)
        const firstModule = requireRecord(snapshot.modules[0], 'first module')
        const entries = Object.entries(firstModule)
        const checksumEntry = entries.find(([key]) => key === 'checksum')
        const entriesWithoutChecksum = entries.filter(([key]) => key !== 'checksum')
        const sourceStorageIndex = entriesWithoutChecksum.findIndex(([key]) => key === 'sourceStorage')
        assert.ok(checksumEntry)
        assert.notEqual(sourceStorageIndex, -1)
        entriesWithoutChecksum.splice(sourceStorageIndex, 0, checksumEntry)
        snapshot.modules[0] = Object.fromEntries(entriesWithoutChecksum)
        const generatedPath = writeFixture(generatedFixture, directory, 'generated.json')

        const result = runDriftCheck(generatedPath, trackedPath)

        assert.equal(result.status, 0, result.stderr || result.stdout)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('rejects changes to repeated checksums within a module', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-drift-checksum-relation-'))
    try {
        const trackedPath = writeFixture(readFixture(), directory, 'tracked.json')
        const generatedFixture = structuredClone(JSON.parse(fs.readFileSync(trackedPath, 'utf8'))) as FixtureRecord
        const snapshot = requireRecord(generatedFixture.snapshot, 'snapshot')
        const modules = snapshot.modules
        assert.ok(Array.isArray(modules) && modules.length > 0)
        const firstModule = requireRecord(modules[0], 'first module')
        firstModule.checksum = 'a'.repeat(64)
        const generatedPath = writeFixture(generatedFixture, directory, 'generated.json')

        const result = runDriftCheck(generatedPath, trackedPath)

        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /snapshot\.modules\[0\]\.(?:checksum|manifest\.checksum)/)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('continues to reject semantic array reordering', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-drift-array-order-'))
    try {
        const trackedPath = writeFixture(readFixture(), directory, 'tracked.json')
        const generatedFixture = structuredClone(JSON.parse(fs.readFileSync(trackedPath, 'utf8'))) as FixtureRecord
        const snapshot = requireRecord(generatedFixture.snapshot, 'snapshot')
        assert.ok(Array.isArray(snapshot.modules) && snapshot.modules.length > 1)
        const modules = snapshot.modules as unknown[]
        const firstModule = modules[0]
        modules[0] = modules[1]
        modules[1] = firstModule
        const generatedPath = writeFixture(generatedFixture, directory, 'generated.json')

        const result = runDriftCheck(generatedPath, trackedPath)

        assert.notEqual(result.status, 0)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
