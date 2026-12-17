import assert from 'node:assert/strict'
import test from 'node:test'
import {
    assertMmoommNativeSceneScriptBindings,
    assertMmoommSceneHasNoNativeScriptBindings,
    readMmoommNativeSceneScriptBindings,
    type MmoommNativeSceneScriptBinding
} from './mmoommNativeSceneScriptBindings.ts'

const scenePayload = () => ({
    schemaVersion: '1',
    entities: [
        {
            id: 'ship',
            name: 'MMOOMM Ship',
            components: {
                render: { enabled: true, type: 'box' },
                script: {
                    enabled: true,
                    scripts: {
                        flightControl: { enabled: true, attributes: { controlledEntityId: 'ship', speed: 36 } },
                        remoteShips: { enabled: true, attributes: { controlledEntityId: 'ship', fallbackScale: [12, 4, 4] } }
                    },
                    order: ['flightControl', 'remoteShips']
                }
            }
        },
        {
            id: 'camera',
            name: 'MMOOMM Follow Camera',
            components: {
                camera: { enabled: true },
                script: {
                    enabled: true,
                    scripts: {
                        followCamera: { enabled: false, attributes: { controlledEntityId: 'ship', distance: 48 } }
                    },
                    order: ['followCamera']
                }
            }
        },
        { id: 'station', name: 'MMOOMM Station', components: { render: { enabled: true, type: 'box' } } }
    ]
})

const expectedBindings: MmoommNativeSceneScriptBinding[] = [
    {
        sceneEntityStableId: 'ship',
        scriptName: 'flightControl',
        attributeValues: { controlledEntityId: 'ship', speed: 36 },
        sortOrder: 0,
        enabled: true
    },
    {
        sceneEntityStableId: 'ship',
        scriptName: 'remoteShips',
        attributeValues: { controlledEntityId: 'ship', fallbackScale: [12, 4, 4] },
        sortOrder: 1,
        enabled: true
    },
    {
        sceneEntityStableId: 'camera',
        scriptName: 'followCamera',
        attributeValues: { controlledEntityId: 'ship', distance: 48 },
        sortOrder: 0,
        enabled: false
    }
]

test('reads tagged Editor v2.30.4 script components using per-entity script order', () => {
    assert.deepEqual(readMmoommNativeSceneScriptBindings(scenePayload()), expectedBindings)
    assertMmoommNativeSceneScriptBindings(scenePayload(), expectedBindings)
})

test('keeps binding order stable when Editor reorders scene entities', () => {
    const original = scenePayload()
    const reordered = scenePayload()
    reordered.entities.reverse()

    const project = (payload: ReturnType<typeof scenePayload>) =>
        readMmoommNativeSceneScriptBindings(payload)
            .map(({ sceneEntityStableId, scriptName, sortOrder }) => ({ sceneEntityStableId, scriptName, sortOrder }))
            .sort((left, right) => left.scriptName.localeCompare(right.scriptName))

    assert.deepEqual(project(reordered), project(original))
})

test('rejects duplicate scripts, malformed order and missing target entities without writing', () => {
    const duplicate = scenePayload()
    ;(duplicate.entities[1].components.script.scripts as Record<string, unknown>).flightControl = { enabled: true, attributes: {} }
    ;(duplicate.entities[1].components.script.order as string[]).unshift('flightControl')
    assert.throws(() => readMmoommNativeSceneScriptBindings(duplicate), /duplicate script binding flightControl/)

    const malformed = scenePayload()
    malformed.entities[0].components.script.order = ['flightControl']
    assert.throws(() => readMmoommNativeSceneScriptBindings(malformed), /order must match its scripts exactly once/)
})

test('rejects native order, attribute and enabled-state drift from canonical bindings', () => {
    const changedAttributes = scenePayload()
    ;(
        changedAttributes.entities[0].components.script.scripts as Record<string, { attributes: Record<string, unknown> }>
    ).flightControl.attributes.speed = 99
    assert.throws(() => assertMmoommNativeSceneScriptBindings(changedAttributes, expectedBindings), /flightControl/)

    const changedEnabled = scenePayload()
    ;(changedEnabled.entities[1].components.script.scripts as Record<string, { enabled: boolean }>).followCamera.enabled = true
    assert.throws(() => assertMmoommNativeSceneScriptBindings(changedEnabled, expectedBindings), /followCamera/)

    const disabledComponent = scenePayload()
    disabledComponent.entities[0].components.script.enabled = false
    const shipBindings = readMmoommNativeSceneScriptBindings(disabledComponent).filter((binding) => binding.sceneEntityStableId === 'ship')
    assert.deepEqual(
        shipBindings.map((binding) => binding.enabled),
        [false, false]
    )
    assert.throws(() => assertMmoommNativeSceneScriptBindings(disabledComponent, expectedBindings), /flightControl/)

    const disabledEntity = scenePayload()
    disabledEntity.entities[0].enabled = false
    assert.deepEqual(
        readMmoommNativeSceneScriptBindings(disabledEntity)
            .filter((binding) => binding.sceneEntityStableId === 'ship')
            .map((binding) => binding.enabled),
        [false, false]
    )

    const changedOrder = scenePayload()
    ;(changedOrder.entities[0].components.script.order as string[]).reverse()
    assert.throws(() => assertMmoommNativeSceneScriptBindings(changedOrder, expectedBindings), /flightControl/)
})

test('keeps the Visual Linkup Lab project unmanaged and rejects even an empty script component', () => {
    const visualLabPayload = {
        schemaVersion: '1',
        entities: [{ id: 'lab', name: 'Linkup Lab 01 ship Core', components: { render: { enabled: true, type: 'box' } } }]
    }
    assertMmoommSceneHasNoNativeScriptBindings(visualLabPayload)
    assert.throws(
        () =>
            assertMmoommSceneHasNoNativeScriptBindings({
                ...visualLabPayload,
                entities: [
                    {
                        ...visualLabPayload.entities[0],
                        components: { ...visualLabPayload.entities[0].components, script: { scripts: {}, order: [] } }
                    }
                ]
            }),
        /remain unmanaged/
    )
})
