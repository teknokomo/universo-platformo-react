import { z } from 'zod'

export const MMOOMM_STRUCTURE_PLACEMENT_COMMAND_NAMES = ['mmoomm.structure-placement.snapshot', 'mmoomm.structure-placement.place'] as const

export type MmoommStructurePlacementCommandName = (typeof MMOOMM_STRUCTURE_PLACEMENT_COMMAND_NAMES)[number]

const uuidV7Schema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)
const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u)
const localizedTextSchema = z
    .object({
        en: z.string().trim().min(1).max(120),
        ru: z.string().trim().min(1).max(120)
    })
    .strict()
const coordinateSchema = z.number().int().min(-1_000_000_000).max(1_000_000_000)
const positionSchema = z.object({ x: coordinateSchema, y: coordinateSchema, z: coordinateSchema }).strict()

export const mmoommStructurePlacementPayloadSchemas = {
    'mmoomm.structure-placement.snapshot': z.object({}).strict(),
    'mmoomm.structure-placement.place': z.object({ blueprintCode: codeSchema }).strict()
} satisfies Record<MmoommStructurePlacementCommandName, z.ZodType<Record<string, unknown>>>

export const mmoommStructurePlacementRuntimeCommandSchema = z.discriminatedUnion('commandName', [
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.structure-placement.snapshot'),
            payload: mmoommStructurePlacementPayloadSchemas['mmoomm.structure-placement.snapshot']
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.structure-placement.place'),
            payload: mmoommStructurePlacementPayloadSchemas['mmoomm.structure-placement.place']
        })
        .strict()
])

export type MmoommStructurePlacementRuntimeCommand = z.infer<typeof mmoommStructurePlacementRuntimeCommandSchema>

const structureCostSnapshotSchema = z
    .object({
        itemName: localizedTextSchema,
        requiredQuantity: z.number().int().min(1).max(1_000_000_000),
        availableQuantity: z.number().int().min(0).max(1_000_000_000)
    })
    .strict()

const structureBlueprintSnapshotSchema = z
    .object({
        blueprintCode: codeSchema,
        name: localizedTextSchema,
        description: localizedTextSchema,
        availableAtCurrentPosition: z.boolean(),
        costs: z.array(structureCostSnapshotSchema).min(1).max(32)
    })
    .strict()

export const mmoommStructurePlacementSnapshotSchema = z
    .object({
        revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        serverNowMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        worldName: localizedTextSchema,
        blueprints: z.array(structureBlueprintSnapshotSchema).max(64),
        placements: z
            .array(
                z
                    .object({
                        placementId: uuidV7Schema,
                        blueprintCode: codeSchema,
                        zoneCode: codeSchema,
                        position: positionSchema,
                        collisionRadiusMm: z.number().int().min(1).max(1_000_000),
                        name: localizedTextSchema,
                        placedAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
                    })
                    .strict()
            )
            .max(500)
    })
    .strict()

export type MmoommStructurePlacementSnapshot = z.infer<typeof mmoommStructurePlacementSnapshotSchema>

export const mmoommStructurePlacementUpdatedProductPayloadSchema = z
    .object({
        revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        placement: z
            .object({
                placementId: uuidV7Schema,
                blueprintCode: codeSchema,
                zoneCode: codeSchema,
                position: positionSchema,
                collisionRadiusMm: z.number().int().min(1).max(1_000_000),
                placedAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
            })
            .strict()
    })
    .strict()

export type MmoommStructurePlacementUpdatedProductPayload = z.infer<typeof mmoommStructurePlacementUpdatedProductPayloadSchema>
