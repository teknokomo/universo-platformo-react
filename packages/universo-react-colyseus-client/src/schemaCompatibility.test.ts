import { ArraySchema, Decoder, Encoder, MapSchema, Schema, SetSchema, StateView, defineTypes } from '@colyseus/schema'
import { describe, expect, it } from 'vitest'

class GoldenVector3 extends Schema {
    declare x: number
    declare y: number
    declare z: number

    constructor() {
        super()
        this.x = 0
        this.y = 0
        this.z = 0
    }
}

class GoldenItem extends Schema {
    declare id: string
    declare value: number
    declare active: boolean

    constructor() {
        super()
        this.id = ''
        this.value = 0
        this.active = false
    }
}

class GoldenWorld extends Schema {
    declare version: number
    declare title: string
    declare position: GoldenVector3
    declare items: ArraySchema<GoldenItem>
    declare inventory: MapSchema<number>
    declare tags: SetSchema<string>

    constructor() {
        super()
        this.version = 0
        this.title = ''
        this.position = new GoldenVector3()
        this.items = new ArraySchema<GoldenItem>()
        this.inventory = new MapSchema<number>()
        this.tags = new SetSchema<string>()
    }
}

defineTypes(GoldenVector3, { x: 'number', y: 'number', z: 'number' })
defineTypes(GoldenItem, { id: 'string', value: 'number', active: 'boolean' })
defineTypes(GoldenWorld, {
    version: 'number',
    title: 'string',
    position: GoldenVector3,
    items: { array: GoldenItem },
    inventory: { map: 'number' },
    tags: { set: 'string' }
})

// Captured from @colyseus/schema 4.0.31 Encoder.encodeAll() with the field order above.
const GOLDEN_WORLD_HEX =
    '800181a276318201830284058506ff01800181028203ff02800003800104ff0380a161810a8201ff0480a16281148200ff058000a36f7265058001a46675656c02ff068000a5616c7068618001a462657461'

const createGoldenWorld = (): GoldenWorld => {
    const state = new GoldenWorld()
    state.version = 1
    state.title = 'v1'
    state.position.assign({ x: 1, y: 2, z: 3 })
    state.items.push(
        new GoldenItem().assign({ id: 'a', value: 10, active: true }),
        new GoldenItem().assign({ id: 'b', value: 20, active: false })
    )
    state.inventory.set('ore', 5)
    state.inventory.set('fuel', 2)
    state.tags.add('alpha')
    state.tags.add('beta')
    return state
}

class ViewItem extends Schema {
    declare id: string
    declare value: number

    constructor() {
        super()
        this.id = ''
        this.value = 0
    }
}

class ViewWorld extends Schema {
    declare tick: number
    declare items: ArraySchema<ViewItem>

    constructor() {
        super()
        this.tick = 0
        this.items = new ArraySchema<ViewItem>()
    }
}

defineTypes(ViewItem, { id: 'string', value: 'number' })
defineTypes(ViewWorld, { tick: 'number', items: { array: ViewItem, view: true } })

class ArrayWorld extends Schema {
    declare primitiveItems: ArraySchema<string>
    declare schemaItems: ArraySchema<GoldenItem>

    constructor() {
        super()
        this.primitiveItems = new ArraySchema<string>()
        this.schemaItems = new ArraySchema<GoldenItem>()
    }
}

defineTypes(ArrayWorld, {
    primitiveItems: { array: 'string' },
    schemaItems: { array: GoldenItem }
})

describe('@colyseus/schema 4.0.31 browser wire compatibility', () => {
    it('matches the golden full-state bytes and decodes every collection type', () => {
        const state = createGoldenWorld()
        const encoder = new Encoder(state)
        const bytes = encoder.encodeAll()

        expect(Buffer.from(bytes).toString('hex')).toBe(GOLDEN_WORLD_HEX)

        const decoded = new GoldenWorld()
        new Decoder(decoded).decode(bytes)

        expect(decoded.toJSON()).toEqual({
            version: 1,
            title: 'v1',
            position: { x: 1, y: 2, z: 3 },
            items: [
                { id: 'a', value: 10, active: true },
                { id: 'b', value: 20, active: false }
            ],
            inventory: { ore: 5, fuel: 2 },
            tags: ['alpha', 'beta']
        })
        expect(decoded.items).toBeInstanceOf(ArraySchema)
        expect(decoded.inventory).toBeInstanceOf(MapSchema)
        expect(decoded.tags).toBeInstanceOf(SetSchema)
    })

    it('applies collection and primitive deltas after the golden full state', () => {
        const state = createGoldenWorld()
        const encoder = new Encoder(state)
        const decoded = new GoldenWorld()
        const decoder = new Decoder(decoded)
        decoder.decode(encoder.encodeAll())
        encoder.discardChanges()

        state.version = 2
        state.title = 'v2'
        state.items.push(new GoldenItem().assign({ id: 'c', value: 30, active: true }))
        state.inventory.set('water', 7)
        state.tags.add('gamma')
        decoder.decode(encoder.encode())

        expect(decoded.version).toBe(2)
        expect(decoded.title).toBe('v2')
        expect(decoded.items.toArray().map((item) => item.id)).toEqual(['a', 'b', 'c'])
        expect(Object.fromEntries(decoded.inventory.entries())).toEqual({ ore: 5, fuel: 2, water: 7 })
        expect(decoded.tags.toArray()).toEqual(['alpha', 'beta', 'gamma'])
    })

    it('grows a StateView across incremental client patches without losing earlier items', () => {
        const state = new ViewWorld()
        const encoder = new Encoder(state)
        const decoded = new ViewWorld()
        const decoder = new Decoder(decoded)
        decoder.decode(encoder.encodeAll())
        encoder.discardChanges()

        const view = new StateView(true)
        const applyPatch = (): void => {
            state.tick += 1
            const shared = encoder.encode()
            const iterator = { offset: shared.length }
            const bytes = encoder.encodeView(view, shared.length, iterator)
            decoder.decode(bytes)
            encoder.discardChanges()
        }

        const first = new ViewItem().assign({ id: 'first', value: 1 })
        state.items.push(first)
        view.add(first)
        applyPatch()

        expect(view.items.map((item) => (item as ViewItem).id)).toEqual(['first'])
        expect(decoded.items.toArray().map((item) => item.id)).toEqual(['first'])

        const second = new ViewItem().assign({ id: 'second', value: 2 })
        state.items.push(second)
        view.add(second)
        applyPatch()

        expect(view.items.map((item) => (item as ViewItem).id)).toEqual(['first', 'second'])
        expect(view.has(first)).toBe(true)
        expect(view.has(second)).toBe(true)
        expect(decoded.tick).toBe(2)
        expect(decoded.items.toArray().map((item) => item.id)).toEqual(['first', 'second'])
    })

    it('keeps ArraySchema child indexes stable through reindex and later append patches', () => {
        const state = new ArrayWorld()
        state.primitiveItems.push('a', 'b', 'c')
        state.schemaItems.push(
            new GoldenItem().assign({ id: 'a', value: 1, active: true }),
            new GoldenItem().assign({ id: 'b', value: 2, active: false }),
            new GoldenItem().assign({ id: 'c', value: 3, active: true })
        )

        const encoder = new Encoder(state)
        const decoded = new ArrayWorld()
        const decoder = new Decoder(decoded)
        decoder.decode(encoder.encodeAll())
        encoder.discardChanges()

        state.primitiveItems.reverse()
        state.schemaItems.reverse()
        decoder.decode(encoder.encode())
        encoder.discardChanges()

        expect(decoded.primitiveItems.toArray()).toEqual(['c', 'b', 'a'])
        expect(decoded.schemaItems.toArray().map((item) => item.id)).toEqual(['c', 'b', 'a'])

        state.primitiveItems.push('d')
        state.schemaItems.push(new GoldenItem().assign({ id: 'd', value: 4, active: false }))
        decoder.decode(encoder.encode())

        expect(decoded.primitiveItems.toArray()).toEqual(['c', 'b', 'a', 'd'])
        expect(decoded.schemaItems.toArray().map((item) => item.id)).toEqual(['c', 'b', 'a', 'd'])
        expect(decoded.schemaItems.toArray().map((item) => item.value)).toEqual([3, 2, 1, 4])
    })
})
