import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Page } from '@playwright/test'
import type { ApiContext } from '../mmoomm-app-export/shared'
import * as domainAuthoring from './domain-authoring'
import { executeStep } from './run-shadow-plan'
import { MmoommShadowStepContext } from './step-context'
import { createValidShadowPlanFixture } from './test-fixtures'

const { createDomainObjectsMock, seedDomainRowsMock } = vi.hoisted(() => ({
    createDomainObjectsMock: vi.fn(),
    seedDomainRowsMock: vi.fn()
}))

vi.mock('./domain-authoring', () => ({
    createDomainObjectsThroughBrowser: createDomainObjectsMock,
    seedDomainRowsThroughApi: seedDomainRowsMock
}))

describe('MMOOMM shadow domain step execution', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('dispatches createDomainObjects through the browser authoring helper', async () => {
        const plan = createValidShadowPlanFixture()
        const step = plan.steps.find((candidate) => candidate.type === 'createDomainObjects')!
        const page = {} as Page
        const api = {} as ApiContext
        const context = new MmoommShadowStepContext(plan, 'run-domain-objects', 'a'.repeat(64))
        context.setMetahubId('metahub-id')
        const options = { page, api, plan } as Parameters<typeof executeStep>[0]

        await executeStep(options, context, step)

        expect(domainAuthoring.createDomainObjectsThroughBrowser).toHaveBeenCalledWith(page, api, 'metahub-id', step.params.objects)
    })

    it('dispatches seedDomainRows through the API authoring helper', async () => {
        const plan = createValidShadowPlanFixture()
        const step = plan.steps.find((candidate) => candidate.type === 'seedDomainRows')!
        const page = {} as Page
        const api = {} as ApiContext
        const context = new MmoommShadowStepContext(plan, 'run-domain-rows', 'b'.repeat(64))
        context.setMetahubId('metahub-id')
        const options = { page, api, plan } as Parameters<typeof executeStep>[0]

        await executeStep(options, context, step)

        expect(domainAuthoring.seedDomainRowsThroughApi).toHaveBeenCalledWith(api, 'metahub-id', step.params.rows)
    })
})
