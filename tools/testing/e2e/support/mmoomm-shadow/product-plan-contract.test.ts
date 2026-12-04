import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateMmoommShadowPlan } from './plan-validation'
import { readShadowPrimitiveContract } from './primitive-contract'

const productRoot = process.env.MMOOMM_PRODUCT_REPO_PATH?.trim()
const planPath = process.env.MMOOMM_SHADOW_PLAN_PATH?.trim()

describe.runIf(Boolean(productRoot && planPath))('product CLI plan contract', () => {
    it('passes Platformo validation and primitive compatibility before E2E side effects', () => {
        expect(productRoot).toBeTruthy()
        expect(planPath).toBeTruthy()
        const plan = validateMmoommShadowPlan(JSON.parse(fs.readFileSync(planPath!, 'utf8')) as unknown)
        const contract = readShadowPrimitiveContract()
        expect(plan.product).toBe(contract.product)
        expect(plan.productVersion).toBe(contract.productVersion)
        expect(plan.platformCompatibility).toEqual(contract.platformCompatibility)
    })
})
