import { z } from 'zod'

export const connectorSchemaOptionsSchema = z
    .object({
        workspaceModeRequested: z.enum(['enabled', 'not_requested']).nullable().optional(),
        acknowledgedIrreversibleWorkspaceEnablementAt: z.string().datetime().optional(),
        acknowledgeIrreversibleWorkspaceEnablement: z.boolean().optional()
    })
    .strict()

export type ConnectorSchemaOptions = z.infer<typeof connectorSchemaOptionsSchema>
