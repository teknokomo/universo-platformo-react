import { z } from 'zod'
import { SUPPORTED_MODULE_SDK_API_VERSIONS } from './modules'
import { CURRENT_METAHUB_SNAPSHOT_FORMAT_VERSION, CURRENT_METAHUB_STRUCTURE_VERSION_SEMVER } from './metahubs'

const moduleSdkApiVersionSchema = z.enum(SUPPORTED_MODULE_SDK_API_VERSIONS)

const snapshotModuleSchema = z
    .object({
        sdkApiVersion: moduleSdkApiVersionSchema,
        manifest: z
            .object({
                sdkApiVersion: moduleSdkApiVersionSchema
            })
            .passthrough()
    })
    .passthrough()
    .superRefine((module, context) => {
        if (module.sdkApiVersion !== module.manifest.sdkApiVersion) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['manifest', 'sdkApiVersion'],
                message: 'Module SDK API version must match its manifest'
            })
        }
    })

const metahubSnapshotVersionEnvelopeSchema = z
    .object({
        structureVersion: z.literal(CURRENT_METAHUB_STRUCTURE_VERSION_SEMVER),
        templateVersion: z.string().nullable(),
        snapshotFormatVersion: z.literal(CURRENT_METAHUB_SNAPSHOT_FORMAT_VERSION)
    })
    .strict()

/** Zod schema for snapshot transport envelope — used by both backend and frontend */
export const MetahubSnapshotTransportEnvelopeSchema = z.object({
    kind: z.literal('metahub_snapshot_bundle'),
    bundleVersion: z.literal(1),
    exportedAt: z.string().datetime(),
    sourceInstance: z.string().optional(),
    metahub: z.object({
        id: z.string().uuid(),
        name: z.record(z.string(), z.unknown()),
        description: z.record(z.string(), z.unknown()).optional(),
        codename: z.record(z.string(), z.unknown()),
        slug: z.string().optional()
    }),
    publication: z
        .object({
            id: z.string().uuid(),
            name: z.record(z.string(), z.unknown()),
            versionId: z.string().uuid(),
            versionNumber: z.number().int().positive()
        })
        .optional(),
    /** Structural snapshot validation — requires version, metahubId, entities at minimum.
     *  passthrough() preserves all fields for round-trip fidelity; hash integrity guards against injection. */
    snapshot: z
        .object({
            version: z.literal(1),
            metahubId: z.string().uuid(),
            versionEnvelope: metahubSnapshotVersionEnvelopeSchema,
            entities: z.record(z.string(), z.unknown()),
            entityTypeDefinitions: z.record(z.string(), z.unknown()).optional(),
            fixedValues: z.record(z.string(), z.unknown()).optional(),
            optionValues: z.record(z.string(), z.unknown()).optional(),
            elements: z.record(z.string(), z.unknown()).optional(),
            systemFields: z.record(z.string(), z.unknown()).optional(),
            modules: z.array(snapshotModuleSchema).optional(),
            layouts: z.array(z.unknown()).optional(),
            scopedLayouts: z.array(z.unknown()).optional(),
            layoutZoneWidgets: z.array(z.unknown()).optional(),
            layoutWidgetOverrides: z.array(z.unknown()).optional(),
            defaultLayoutId: z.string().uuid().nullable().optional(),
            settings: z.array(z.unknown()).optional()
        })
        .passthrough()
        .superRefine((snapshot, context) => {
            if (Object.prototype.hasOwnProperty.call(snapshot, 'layoutConfig')) {
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['layoutConfig'],
                    message: 'Snapshot layoutConfig is retired; use the selected layout config'
                })
            }
        }),
    snapshotHash: z.string().min(64).max(64)
})

export type MetahubSnapshotTransportEnvelope = z.infer<typeof MetahubSnapshotTransportEnvelopeSchema>

/** Constraints for import validation */
export const SNAPSHOT_BUNDLE_CONSTRAINTS = {
    MAX_FILE_SIZE_BYTES: 50 * 1024 * 1024, // 50 MB
    MAX_ENTITIES: 500,
    MAX_FIELDS_PER_ENTITY: 200,
    MAX_ELEMENTS_PER_ENTITY: 10_000,
    MAX_JSON_NESTING_DEPTH: 50
} as const
