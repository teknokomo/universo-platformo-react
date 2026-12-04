import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { computeSnapshotHash } from '@universo-react/utils'
import { assertMmoommAppFixtureEnvelopeContract, MMOOMM_APP_FIXTURE_FILENAME, type SnapshotEnvelope } from './mmoommAppFixtureContract.ts'
import { readMmoommNativeSceneScriptBindings } from './mmoomm-app-export/mmoommNativeSceneScriptBindings.ts'

type FixtureRecord = Record<string, unknown>

type FixtureProjects = FixtureRecord & {
    scenes: FixtureRecord[]
    assets: FixtureRecord[]
    scriptAssets: FixtureRecord[]
    sceneScriptBindings: FixtureRecord[]
    generatedArtifacts: FixtureRecord[]
    runtimeManifests: FixtureRecord[]
}

type Fixture = SnapshotEnvelope & {
    snapshot: FixtureRecord & { playcanvasProjects: FixtureProjects }
}

const fixturePath = path.resolve(process.cwd(), 'tools', 'fixtures', MMOOMM_APP_FIXTURE_FILENAME)
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as Fixture

const cloneFixture = (): Fixture => structuredClone(fixture)

const withMutation = (mutate: (projects: FixtureProjects) => void): Fixture => {
    const envelope = cloneFixture()
    mutate(envelope.snapshot.playcanvasProjects)
    envelope.snapshotHash = computeSnapshotHash(envelope.snapshot)
    return envelope
}

const withEntityMutation = (mutate: (entities: Record<string, FixtureRecord>) => void): Fixture => {
    const envelope = cloneFixture()
    const entities = envelope.snapshot.entities
    if (!entities || typeof entities !== 'object' || Array.isArray(entities)) {
        throw new Error('Fixture test is missing snapshot entities')
    }
    mutate(entities as Record<string, FixtureRecord>)
    envelope.snapshotHash = computeSnapshotHash(envelope.snapshot)
    return envelope
}

const expectContractFailure = (envelope: Fixture, expectedMessage: string): void => {
    assert.throws(
        () => assertMmoommAppFixtureEnvelopeContract(envelope),
        (error: unknown) => error instanceof Error && error.message.includes(expectedMessage)
    )
}

const requireArrayItem = (items: FixtureRecord[], index: number, label: string): FixtureRecord => {
    const item = items[index]
    if (!item) throw new Error(`Fixture test is missing ${label} at index ${index}`)
    return item
}

const requireOutputFile = (artifact: FixtureRecord): FixtureRecord => {
    const outputFile = artifact.outputFile
    if (!outputFile || typeof outputFile !== 'object' || Array.isArray(outputFile)) {
        throw new Error('Fixture test artifact is missing outputFile')
    }
    return outputFile as FixtureRecord
}

const withNativeAuthoringScene = (mutate?: (payload: FixtureRecord) => void): Fixture =>
    withMutation((projects) => {
        const scene = projects.scenes.find((candidate) => {
            const payload = candidate.payload
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
            const entities = (payload as FixtureRecord).entities
            return (
                Array.isArray(entities) &&
                entities.some((entity) => Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'MMOOMM Ship')
            )
        })
        const payload = scene?.payload
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('Fixture test is missing the authoring scene payload')
        }
        const bindings = projects.sceneScriptBindings.filter((binding) => binding.sceneId === scene?.id)
        const inputBindings = bindings.map((binding) => {
            if (
                typeof binding.sceneEntityStableId !== 'string' ||
                typeof binding.scriptName !== 'string' ||
                !binding.attributeValues ||
                typeof binding.attributeValues !== 'object' ||
                Array.isArray(binding.attributeValues) ||
                typeof binding.sortOrder !== 'number' ||
                typeof binding.enabled !== 'boolean'
            ) {
                throw new Error('Fixture test authoring binding is missing native script component fields')
            }
            return {
                sceneEntityStableId: binding.sceneEntityStableId,
                scriptName: binding.scriptName,
                attributeValues: binding.attributeValues as FixtureRecord,
                sortOrder: binding.sortOrder,
                enabled: binding.enabled
            }
        })
        const byEntityId = new Map<string, typeof inputBindings>()
        for (const binding of inputBindings) {
            const group = byEntityId.get(binding.sceneEntityStableId) ?? []
            group.push(binding)
            byEntityId.set(binding.sceneEntityStableId, group)
        }
        const entities = payload.entities as FixtureRecord[]
        for (const entity of entities) {
            const entityBindings = byEntityId.get(String(entity.id)) ?? []
            if (entityBindings.length === 0) continue
            const components = entity.components as FixtureRecord
            const sorted = entityBindings.slice().sort((left, right) => left.sortOrder - right.sortOrder)
            components.script = {
                enabled: true,
                scripts: Object.fromEntries(
                    sorted.map((binding) => [
                        binding.scriptName,
                        { enabled: binding.enabled, attributes: structuredClone(binding.attributeValues) }
                    ])
                ),
                order: sorted.map((binding) => binding.scriptName)
            }
        }
        const nativeBindings = readMmoommNativeSceneScriptBindings(payload as FixtureRecord)
        for (const binding of nativeBindings) {
            const directBinding = bindings.find((candidate) => candidate.scriptName === binding.scriptName)
            if (!directBinding) throw new Error(`Fixture test is missing direct binding ${binding.scriptName}`)
            directBinding.sortOrder = binding.sortOrder
        }
        mutate?.(payload as FixtureRecord)
        const payloadFile = scene?.payloadFile
        if (!payloadFile || typeof payloadFile !== 'object' || Array.isArray(payloadFile)) {
            throw new Error('Fixture test is missing the authoring bundled scene payload')
        }
        ;(payloadFile as FixtureRecord).snapshotContentBase64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
    })

test('accepts the canonical MMOOMM app fixture', () => {
    assertMmoommAppFixtureEnvelopeContract(fixture)
})

test('rejects invalid primary navigation icons and unapproved Object menu entries', () => {
    const withInvalidIcon = withEntityMutation((entities) => {
        const space = Object.values(entities).find((entity) => {
            const codename = entity.codename
            return Boolean(
                codename &&
                    typeof codename === 'object' &&
                    (codename as FixtureRecord).locales &&
                    (((codename as FixtureRecord).locales as FixtureRecord).en as FixtureRecord | undefined)?.content === 'FlightWorld'
            )
        })
        if (!space) throw new Error('Fixture test is missing the Space Object')
        const config = space.config as FixtureRecord
        const runtime = config.runtime as FixtureRecord
        runtime.icon = 'not-a-supported-menu-icon'
    })
    expectContractFailure(withInvalidIcon, 'must be explicitly selected for primary navigation with its semantic icon')

    const withUnexpectedPrimaryObject = withEntityMutation((entities) => {
        const flightShip = Object.values(entities).find((entity) => {
            const codename = entity.codename
            return Boolean(
                codename &&
                    typeof codename === 'object' &&
                    (codename as FixtureRecord).locales &&
                    (((codename as FixtureRecord).locales as FixtureRecord).en as FixtureRecord | undefined)?.content === 'FlightShip'
            )
        })
        if (!flightShip) throw new Error('Fixture test is missing FlightShip')
        flightShip.config = { ...(flightShip.config as FixtureRecord), runtime: { menuVisibility: 'primary', icon: 'apps' } }
    })
    expectContractFailure(withUnexpectedPrimaryObject, 'must expose exactly Space and Visual Linkup Lab')
})

test('rejects Visual Linkup Lab root child reordering', () => {
    const envelope = withMutation((projects) => {
        const scene = projects.scenes.find((candidate) => {
            const payload = candidate.payload
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
            const entities = (payload as FixtureRecord).entities
            return (
                Array.isArray(entities) &&
                entities.some(
                    (entity) =>
                        Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'Linkup Lab 01 White Link Halo'
                )
            )
        })
        const payload = scene?.payload
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('Fixture test is missing the Visual Linkup Lab scene payload')
        }
        const entities = (payload as FixtureRecord).entities
        if (!Array.isArray(entities)) throw new Error('Fixture test is missing Visual Linkup Lab entities')
        const root = entities.find(
            (candidate): candidate is FixtureRecord => Boolean(candidate) && typeof candidate === 'object' && candidate.name === 'Root'
        )
        if (!root || !Array.isArray(root.children) || root.children.length < 2) {
            throw new Error('Fixture test is missing Visual Linkup Lab root children')
        }
        ;[root.children[0], root.children[1]] = [root.children[1], root.children[0]]
        const payloadFile = scene?.payloadFile
        if (!payloadFile || typeof payloadFile !== 'object' || Array.isArray(payloadFile)) {
            throw new Error('Fixture test is missing the Visual Linkup Lab bundled scene payload')
        }
        ;(payloadFile as FixtureRecord).snapshotContentBase64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
    })
    expectContractFailure(envelope, 'root children must preserve deterministic semantic authoring order')
})

test('rejects duplicate script asset ids and names', () => {
    const duplicateId = withMutation((projects) => {
        const first = requireArrayItem(projects.scriptAssets, 0, 'script asset')
        const second = requireArrayItem(projects.scriptAssets, 1, 'script asset')
        second.id = first.id
    })
    expectContractFailure(duplicateId, 'PlayCanvas script asset ids must be unique')

    const duplicateName = withMutation((projects) => {
        const first = requireArrayItem(projects.scriptAssets, 0, 'script asset')
        const second = requireArrayItem(projects.scriptAssets, 1, 'script asset')
        second.scriptName = first.scriptName
    })
    expectContractFailure(duplicateName, 'PlayCanvas script asset names must be unique')
})

test('rejects generated artifacts whose decoded bytes do not match the declared hash', () => {
    const envelope = withMutation((projects) => {
        const artifact = requireArrayItem(projects.generatedArtifacts, 0, 'generated artifact')
        const outputFile = requireOutputFile(artifact)
        outputFile.snapshotContentBase64 = Buffer.from('tampered artifact bytes', 'utf8').toString('base64')
    })
    expectContractFailure(envelope, 'output file hash does not match its decoded bytes')
})

test('requires a strict one-to-one script asset and generated artifact mapping', () => {
    const duplicateMapping = withMutation((projects) => {
        const firstAsset = requireArrayItem(projects.scriptAssets, 0, 'script asset')
        const secondArtifact = requireArrayItem(projects.generatedArtifacts, 1, 'generated artifact')
        secondArtifact.scriptAssetId = firstAsset.id
        secondArtifact.scriptName = firstAsset.scriptName
        secondArtifact.scriptKind = firstAsset.scriptKind
    })
    expectContractFailure(duplicateMapping, 'generated artifact script asset mappings must be unique')

    const missingArtifact = withMutation((projects) => {
        projects.generatedArtifacts.pop()
    })
    expectContractFailure(missingArtifact, 'exactly one generated artifact for every PlayCanvas script asset')
})

test('rejects a runtime artifact URL that diverges from the generated artifact bytes', () => {
    const envelope = withMutation((projects) => {
        const manifest = requireArrayItem(projects.runtimeManifests, 1, 'runtime manifest')
        const scripts = manifest.scripts
        if (!Array.isArray(scripts)) throw new Error('Fixture test manifest is missing scripts')
        const script = scripts.find(
            (candidate): candidate is FixtureRecord =>
                Boolean(candidate) && typeof candidate === 'object' && (candidate as FixtureRecord).scriptName === 'flightControl'
        )
        if (!script) throw new Error('Fixture test is missing flightControl runtime script')
        script.artifactUrl = `data:text/javascript;base64,${Buffer.from('tampered runtime bytes', 'utf8').toString('base64')}`
    })
    expectContractFailure(envelope, 'artifact URL bytes must match its generated artifact')
})

test('requires exactly one enabled scene binding for every published script asset', () => {
    const missingBinding = withMutation((projects) => {
        projects.sceneScriptBindings.splice(0, 1)
    })
    expectContractFailure(missingBinding, 'exactly one enabled scene binding for every PlayCanvas script asset')

    const duplicateBinding = withMutation((projects) => {
        const binding = requireArrayItem(projects.sceneScriptBindings, 0, 'scene script binding')
        projects.sceneScriptBindings.push({ ...binding, id: `${String(binding.id)}-duplicate`, sortOrder: 3 })
    })
    expectContractFailure(duplicateBinding, 'exactly one enabled binding per script asset')
})

test('accepts native scene-canonical authoring bindings while keeping Visual Linkup Lab unmanaged', () => {
    const envelope = withNativeAuthoringScene()
    assertMmoommAppFixtureEnvelopeContract(envelope)
})

test('rejects missing and duplicate native authoring script bindings', () => {
    const missing = withNativeAuthoringScene((payload) => {
        const entities = payload.entities
        if (!Array.isArray(entities)) throw new Error('Fixture test native scene is missing entities')
        const ship = entities.find(
            (entity): entity is FixtureRecord =>
                Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'MMOOMM Ship'
        )
        if (!ship) throw new Error('Fixture test native scene is missing the ship')
        const components = ship.components as FixtureRecord
        const script = components.script as FixtureRecord
        delete (script.scripts as FixtureRecord).remoteShips
        script.order = ['flightControl']
    })
    expectContractFailure(missing, 'native scene script binding count mismatch')

    const duplicate = withNativeAuthoringScene((payload) => {
        const entities = payload.entities
        if (!Array.isArray(entities)) throw new Error('Fixture test native scene is missing entities')
        const camera = entities.find(
            (entity): entity is FixtureRecord =>
                Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'MMOOMM Follow Camera'
        )
        if (!camera) throw new Error('Fixture test native scene is missing the camera')
        const script = (camera.components as FixtureRecord).script as FixtureRecord
        ;(script.scripts as FixtureRecord).flightControl = { enabled: true, attributes: {} }
        ;(script.order as string[]).push('flightControl')
    })
    expectContractFailure(duplicate, 'duplicate script binding flightControl')

    const extraDirect = withNativeAuthoringScene()
    const projects = extraDirect.snapshot.playcanvasProjects
    const binding = requireArrayItem(projects.sceneScriptBindings, 0, 'scene script binding')
    projects.sceneScriptBindings.push({
        ...binding,
        id: `${String(binding.id)}-extra-direct`,
        sortOrder: 99,
        enabled: false
    })
    extraDirect.snapshotHash = computeSnapshotHash(extraDirect.snapshot)
    expectContractFailure(extraDirect, 'native scene script binding count mismatch')
})

test('rejects native script order, attribute and enabled-state drift from direct shadow bindings', () => {
    const reordered = withNativeAuthoringScene((payload) => {
        const entities = payload.entities
        if (!Array.isArray(entities)) throw new Error('Fixture test native scene is missing entities')
        const ship = entities.find(
            (entity): entity is FixtureRecord =>
                Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'MMOOMM Ship'
        )
        if (!ship) throw new Error('Fixture test native scene is missing the ship')
        const script = (ship.components as FixtureRecord).script as FixtureRecord
        ;(script.order as string[]).reverse()
    })
    expectContractFailure(reordered, 'native scene script binding does not match its shadow binding')

    const changedAttributes = withNativeAuthoringScene((payload) => {
        const entities = payload.entities
        if (!Array.isArray(entities)) throw new Error('Fixture test native scene is missing entities')
        const ship = entities.find(
            (entity): entity is FixtureRecord =>
                Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'MMOOMM Ship'
        )
        if (!ship) throw new Error('Fixture test native scene is missing the ship')
        const script = (ship.components as FixtureRecord).script as FixtureRecord
        const flightControl = (script.scripts as FixtureRecord).flightControl as FixtureRecord
        ;(flightControl.attributes as FixtureRecord).controlledEntityId = 'tampered-entity'
    })
    expectContractFailure(changedAttributes, 'native scene script binding does not match its shadow binding: flightControl')

    const changedEnabled = withNativeAuthoringScene((payload) => {
        const entities = payload.entities
        if (!Array.isArray(entities)) throw new Error('Fixture test native scene is missing entities')
        const camera = entities.find(
            (entity): entity is FixtureRecord =>
                Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'MMOOMM Follow Camera'
        )
        if (!camera) throw new Error('Fixture test native scene is missing the camera')
        const script = (camera.components as FixtureRecord).script as FixtureRecord
        ;((script.scripts as FixtureRecord).followCamera as FixtureRecord).enabled = false
    })
    expectContractFailure(changedEnabled, 'native scene script binding does not match its shadow binding: followCamera')
})

test('rejects native components or direct bindings leaking into the Visual Linkup Lab project', () => {
    const nativeLeak = withMutation((projects) => {
        const scene = projects.scenes.find((candidate) => {
            const payload = candidate.payload
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
            const entities = (payload as FixtureRecord).entities
            return (
                Array.isArray(entities) &&
                entities.some(
                    (entity) =>
                        Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'Linkup Lab 01 ship Core'
                )
            )
        })
        const payload = scene?.payload
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('Fixture test is missing the Visual Linkup Lab scene payload')
        }
        const entities = (payload as FixtureRecord).entities
        if (!Array.isArray(entities)) throw new Error('Fixture test is missing Visual Linkup Lab entities')
        const entity = entities[0]
        if (!entity || typeof entity !== 'object' || Array.isArray(entity))
            throw new Error('Fixture test is missing a Visual Linkup Lab entity')
        const record = entity as FixtureRecord
        record.components = {
            ...((record.components as FixtureRecord | undefined) ?? {}),
            script: { enabled: true, scripts: {}, order: [] }
        }
        ;(scene as FixtureRecord).payload = payload
        const payloadFile = scene?.payloadFile
        if (!payloadFile || typeof payloadFile !== 'object' || Array.isArray(payloadFile)) {
            throw new Error('Fixture test is missing the Visual Linkup Lab bundled scene payload')
        }
        ;(payloadFile as FixtureRecord).snapshotContentBase64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
    })
    expectContractFailure(nativeLeak, 'Visual Linkup Lab scene must remain unmanaged')

    const directLeak = withMutation((projects) => {
        const visualLabScene = projects.scenes.find((candidate) => {
            const payload = candidate.payload
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
            const entities = (payload as FixtureRecord).entities
            return (
                Array.isArray(entities) &&
                entities.some(
                    (entity) =>
                        Boolean(entity) && typeof entity === 'object' && (entity as FixtureRecord).name === 'Linkup Lab 01 ship Core'
                )
            )
        })
        if (!visualLabScene?.id) throw new Error('Fixture test is missing the Visual Linkup Lab scene id')
        const binding = requireArrayItem(projects.sceneScriptBindings, 0, 'scene script binding')
        projects.sceneScriptBindings.push({
            ...binding,
            id: `${String(binding.id)}-visual-lab`,
            sceneId: visualLabScene.id,
            sortOrder: 99,
            enabled: false
        })
    })
    expectContractFailure(directLeak, 'Visual Linkup Lab project must not contain scene script bindings')
})
