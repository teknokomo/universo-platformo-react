import { generateUuidV7, uuidV7Schema } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

type RuntimeCommandEnvelope = Readonly<{
    contractVersion: 1
    operationId: string
    scope: 'runtime'
    commandName: string
    payload: Record<string, unknown>
}>

type PilotSkillsCommandName =
    | 'mmoomm.pilot-skills.snapshot'
    | 'mmoomm.pilot-skills.training.start'
    | 'mmoomm.pilot-skills.training.complete'
    | 'mmoomm.pilot-skills.training.cancel'

export type MmoommBrowserPilotSkillsCommand = RuntimeCommandEnvelope & Readonly<{ commandName: PilotSkillsCommandName }>

export interface MmoommBrowserPilotSkillsClient {
    execute(command: MmoommBrowserPilotSkillsCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

type StructurePlacementCommandName = 'mmoomm.structure-placement.snapshot' | 'mmoomm.structure-placement.place'

export type MmoommBrowserStructurePlacementCommand = RuntimeCommandEnvelope &
    Readonly<{
        commandName: StructurePlacementCommandName
    }>

export interface MmoommBrowserStructurePlacementClient {
    execute(command: MmoommBrowserStructurePlacementCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

type ShipIntegrityCommandName = 'mmoomm.ship-integrity.snapshot' | 'mmoomm.ship-integrity.trigger-hazard' | 'mmoomm.ship-integrity.repair'

export type MmoommBrowserShipIntegrityCommand = RuntimeCommandEnvelope & Readonly<{ commandName: ShipIntegrityCommandName }>

export interface MmoommBrowserShipIntegrityClient {
    execute(command: MmoommBrowserShipIntegrityCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

const localizedTextSchema = z.object({ en: z.string().trim().min(1).max(120), ru: z.string().trim().min(1).max(120) }).strict()
const skillCodeSchema = z
    .string()
    .min(1)
    .max(48)
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u)
const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const levelSchema = z.number().int().min(0).max(5)
const positiveLevelSchema = z.number().int().min(1).max(5)
const boundedBonusSchema = z.number().int().min(0).max(2_000)

const pilotSkillsCommandSchema = z.discriminatedUnion('commandName', [
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.pilot-skills.snapshot'),
            payload: z.object({}).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.pilot-skills.training.start'),
            payload: z.object({ skillCode: skillCodeSchema }).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.pilot-skills.training.complete'),
            payload: z.object({}).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.pilot-skills.training.cancel'),
            payload: z.object({}).strict()
        })
        .strict()
])

const pilotSkillsSnapshotSchema = z
    .object({
        catalogVersion: z.number().int().min(1).max(2_147_483_647),
        revision: revisionSchema,
        serverNowMs: revisionSchema,
        skills: z
            .array(
                z
                    .object({
                        skillCode: skillCodeSchema,
                        name: localizedTextSchema,
                        description: localizedTextSchema,
                        level: levelSchema,
                        maxLevel: z.literal(5),
                        prerequisites: z
                            .array(
                                z
                                    .object({
                                        skillCode: skillCodeSchema,
                                        name: localizedTextSchema,
                                        requiredLevel: positiveLevelSchema,
                                        currentLevel: levelSchema,
                                        met: z.boolean()
                                    })
                                    .strict()
                            )
                            .max(16),
                        miningYieldBonusBpsPerLevel: boundedBonusSchema,
                        productionSpeedBonusBpsPerLevel: boundedBonusSchema
                    })
                    .strict()
            )
            .min(1)
            .max(64),
        training: z
            .object({
                skillCode: skillCodeSchema,
                skillName: localizedTextSchema,
                targetLevel: positiveLevelSchema,
                startedAtMs: revisionSchema,
                completesAtMs: revisionSchema
            })
            .strict()
            .nullable(),
        effects: z
            .object({
                miningYieldBonusBps: z.number().int().min(0).max(10_000),
                productionSpeedBonusBps: z.number().int().min(0).max(10_000)
            })
            .strict()
    })
    .strict()

const pilotMutationResultSchema = z
    .object({
        kind: z.enum(['training-started', 'training-completed', 'training-cancelled']),
        revision: revisionSchema.min(1),
        replayed: z.boolean()
    })
    .strict()

const structurePlacementCommandSchema = z.discriminatedUnion('commandName', [
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.structure-placement.snapshot'),
            payload: z.object({}).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.structure-placement.place'),
            payload: z
                .object({
                    blueprintCode: z
                        .string()
                        .min(1)
                        .max(64)
                        .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u)
                })
                .strict()
        })
        .strict()
])

const structurePlacementSnapshotSchema = z
    .object({
        revision: revisionSchema,
        serverNowMs: revisionSchema,
        worldName: localizedTextSchema,
        blueprints: z
            .array(
                z
                    .object({
                        blueprintCode: z
                            .string()
                            .min(1)
                            .max(64)
                            .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
                        name: localizedTextSchema,
                        description: localizedTextSchema,
                        availableAtCurrentPosition: z.boolean(),
                        costs: z
                            .array(
                                z
                                    .object({
                                        itemName: localizedTextSchema,
                                        requiredQuantity: z.number().int().min(1).max(1_000_000_000),
                                        availableQuantity: z.number().int().min(0).max(1_000_000_000)
                                    })
                                    .strict()
                            )
                            .min(1)
                            .max(32)
                    })
                    .strict()
            )
            .max(64),
        placements: z
            .array(
                z
                    .object({
                        placementId: uuidV7Schema,
                        blueprintCode: z
                            .string()
                            .min(1)
                            .max(64)
                            .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
                        zoneCode: z
                            .string()
                            .min(1)
                            .max(64)
                            .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
                        position: z
                            .object({
                                x: z.number().int().min(-1_000_000_000).max(1_000_000_000),
                                y: z.number().int().min(-1_000_000_000).max(1_000_000_000),
                                z: z.number().int().min(-1_000_000_000).max(1_000_000_000)
                            })
                            .strict(),
                        collisionRadiusMm: z.number().int().min(1).max(1_000_000),
                        name: localizedTextSchema,
                        placedAtMs: revisionSchema
                    })
                    .strict()
            )
            .max(500)
    })
    .strict()

const structurePlacementMutationResultSchema = z
    .object({ kind: z.literal('placed'), revision: revisionSchema.min(1), replayed: z.boolean() })
    .strict()

const shipIntegritySnapshotSchema = z
    .object({
        shipName: z.string().trim().min(1).max(120),
        systemName: localizedTextSchema,
        revision: revisionSchema,
        serverNowMs: revisionSchema,
        integrity: z.number().int().min(0).max(100_000),
        maxIntegrity: z.number().int().min(1).max(100_000),
        defenseRating: z.number().int().min(0).max(10_000),
        disabled: z.boolean(),
        assetRetained: z.literal(true),
        hazard: z
            .object({
                name: localizedTextSchema,
                description: localizedTextSchema,
                damagePerActivation: z.number().int().min(1).max(10_000),
                cooldownMs: z
                    .number()
                    .int()
                    .min(1)
                    .max(24 * 60 * 60 * 1_000),
                lastActivatedAtMs: revisionSchema.nullable()
            })
            .strict(),
        repair: z
            .object({
                available: z.boolean(),
                name: localizedTextSchema,
                description: localizedTextSchema,
                stationName: localizedTextSchema.nullable(),
                maximumRestorableIntegrity: z.number().int().min(0).max(100_000),
                materials: z
                    .array(
                        z
                            .object({
                                name: localizedTextSchema,
                                costPerIntegrity: z.number().int().min(1).max(1_000_000_000),
                                availableQuantity: z.number().int().min(0).max(1_000_000_000)
                            })
                            .strict()
                    )
                    .min(1)
                    .max(32)
            })
            .strict(),
        history: z
            .array(
                z.discriminatedUnion('kind', [
                    z
                        .object({
                            kind: z.literal('damage'),
                            occurredAtMs: revisionSchema,
                            integrityBefore: z.number().int().min(0).max(100_000),
                            integrityAfter: z.number().int().min(0).max(100_000),
                            damageApplied: z.number().int().min(1).max(100_000)
                        })
                        .strict(),
                    z
                        .object({
                            kind: z.literal('repair'),
                            occurredAtMs: revisionSchema,
                            integrityBefore: z.number().int().min(0).max(100_000),
                            integrityAfter: z.number().int().min(0).max(100_000),
                            materials: z
                                .array(
                                    z
                                        .object({
                                            name: localizedTextSchema,
                                            quantity: z.number().int().min(1).max(1_000_000_000)
                                        })
                                        .strict()
                                )
                                .max(32)
                        })
                        .strict()
                ])
            )
            .max(128)
    })
    .strict()
    .refine((snapshot) => snapshot.integrity <= snapshot.maxIntegrity && snapshot.disabled === (snapshot.integrity === 0))

const shipIntegrityCommandSchema = z.discriminatedUnion('commandName', [
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.ship-integrity.snapshot'),
            payload: z.object({}).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.ship-integrity.trigger-hazard'),
            payload: z.object({ expectedRevision: revisionSchema }).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.ship-integrity.repair'),
            payload: z.object({ expectedRevision: revisionSchema, integrityPoints: z.number().int().min(1).max(100_000) }).strict()
        })
        .strict()
])

const shipIntegrityResultSchemas: Record<ShipIntegrityCommandName, z.ZodTypeAny> = {
    'mmoomm.ship-integrity.snapshot': z.object({ kind: z.literal('snapshot'), snapshot: shipIntegritySnapshotSchema }).strict(),
    'mmoomm.ship-integrity.trigger-hazard': z
        .object({ kind: z.literal('hazard-triggered'), snapshot: shipIntegritySnapshotSchema })
        .strict(),
    'mmoomm.ship-integrity.repair': z.object({ kind: z.literal('repaired'), snapshot: shipIntegritySnapshotSchema }).strict()
}

const runtimeCommandResponseSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        status: z.literal('completed'),
        result: z.unknown()
    })
    .strict()

const createAuthenticatedCommandTransport = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
    errorPrefix: 'PILOT_SKILLS' | 'STRUCTURE_PLACEMENT' | 'SHIP_INTEGRITY'
}) => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)
    const controllers = new Set<AbortController>()
    let disposed = false

    return {
        async execute(input: unknown, commandSchema: z.ZodTypeAny, resultSchemaFor: (commandName: string) => z.ZodTypeAny) {
            if (disposed) throw new Error(`${options.errorPrefix}_CLIENT_DISPOSED`)
            const parsedCommand = commandSchema.safeParse(input)
            if (!parsedCommand.success) throw new Error(`${options.errorPrefix}_COMMAND_INVALID`)
            const command = parsedCommand.data as RuntimeCommandEnvelope
            const controller = new AbortController()
            controllers.add(controller)
            try {
                const response = await requestPlayCanvasWidgetApi(
                    '/api/v1',
                    applicationId,
                    {
                        method: 'POST',
                        path: '/mmoomm/commands',
                        query: { widgetId, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}) },
                        idempotencyKey: command.operationId,
                        body: command
                    },
                    controller.signal
                )
                if (disposed) throw new Error(`${options.errorPrefix}_CLIENT_DISPOSED`)
                const parsedResponse = runtimeCommandResponseSchema.safeParse(response)
                if (!parsedResponse.success || parsedResponse.data.operationId !== command.operationId) {
                    throw new Error(`${options.errorPrefix}_RESPONSE_INVALID`)
                }
                if (!resultSchemaFor(command.commandName).safeParse(parsedResponse.data.result).success) {
                    throw new Error(`${options.errorPrefix}_RESPONSE_INVALID`)
                }
                return parsedResponse.data
            } finally {
                controllers.delete(controller)
            }
        },
        createOperationId: () => generateUuidV7(),
        dispose: () => {
            if (disposed) return
            disposed = true
            for (const controller of controllers) controller.abort()
            controllers.clear()
        }
    }
}

export const createMmoommBrowserPilotSkillsClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserPilotSkillsClient => {
    const transport = createAuthenticatedCommandTransport({ ...options, errorPrefix: 'PILOT_SKILLS' })
    return {
        execute: (command) =>
            transport.execute(command, pilotSkillsCommandSchema, (commandName) =>
                commandName === 'mmoomm.pilot-skills.snapshot' ? pilotSkillsSnapshotSchema : pilotMutationResultSchema
            ),
        createOperationId: transport.createOperationId,
        dispose: transport.dispose
    }
}

export const createMmoommBrowserStructurePlacementClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserStructurePlacementClient => {
    const transport = createAuthenticatedCommandTransport({ ...options, errorPrefix: 'STRUCTURE_PLACEMENT' })
    return {
        execute: (command) =>
            transport.execute(command, structurePlacementCommandSchema, (commandName) =>
                commandName === 'mmoomm.structure-placement.snapshot'
                    ? structurePlacementSnapshotSchema
                    : structurePlacementMutationResultSchema
            ),
        createOperationId: transport.createOperationId,
        dispose: transport.dispose
    }
}

export const createMmoommBrowserShipIntegrityClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserShipIntegrityClient => {
    const transport = createAuthenticatedCommandTransport({ ...options, errorPrefix: 'SHIP_INTEGRITY' })
    return {
        execute: (command) =>
            transport.execute(
                command,
                shipIntegrityCommandSchema,
                (commandName) => shipIntegrityResultSchemas[commandName as ShipIntegrityCommandName]
            ),
        createOperationId: transport.createOperationId,
        dispose: transport.dispose
    }
}
