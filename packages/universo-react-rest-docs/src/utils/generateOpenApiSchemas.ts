/**
 * OpenAPI Schema Generator
 *
 * Converts Zod definitions from @universo-react/types to OpenAPI 3.0 JSON Schema.
 * Uses Zod 4's native JSON Schema converter.
 *
 * TODO: Add schemas when implemented in @universo-react/types:
 * - WorkspaceSchema (Unik entity)
 * - SpaceSchema
 * - CanvasSchema
 * - PublicationSchema
 */

import { z } from 'zod'

// Import existing schemas from @universo-react/types
import {
    // Common schemas
    PaginationMetaSchema,
    PaginationQuerySchema,
    ApiErrorSchema
} from '@universo-react/types'

/**
 * Register OpenAPI metadata for schemas
 *
 * TODO: The following schemas are not yet implemented in @universo-react/types:
 * - Metaverse schemas (will be added when metaverses-backend defines Zod schemas)
 * - Unik schemas
 * - Space schemas
 * - Canvas schemas
 * - Publication schemas
 *
 * These will be added as part of future validation infrastructure work.
 */

// Common schemas
const toOpenApiSchema = <Schema extends z.ZodType>(schema: Schema, title: string, description: string) =>
    z.toJSONSchema(schema.meta({ title, description }), { target: 'openapi-3.0' })

const PaginationMetaSchemaWithMeta = toOpenApiSchema(PaginationMetaSchema, 'PaginationMeta', 'Pagination metadata for list responses')

const PaginationQuerySchemaWithMeta = toOpenApiSchema(PaginationQuerySchema, 'PaginationQuery', 'Pagination query parameters')

const ApiErrorSchemaWithMeta = toOpenApiSchema(ApiErrorSchema, 'ApiError', 'Standard API error response format')

/**
 * Export all registered schemas for use in OpenAPI spec generation
 */
export const openApiSchemas = {
    // Common
    PaginationMeta: PaginationMetaSchemaWithMeta,
    ApiError: ApiErrorSchemaWithMeta
}

/**
 * Export query parameter schemas separately
 */
export const querySchemas = {
    PaginationQuery: PaginationQuerySchemaWithMeta
}
