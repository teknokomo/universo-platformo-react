import fs from 'node:fs/promises'
import {
    MMOOMM_SHADOW_PLAN_STEP_TYPES,
    type MmoommShadowPlan,
    type MmoommShadowPlanStep,
    type MmoommShadowStepType,
    type PlatformCompatibility
} from './types'
import {
    SHADOW_PLAN_LIMITS,
    ShadowPlanValidationError,
    array,
    assertSafeShadowJson,
    fail,
    literal,
    record,
    text,
    unique
} from './validation-core'
import { assertCompatibility, assertSourceBundle } from './envelope-validation'
import { assertPlanReferences } from './plan-references'
import { validateStepParams } from './step-validation'

export {
    SHADOW_PLAN_LIMITS,
    ShadowPlanValidationError,
    assertSafeShadowJson,
    canonicalizeShadowJson,
    sha256ShadowJson
} from './validation-core'
export type { RuntimeViewport } from './types'

/** Validates the complete envelope, exact step order, references and embedded content hashes. */
export const validateMmoommShadowPlan = (input: unknown): MmoommShadowPlan => {
    assertSafeShadowJson(input)
    const plan = record(input, '$')
    if (
        Object.keys(plan).some(
            (key) => !['schemaVersion', 'product', 'productVersion', 'platformCompatibility', 'sourceBundle', 'steps'].includes(key)
        )
    ) {
        fail('$', 'unknown envelope fields are not accepted by the shadow adapter')
    }
    literal(plan.schemaVersion, 1, '$.schemaVersion')
    literal(plan.product, 'universo-mmoomm', '$.product')
    const productVersion = text(plan.productVersion, '$.productVersion', { pattern: /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/ })
    assertCompatibility(plan.platformCompatibility)
    const compatibility = plan.platformCompatibility as PlatformCompatibility
    const sourceInventory = assertSourceBundle(plan.sourceBundle, productVersion, compatibility)
    const steps = array(plan.steps, '$.steps')
    const expectedStepTypes = MMOOMM_SHADOW_PLAN_STEP_TYPES
    if (steps.length !== expectedStepTypes.length) fail('$.steps', `expected exactly ${expectedStepTypes.length} ordered steps`)
    const seen = new Set<string>()
    const normalizedSteps: MmoommShadowPlanStep[] = []
    steps.forEach((entry, index) => {
        const path = `$.steps[${index}]`
        const step = record(entry, path)
        if (Object.keys(step).some((key) => !['id', 'type', 'dependsOn', 'params'].includes(key)))
            fail(path, 'unknown step fields are not accepted')
        const expectedType = expectedStepTypes[index]
        const id = text(step.id, `${path}.id`)
        if (id !== expectedType) fail(`${path}.id`, 'step id must equal its canonical type')
        literal(step.type, expectedType, `${path}.type`)
        if (step.dependsOn !== undefined) {
            const dependencies = array(step.dependsOn, `${path}.dependsOn`).map((dependency, dependencyIndex) => {
                const id = text(dependency, `${path}.dependsOn[${dependencyIndex}]`)
                if (!seen.has(id)) {
                    fail(`${path}.dependsOn[${dependencyIndex}]`, 'dependencies must reference an earlier step')
                }
                return id
            })
            unique(dependencies, `${path}.dependsOn`)
        }
        seen.add(id)
        const normalized = {
            id,
            type: expectedType as MmoommShadowStepType,
            ...(step.dependsOn !== undefined ? { dependsOn: step.dependsOn as string[] } : {}),
            params: record(step.params, `${path}.params`)
        }
        validateStepParams(normalized, path, sourceInventory)
        normalizedSteps.push(normalized)
    })
    const normalizedPlan: MmoommShadowPlan = {
        schemaVersion: 1,
        product: 'universo-mmoomm',
        productVersion,
        platformCompatibility: compatibility,
        sourceBundle: plan.sourceBundle as Record<string, unknown>,
        steps: normalizedSteps
    }
    assertPlanReferences(normalizedPlan)
    return normalizedPlan
}

/** Parses and validates the exact bounded bytes that downstream evidence hashes. */
export const parseMmoommShadowPlanBytes = (bytes: Uint8Array, sourcePath: string): MmoommShadowPlan => {
    if (bytes.byteLength > SHADOW_PLAN_LIMITS.maxBytes) {
        throw new ShadowPlanValidationError(sourcePath, 'plan exceeds the 32 MiB local limit')
    }
    let parsed: unknown
    try {
        parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
    } catch (error) {
        throw new ShadowPlanValidationError(
            sourcePath,
            `plan is not valid UTF-8 JSON: ${error instanceof Error ? error.message : String(error)}`
        )
    }
    return validateMmoommShadowPlan(parsed)
}

export type MmoommShadowPlanArtifact = Readonly<{
    bytes: Uint8Array
    plan: MmoommShadowPlan
}>

/** Reads a bounded regular plan file once and returns its bytes with their validated representation. */
export const readMmoommShadowPlanArtifact = async (planPath: string): Promise<MmoommShadowPlanArtifact> => {
    const stats = await fs.stat(planPath)
    if (!stats.isFile()) throw new ShadowPlanValidationError(planPath, 'plan path must identify a regular file')
    if (stats.size > SHADOW_PLAN_LIMITS.maxBytes) throw new ShadowPlanValidationError(planPath, 'plan exceeds the 32 MiB local limit')
    const bytes = await fs.readFile(planPath)
    const plan = parseMmoommShadowPlanBytes(bytes, planPath)
    return { bytes, plan }
}

/** Reads a bounded regular plan file and returns only its validated normalized representation. */
export const readMmoommShadowPlan = async (planPath: string): Promise<MmoommShadowPlan> => {
    return (await readMmoommShadowPlanArtifact(planPath)).plan
}
