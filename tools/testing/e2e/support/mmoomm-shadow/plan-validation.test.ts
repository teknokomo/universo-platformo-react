import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { assertBindings } from './authoring-validation'
import { assertSafeShadowJson, parseMmoommShadowPlanBytes, sha256ShadowJson, validateMmoommShadowPlan } from './plan-validation'
import { createValidShadowPlanFixture } from './test-fixtures'
import { MMOOMM_SHADOW_PLAN_STEP_TYPES } from './types'

const valid = () => createValidShadowPlanFixture()
const params = (plan: ReturnType<typeof valid>, type: ReturnType<typeof valid>['steps'][number]['type']): Record<string, unknown> =>
    plan.steps.find((step) => step.type === type)!.params

describe('MMOOMM shadow plan validation', () => {
    it('accepts the complete ordered self-contained plan', () => {
        const plan = validateMmoommShadowPlan(valid())
        expect(plan.steps).toHaveLength(32)
        expect(plan.steps[0].type).toBe('deleteCanonicalMmoommMetahubs')
        expect(plan.steps.at(-1)?.type).toBe('exportSnapshot')
        expect(plan.steps.findIndex((step) => step.type === 'createDomainObjects')).toBeGreaterThan(
            plan.steps.findIndex((step) => step.type === 'createObjectCollections')
        )
        expect(plan.steps.findIndex((step) => step.type === 'seedDomainRows')).toBeGreaterThan(
            plan.steps.findIndex((step) => step.type === 'createMiningObjects')
        )
        expect(plan.steps.findIndex((step) => step.type === 'seedDomainRows')).toBeLessThan(
            plan.steps.findIndex((step) => step.type === 'authorScripts')
        )
        expect(plan.steps.findIndex((step) => step.type === 'seedDomainRows')).toBeLessThan(
            plan.steps.findIndex((step) => step.type === 'publishProjects')
        )
    })

    it('validates the exact bounded UTF-8 bytes used for execution evidence', () => {
        const bytes = new TextEncoder().encode(JSON.stringify(valid()))
        const parsed = parseMmoommShadowPlanBytes(bytes, 'generated-plan.json')

        expect(parsed).toEqual(validateMmoommShadowPlan(JSON.parse(new TextDecoder().decode(bytes)) as unknown))
        expect(() => parseMmoommShadowPlanBytes(Uint8Array.of(0xff), 'generated-plan.json')).toThrow('plan is not valid UTF-8 JSON')
    })

    it('accepts typed object and enumeration references to earlier seed rows', () => {
        const plan = valid()
        expect(validateMmoommShadowPlan(plan).steps).toHaveLength(32)
    })

    it('rejects schemaVersion 1 plans that omit required domain authoring steps', () => {
        const plan = valid()
        const planWithoutDomainSteps = plan.steps
            .filter((step) => step.type !== 'createDomainObjects' && step.type !== 'seedDomainRows')
            .map((step, index, steps) => ({
                id: step.id,
                type: step.type,
                ...(index === 0 ? {} : { dependsOn: [steps[index - 1]!.type] }),
                params: step.params
            }))
        expect(() => validateMmoommShadowPlan({ ...plan, steps: planWithoutDomainSteps })).toThrow(
            new RegExp(`expected exactly ${MMOOMM_SHADOW_PLAN_STEP_TYPES.length} ordered steps`, 'u')
        )
    })

    it.each([
        [
            'unknown object fields',
            (plan: ReturnType<typeof valid>) => {
                const objects = params(plan, 'createDomainObjects').objects as Array<Record<string, unknown>>
                objects[0].unexpected = true
            }
        ],
        [
            'unknown component fields',
            (plan: ReturnType<typeof valid>) => {
                const objects = params(plan, 'createDomainObjects').objects as Array<{
                    components: Array<Record<string, unknown>>
                }>
                objects[0].components[0].unexpected = true
            }
        ],
        [
            'unknown row fields',
            (plan: ReturnType<typeof valid>) => {
                const rows = params(plan, 'seedDomainRows').rows as Array<Record<string, unknown>>
                rows[0].unexpected = true
            }
        ],
        [
            'seed value with the wrong component type',
            (plan: ReturnType<typeof valid>) => {
                const rows = params(plan, 'seedDomainRows').rows as Array<{ data: Record<string, unknown> }>
                rows[0].data.Code = 42
            }
        ],
        [
            'reference value whose target differs from its component',
            (plan: ReturnType<typeof valid>) => {
                const rows = params(plan, 'seedDomainRows').rows as Array<{ data: Record<string, unknown> }>
                rows[1].data.Route = { $objectRef: { objectCodename: 'FlightWaypoint', key: 'later' } }
            }
        ],
        [
            'malformed nested object reference',
            (plan: ReturnType<typeof valid>) => {
                const rows = params(plan, 'seedDomainRows').rows as Array<{ data: Record<string, unknown> }>
                rows[1].data.Destination = { $objectRef: { objectCodename: 'FlightRoute', key: 'home', extra: true } }
            }
        ],
        [
            'forward object reference',
            (plan: ReturnType<typeof valid>) => {
                const rows = params(plan, 'seedDomainRows').rows as Array<{
                    objectCodename: string
                    key: string
                    data: Record<string, unknown>
                }>
                rows[1].data.Destination = { $objectRef: { objectCodename: 'FlightRoute', key: 'later' } }
                rows.push({ objectCodename: 'FlightRoute', key: 'later', data: { Code: 'later' } })
            }
        ],
        [
            'duplicate keys for one object',
            (plan: ReturnType<typeof valid>) => {
                const rows = params(plan, 'seedDomainRows').rows as Array<Record<string, unknown>>
                rows.push({ ...rows[0] })
            }
        ],
        [
            'duplicate domain object codenames',
            (plan: ReturnType<typeof valid>) => {
                const objects = params(plan, 'createDomainObjects').objects as Array<{ codename: string }>
                objects[1].codename = objects[0].codename
            }
        ],
        [
            'domain object codename conflicts with an earlier planned object',
            (plan: ReturnType<typeof valid>) => {
                const objects = params(plan, 'createDomainObjects').objects as Array<{ codename: string }>
                objects[0].codename = 'FlightWorld'
            }
        ],
        [
            'unknown component reference target',
            (plan: ReturnType<typeof valid>) => {
                const objects = params(plan, 'createDomainObjects').objects as Array<{
                    components: Array<{ ref?: { codename: string } }>
                }>
                objects[0].components[1].ref!.codename = 'MissingRoute'
            }
        ]
    ])('fails closed for %s', (_label, mutate) => {
        const plan = valid()
        mutate(plan)
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/Invalid MMOOMM shadow plan/)
    })

    it.each([
        [
            'wrong product',
            (plan: ReturnType<typeof valid>) => {
                plan.product = 'other' as never
            }
        ],
        [
            'wrong schema version',
            (plan: ReturnType<typeof valid>) => {
                plan.schemaVersion = 2 as never
            }
        ],
        [
            'unknown envelope field',
            (plan: ReturnType<typeof valid>) => {
                Object.assign(plan, { fixture: true })
            }
        ],
        [
            'empty bundle',
            (plan: ReturnType<typeof valid>) => {
                plan.sourceBundle.projects = []
            }
        ],
        [
            'invalid compatibility hash',
            (plan: ReturnType<typeof valid>) => {
                plan.platformCompatibility.editorBuildLockHash = 'hash'
            }
        ]
    ])('fails closed for %s', (_label, mutate) => {
        const plan = valid()
        mutate(plan)
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/Invalid MMOOMM shadow plan/)
    })

    it.each([
        [
            'unknown type',
            (plan: ReturnType<typeof valid>) => {
                plan.steps[3].type = 'unknown' as never
            }
        ],
        [
            'out-of-order type',
            (plan: ReturnType<typeof valid>) => {
                ;[plan.steps[3], plan.steps[4]] = [plan.steps[4], plan.steps[3]]
            }
        ],
        [
            'duplicate id',
            (plan: ReturnType<typeof valid>) => {
                plan.steps[2].id = plan.steps[1].id
            }
        ],
        [
            'forward dependency',
            (plan: ReturnType<typeof valid>) => {
                plan.steps[1].dependsOn = ['createProject']
            }
        ],
        [
            'self dependency',
            (plan: ReturnType<typeof valid>) => {
                plan.steps[1].dependsOn = ['createMetahub']
            }
        ],
        [
            'missing step',
            (plan: ReturnType<typeof valid>) => {
                plan.steps.pop()
            }
        ]
    ])('fails closed for %s', (_label, mutate) => {
        const plan = valid()
        mutate(plan)
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/Invalid MMOOMM shadow plan/)
    })

    it('requires the real Platformo export surface without synthetic publication fields', () => {
        const plan = valid()
        const exportParams = params(plan, 'exportSnapshot')
        exportParams.include = ['metahub', 'publication', 'sourceInstance', 'snapshot']
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/must contain exactly metahub, snapshot in order/)
    })

    it('requires every planned script to have exactly one scene binding before execution', () => {
        const plan = valid()
        const bindings = params(plan, 'bindSceneScripts').bindings as Array<Record<string, unknown>>
        bindings.push({ ...bindings[0] })
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/duplicate identities|must reference every planned identity exactly once/)
    })

    it('allows the same script sort order on different scene entities', () => {
        expect(() =>
            assertBindings(
                {
                    projectCodename: 'mmoomm_authoring',
                    sceneCodename: 'main-scene',
                    bindings: [
                        { sceneEntityStableId: 'ship', scriptName: 'flightControl', attributeValues: {}, sortOrder: 0, enabled: true },
                        { sceneEntityStableId: 'camera', scriptName: 'followCamera', attributeValues: {}, sortOrder: 0, enabled: true }
                    ]
                },
                '$.steps[24].params'
            )
        ).not.toThrow()
    })

    it('rejects non-library modules in general scope before execution', () => {
        const plan = valid()
        const modules = params(plan, 'createRuntimeModules').modules as Array<{ role: string; scope: string }>
        modules[0].scope = 'general'
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/general runtime modules must use the library role/)
    })

    it('verifies embedded source text and canonical scene payload hashes', () => {
        const changedText = valid()
        const scripts = changedText.steps.find((step) => step.type === 'authorScripts')!.params.scripts as Array<{
            source: { text: string }
        }>
        scripts[0].source.text += 'changed'
        expect(() => validateMmoommShadowPlan(changedText)).toThrow(/does not match source.text/)

        const changedScene = valid()
        const scenes = changedScene.steps.find((step) => step.type === 'authorScene')!.params.scenes as Array<{
            payload: { entities: unknown[] }
        }>
        scenes[0].payload.entities.push({ id: 'extra', components: {} })
        expect(() => validateMmoommShadowPlan(changedScene)).toThrow(/does not match the embedded JSON payload/)
    })

    it('rejects script components in a base authorScene payload', () => {
        const plan = valid()
        const scenes = plan.steps.find((step) => step.type === 'authorScene')!.params.scenes as Array<{
            payload: { entities: Array<{ components: Record<string, unknown> }> }
            payloadSha256: string
            source: { sha256: string }
        }>
        scenes[0].payload.entities[0].components.script = { scripts: {} }
        scenes[0].payloadSha256 = sha256ShadowJson(scenes[0].payload)
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/base authorScene payload must not contain script bindings/)
    })

    it('rejects dangerous keys, excessive depth and non-JSON values', () => {
        expect(() => assertSafeShadowJson(JSON.parse('{"safe":{"__proto__":{"polluted":true}}}'))).toThrow(/dangerous object keys/)
        let deeplyNested: Record<string, unknown> = {}
        for (let depth = 0; depth < 66; depth += 1) deeplyNested = { nested: deeplyNested }
        expect(() => assertSafeShadowJson(deeplyNested)).toThrow(/nesting/)
        expect(() => assertSafeShadowJson({ value: Number.POSITIVE_INFINITY })).toThrow(/non-finite/)
        expect(() => assertSafeShadowJson({ value: () => undefined })).toThrow(/not JSON-safe/)
    })

    it('rejects unknown parameter fields and source-bundle identity drift', () => {
        const unknownParam = valid()
        unknownParam.steps.find((step) => step.type === 'authorScripts')!.params.unexpected = true
        expect(() => validateMmoommShadowPlan(unknownParam)).toThrow(/unknown parameter fields/)

        const bundleDrift = valid()
        bundleDrift.sourceBundle.productVersion = '0.2.0'
        expect(() => validateMmoommShadowPlan(bundleDrift)).toThrow(/sourceBundle.productVersion/)
    })

    it('separates canonical payload hashes from raw source inventory hashes', () => {
        const nonCanonical = valid()
        const scenes = nonCanonical.steps.find((step) => step.type === 'authorScene')!.params.scenes as Array<{
            payload: unknown
            payloadSha256: string
        }>
        scenes[0].payloadSha256 = createHash('sha256').update(JSON.stringify(scenes[0].payload), 'utf8').digest('hex')
        expect(() => validateMmoommShadowPlan(nonCanonical)).toThrow(/payloadSha256.*does not match the embedded JSON payload/)

        const rawSourceDrift = valid()
        const driftedScenes = rawSourceDrift.steps.find((step) => step.type === 'authorScene')!.params.scenes as Array<{
            source: { sha256: string }
        }>
        driftedScenes[0].source.sha256 = 'c'.repeat(64)
        expect(() => validateMmoommShadowPlan(rawSourceDrift)).toThrow(/source.sha256.*does not match sourceBundle.files/)
    })

    it('rejects unsafe source paths and duplicate project identities', () => {
        const traversal = valid()
        const projects = traversal.steps.find((step) => step.type === 'createProject')!.params.projects as Array<{
            manifest: { file: string }
        }>
        projects[0].manifest.file = '../outside.json'
        expect(() => validateMmoommShadowPlan(traversal)).toThrow(/path traversal/)

        const duplicate = valid()
        const duplicateProjects = duplicate.steps.find((step) => step.type === 'createProject')!.params.projects as Array<{
            codename: string
        }>
        duplicateProjects[1].codename = duplicateProjects[0].codename
        expect(() => validateMmoommShadowPlan(duplicate)).toThrow(/duplicate identities/)
    })

    it.each([
        [
            'array instead of singular economy constants',
            (plan: ReturnType<typeof valid>) => {
                params(plan, 'createEconomyConstants').constants = []
            }
        ],
        [
            'array instead of singular mining object',
            (plan: ReturnType<typeof valid>) => {
                params(plan, 'createMiningObjects').object = []
            }
        ],
        [
            'missing localized movement command name',
            (plan: ReturnType<typeof valid>) => {
                delete (params(plan, 'createMovementCommands').name as Record<string, unknown>).ru
            }
        ],
        [
            'unknown nested component field',
            (plan: ReturnType<typeof valid>) => {
                const objects = params(plan, 'createEconomyObjects').objects as Array<{ components: Array<Record<string, unknown>> }>
                objects[0].components[0].unexpected = true
            }
        ],
        [
            'non-boolean serverOwned flag',
            (plan: ReturnType<typeof valid>) => {
                const object = params(plan, 'createMiningObjects').object as { components: Array<Record<string, unknown>> }
                object.components[8].serverOwned = 'true'
            }
        ],
        [
            'unknown operation object reference',
            (plan: ReturnType<typeof valid>) => {
                ;(params(plan, 'configureOperationPosting').behavior as Record<string, unknown>).objectCodename = 'MissingOperation'
            }
        ],
        [
            'unknown seed enumeration value reference',
            (plan: ReturnType<typeof valid>) => {
                const rows = params(plan, 'seedEconomyRows').rows as Array<{ data: { Unit?: { valueCodename: string } } }>
                rows[1].data.Unit!.valueCodename = 'MissingUnit'
            }
        ],
        [
            'runtime script expectation drift',
            (plan: ReturnType<typeof valid>) => {
                const projects = params(plan, 'verifyRuntime').projects as Array<{ expectedScriptNames: string[] }>
                projects[0].expectedScriptNames = []
            }
        ],
        [
            'source bundle compatibility drift',
            (plan: ReturnType<typeof valid>) => {
                ;(plan.sourceBundle.platformCompatibility as Record<string, unknown>).editor = 'v0.0.0'
            }
        ]
    ])('fails closed for %s', (_label, mutate) => {
        const plan = valid()
        mutate(plan)
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/Invalid MMOOMM shadow plan/)
    })
})
