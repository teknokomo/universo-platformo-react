import { onboardingPayloadSchemas, parseMmoommOnboardingPayload } from '../../services/runtimeMmoommOnboardingContract'

describe('MMOOMM onboarding host contract', () => {
    it('accepts an empty server-resolved snapshot request', () => {
        expect(parseMmoommOnboardingPayload('mmoomm.onboarding.snapshot', {})).toEqual({})
        expect(onboardingPayloadSchemas['mmoomm.onboarding.snapshot'].safeParse({ actorId: 'forged' }).success).toBe(false)
    })

    it('accepts bounded start, training, and settings mutations', () => {
        expect(
            onboardingPayloadSchemas['mmoomm.onboarding.update'].safeParse({
                expectedRevision: 4,
                change: { type: 'select-start', avatarCode: 'ROBOT_PILOT', shipModelCode: 'STARTER_SCOUT', worldCode: 'SOL' }
            }).success
        ).toBe(true)
        expect(
            onboardingPayloadSchemas['mmoomm.onboarding.update'].safeParse({
                expectedRevision: 4,
                change: { type: 'training-complete-step', stepId: 'move' }
            }).success
        ).toBe(true)
        expect(
            onboardingPayloadSchemas['mmoomm.onboarding.update'].safeParse({
                expectedRevision: 4,
                change: { type: 'settings-update', settings: { locale: 'ru', theme: 'dark', cameraSensitivity: 150 } }
            }).success
        ).toBe(true)
    })

    it('rejects extra identity fields, unsupported choices, and invalid setting bounds', () => {
        expect(
            onboardingPayloadSchemas['mmoomm.onboarding.update'].safeParse({
                expectedRevision: 1,
                actorId: '019b0000-0000-7000-8000-000000000001',
                change: { type: 'training-resume' }
            }).success
        ).toBe(false)
        expect(
            onboardingPayloadSchemas['mmoomm.onboarding.update'].safeParse({
                expectedRevision: 1,
                change: { type: 'training-complete-step', stepId: 'x'.repeat(65) }
            }).success
        ).toBe(false)
        expect(
            onboardingPayloadSchemas['mmoomm.onboarding.update'].safeParse({
                expectedRevision: 1,
                change: { type: 'settings-update', settings: { locale: 'ru', theme: 'dark', cameraSensitivity: 201 } }
            }).success
        ).toBe(false)
    })
})
