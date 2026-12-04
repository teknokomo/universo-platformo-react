import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateMmoommShadowPlan } from './plan-validation'
import {
    EDITOR_BUILD_LOCK_FILES,
    assertShadowPrimitiveCompatibility,
    computeEditorBuildLockHash,
    readShadowPrimitiveContract,
    type ShadowPrimitiveContract
} from './primitive-contract'
import { createValidShadowPlanFixture } from './test-fixtures'

const contract: ShadowPrimitiveContract = {
    product: 'universo-mmoomm',
    productVersion: '0.1.0',
    platformCompatibility: {
        platformRevision: 'a'.repeat(40),
        editor: 'v2.30.4',
        editorBuildLockHash: `sha256:${'b'.repeat(64)}`,
        runtimeEngine: '2.21.4',
        colyseusProtocol: 1
    }
}

const step = (
    plan: ReturnType<typeof createValidShadowPlanFixture>,
    type: ReturnType<typeof createValidShadowPlanFixture>['steps'][number]['type']
) => plan.steps.find((entry) => entry.type === type)!

describe('MMOOMM shadow primitive compatibility', () => {
    it('matches the current three-file Editor build lock hash contract', () => {
        expect(readShadowPrimitiveContract().platformCompatibility.editorBuildLockHash).toBe(
            'sha256:74f54e297a9136ffa60f96e8c40f6f28954cb9f7e64400213d0bf887335d7173'
        )
        const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-shadow-lock-'))
        try {
            for (const relativePath of EDITOR_BUILD_LOCK_FILES) {
                const filePath = path.join(temporaryRoot, relativePath)
                fs.mkdirSync(path.dirname(filePath), { recursive: true })
                fs.writeFileSync(filePath, relativePath)
            }
            const before = computeEditorBuildLockHash(temporaryRoot)
            fs.appendFileSync(path.join(temporaryRoot, EDITOR_BUILD_LOCK_FILES[2]), '\nchanged')
            expect(computeEditorBuildLockHash(temporaryRoot)).not.toBe(before)
        } finally {
            fs.rmSync(temporaryRoot, { recursive: true, force: true })
        }
    })

    it('accepts only the exact product version and platform compatibility lock', () => {
        const plan = createValidShadowPlanFixture()
        plan.platformCompatibility = { ...contract.platformCompatibility }
        expect(() => assertShadowPrimitiveCompatibility(plan, contract)).not.toThrow()
        plan.productVersion = '0.2.0'
        expect(() => assertShadowPrimitiveCompatibility(plan, contract)).toThrow(/supports universo-mmoomm@0.1.0/)
        plan.productVersion = '0.1.0'
        plan.platformCompatibility.colyseusProtocol = 2
        expect(() => assertShadowPrimitiveCompatibility(plan, contract)).toThrow(/compatibility mismatch for colyseusProtocol/)
    })

    it('treats the validated product plan as authoritative instead of legacy hardcoded definitions', () => {
        const plan = createValidShadowPlanFixture()
        const create = step(plan, 'createMetahub')
        create.params.codename = 'PlannedMmoomm'
        create.params.name = { en: 'Planned MMOOMM', ru: 'Планируемый MMOOMM' }
        const deletion = step(plan, 'deleteCanonicalMmoommMetahubs')
        deletion.params.codenames = ['PlannedMmoomm']
        deletion.params.names = [create.params.name]
        const publication = step(plan, 'publishAndCreateApplication')
        publication.params.publication = {
            key: 'planned-runtime',
            name: { en: 'Planned Runtime', ru: 'Планируемый runtime' }
        }
        publication.params.application = {
            key: 'planned-app',
            name: { en: 'Planned App', ru: 'Планируемое приложение' }
        }
        const posting = step(plan, 'createEconomyPostingModule')
        posting.params.codename = 'planned-posting-module'
        posting.params.name = { en: 'Planned Posting', ru: 'Планируемое проведение' }
        step(plan, 'configureOperationPosting').params.behavior = {
            ...(step(plan, 'configureOperationPosting').params.behavior as Record<string, unknown>),
            moduleCodename: 'planned-posting-module'
        }
        expect(() => validateMmoommShadowPlan(plan)).not.toThrow()
    })

    it('requires the posting module role to be carried explicitly by the product plan', () => {
        const plan = createValidShadowPlanFixture()
        delete step(plan, 'createEconomyPostingModule').params.role
        expect(() => validateMmoommShadowPlan(plan)).toThrow(/params\.role.*required field is missing/)
    })
})
