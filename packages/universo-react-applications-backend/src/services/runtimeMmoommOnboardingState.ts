import { isUuidV7 } from '@universo-react/utils'
import { z } from 'zod'

import type { MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'

export const MAX_MMOOMM_ONBOARDING_PROFILE_JSON_BYTES = 256 * 1_024
export const MAX_MMOOMM_ONBOARDING_STEPS = 64

export const mmoommOnboardingCodeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u)

const receiptSchema = z
    .object({
        operationId: z.string().uuid().refine(isUuidV7),
        requestFingerprint: z.string().min(1).max(2_048),
        revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
    })
    .strict()

export const mmoommOnboardingStateSchema = z
    .object({
        ownerUserId: z.string().uuid(),
        revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        selection: z
            .object({
                avatarCode: mmoommOnboardingCodeSchema.nullable(),
                shipModelCode: mmoommOnboardingCodeSchema.nullable(),
                worldCode: mmoommOnboardingCodeSchema.nullable()
            })
            .strict(),
        training: z
            .object({
                status: z.enum(['not_started', 'in_progress', 'skipped', 'completed']),
                currentStepId: mmoommOnboardingCodeSchema.nullable(),
                completedStepIds: z.array(mmoommOnboardingCodeSchema).max(MAX_MMOOMM_ONBOARDING_STEPS)
            })
            .strict(),
        settingsConfigured: z.boolean(),
        settings: z
            .object({
                locale: z.enum(['en', 'ru']),
                theme: z.enum(['system', 'light', 'dark']),
                cameraSensitivity: z.number().int().min(25).max(200)
            })
            .strict(),
        operations: z.array(receiptSchema).max(256)
    })
    .strict()
    .superRefine((state, context) => {
        if (new Set(state.training.completedStepIds).size !== state.training.completedStepIds.length) {
            context.addIssue({ code: 'custom', path: ['training', 'completedStepIds'], message: 'Completed steps must be unique.' })
        }
        if (new Set(state.operations.map(({ operationId }) => operationId)).size !== state.operations.length) {
            context.addIssue({ code: 'custom', path: ['operations'], message: 'Operation IDs must be unique.' })
        }
        let previousRevision = 0
        for (const operation of state.operations) {
            if (operation.revision <= previousRevision || operation.revision > state.revision) {
                context.addIssue({ code: 'custom', path: ['operations'], message: 'Operation revisions must be ordered.' })
            }
            previousRevision = operation.revision
        }
    })

export type MmoommOnboardingState = z.infer<typeof mmoommOnboardingStateSchema>

export const hasCompletedMmoommStartSelection = (row: MmoommDomainRow | null, actorId: string): boolean => {
    const ownerUserId = row?.fields.OwnerUserId
    if (!row || typeof ownerUserId !== 'string' || ownerUserId.toLowerCase() !== actorId.toLowerCase()) return false

    const serialized = row.fields.StateJson
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_MMOOMM_ONBOARDING_PROFILE_JSON_BYTES) return false

    let value: unknown
    try {
        value = JSON.parse(serialized) as unknown
    } catch {
        return false
    }

    const parsed = mmoommOnboardingStateSchema.safeParse(value)
    const rowRevision = row.fields.Revision
    const normalizedRevision = typeof rowRevision === 'number' ? rowRevision : Number(rowRevision)
    if (
        !parsed.success ||
        parsed.data.ownerUserId.toLowerCase() !== actorId.toLowerCase() ||
        !Number.isSafeInteger(normalizedRevision) ||
        normalizedRevision !== parsed.data.revision
    ) {
        return false
    }

    const selection = parsed.data.selection
    return [selection.avatarCode, selection.shipModelCode, selection.worldCode].every(
        (choice) => typeof choice === 'string' && choice.trim().length > 0
    )
}
