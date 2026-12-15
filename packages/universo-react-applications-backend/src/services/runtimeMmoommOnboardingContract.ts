import { z } from 'zod'
import type { PlainRecord } from './runtimeMmoommCommandSupport'

const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u)
const settingsSchema = z
    .object({
        locale: z.enum(['en', 'ru']),
        theme: z.enum(['system', 'light', 'dark']),
        cameraSensitivity: z.number().int().min(25).max(200)
    })
    .strict()

const changeSchema = z.discriminatedUnion('type', [
    z
        .object({
            type: z.literal('select-start'),
            avatarCode: codeSchema,
            shipModelCode: codeSchema,
            worldCode: codeSchema
        })
        .strict(),
    z.object({ type: z.literal('training-resume') }).strict(),
    z.object({ type: z.literal('training-skip') }).strict(),
    z.object({ type: z.literal('training-replay') }).strict(),
    z.object({ type: z.literal('training-complete-step'), stepId: codeSchema }).strict(),
    z.object({ type: z.literal('settings-update'), settings: settingsSchema }).strict()
])

export const onboardingPayloadSchemas = {
    'mmoomm.onboarding.snapshot': z.object({}).strict(),
    'mmoomm.onboarding.update': z
        .object({
            expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
            change: changeSchema
        })
        .strict()
} as const

export type MmoommOnboardingCommandName = keyof typeof onboardingPayloadSchemas

export const parseMmoommOnboardingPayload = (commandName: MmoommOnboardingCommandName, input: unknown): PlainRecord =>
    onboardingPayloadSchemas[commandName].parse(input) as PlainRecord
