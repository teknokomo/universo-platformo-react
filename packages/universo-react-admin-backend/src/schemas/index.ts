import { z } from 'zod'
import { CodenameVLCSchema, LocalizedStringSchema, LocalizedStringOptionalSchema } from '@universo-react/types'
import { isValidCodenameForStyle } from '@universo-react/utils/validation/codename'

const LEGACY_ROLE_CODENAME_PATTERN = /^[a-z][a-z0-9_-]*$/

const SUPPORTED_ROLE_CODENAME_CONFIGS: Array<{
    style: 'pascal-case' | 'kebab-case'
    alphabet: 'en' | 'ru' | 'en-ru'
    allowMixed: boolean
}> = [
    { style: 'pascal-case', alphabet: 'en', allowMixed: false },
    { style: 'pascal-case', alphabet: 'ru', allowMixed: false },
    { style: 'pascal-case', alphabet: 'en-ru', allowMixed: false },
    { style: 'pascal-case', alphabet: 'en-ru', allowMixed: true },
    { style: 'kebab-case', alphabet: 'en', allowMixed: false },
    { style: 'kebab-case', alphabet: 'ru', allowMixed: false },
    { style: 'kebab-case', alphabet: 'en-ru', allowMixed: false },
    { style: 'kebab-case', alphabet: 'en-ru', allowMixed: true }
]

export const isLegacyRoleCodename = (value: string): boolean => LEGACY_ROLE_CODENAME_PATTERN.test(value)

export const isSupportedRoleCodenameForAnyConfig = (value: string): boolean => {
    if (isLegacyRoleCodename(value)) {
        return true
    }

    return SUPPORTED_ROLE_CODENAME_CONFIGS.some((config) =>
        isValidCodenameForStyle(value, config.style, config.alphabet, config.allowMixed)
    )
}

export const RoleCodenameSchema = CodenameVLCSchema.superRefine((value, ctx) => {
    const primaryContent = value.locales[value._primary]?.content?.trim() ?? ''

    if (primaryContent.length < 2) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['locales', value._primary, 'content'],
            message: 'Codename must be at least 2 characters'
        })
    }

    if (primaryContent.length > 50) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['locales', value._primary, 'content'],
            message: 'Codename must be at most 50 characters'
        })
    }

    if (primaryContent.length > 0 && !isSupportedRoleCodenameForAnyConfig(primaryContent)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['locales', value._primary, 'content'],
            message:
                'Codename must match a supported role codename format or the legacy lowercase slug format (letters, digits, underscores, dashes)'
        })
    }
})

// Re-export Localized Content schemas for use in routes
export { LocalizedStringSchema, LocalizedStringOptionalSchema }

/**
 * Schema for granting global role (by email, not UUID)
 * Role is validated dynamically against database roles in the service layer
 */
export const GrantRoleSchema = z.object({
    email: z.string().email('Invalid email format'),
    role: z.string().min(1, 'Role name is required'),
    comment: z.string().trim().max(500).optional().or(z.literal(''))
})

export type GrantRoleInput = z.infer<typeof GrantRoleSchema>

/**
 * Schema for updating global user (role and/or comment)
 * Role is validated dynamically against database roles
 */
export const UpdateGlobalUserSchema = z.object({
    role: z.string().min(1, 'Role name is required').optional(),
    comment: z.string().trim().max(500).optional().or(z.literal(''))
})

export type UpdateGlobalUserInput = z.infer<typeof UpdateGlobalUserSchema>

/**
 * Schema for list query parameters (users list with filters)
 */
export const ListQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
    sortBy: z.enum(['created', 'email', 'role']).default('created'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
    search: z.string().optional(),
    /** Filter by specific role ID (UUID) */
    roleId: z.string().uuid().optional(),
    /** Filter by global access status */
    hasGlobalAccess: z.enum(['true', 'false', 'all']).default('true')
})

export type ListQueryInput = z.infer<typeof ListQuerySchema>

/**
 * Format Zod error for API response
 */
export function formatZodError(error: z.ZodError): string {
    return error.issues[0]?.message ?? 'Validation error'
}

/**
 * Validate and parse list query parameters
 */
export function validateListQuery(query: unknown): ListQueryInput {
    return ListQuerySchema.parse(query)
}

// ═══════════════════════════════════════════════════════════════
// ROLE MANAGEMENT SCHEMAS
// ═══════════════════════════════════════════════════════════════

/**
 * Available permission subjects (CASL standard terminology)
 */
const PermissionSubjects = [
    'roles',
    'instances',
    'users',
    'settings',
    'admin',
    'metahubs',
    'applications',
    'applicationAliases',
    'profile',
    'onboarding',
    '*'
] as const

/**
 * Available permission actions
 */
const PermissionActions = ['create', 'read', 'update', 'delete', '*'] as const

/**
 * Upper bound for one role permission-set replacement. The platform has a
 * bounded subject/action matrix, so anything beyond this is a malformed or
 * abusive payload and must be rejected before transaction work begins.
 */
const MAX_ROLE_PERMISSIONS = 128

/**
 * Schema for a single permission rule
 */
const PermissionRuleSchema = z
    .object({
        subject: z.enum(PermissionSubjects),
        action: z.enum(PermissionActions),
        conditions: z.record(z.string(), z.unknown()).optional(),
        fields: z.array(z.string()).optional()
    })
    .superRefine((permission, ctx) => {
        if (permission.subject !== 'applicationAliases' && permission.subject !== '*') return

        if (permission.conditions && Object.keys(permission.conditions).length > 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['conditions'],
                message: 'Application alias permissions do not support conditions'
            })
        }

        if (permission.fields && permission.fields.length > 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['fields'],
                message: 'Application alias permissions do not support field restrictions'
            })
        }
    })

/**
 * Schema for creating a new role
 */
export const CreateRoleSchema = z.object({
    codename: RoleCodenameSchema,
    description: LocalizedStringOptionalSchema,
    name: LocalizedStringSchema,
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Invalid hex color format'),
    isSuperuser: z.boolean(),
    permissions: z.array(PermissionRuleSchema).max(MAX_ROLE_PERMISSIONS).default([])
})

export type CreateRoleInput = z.infer<typeof CreateRoleSchema>

/**
 * Schema for updating an existing role
 */
export const UpdateRoleSchema = z.object({
    codename: RoleCodenameSchema.optional(),
    description: LocalizedStringOptionalSchema,
    name: LocalizedStringSchema.optional(),
    color: z
        .string()
        .regex(/^#[0-9A-Fa-f]{6}$/, 'Invalid hex color format')
        .optional(),
    isSuperuser: z.boolean().optional(),
    permissions: z.array(PermissionRuleSchema).max(MAX_ROLE_PERMISSIONS).optional()
})

export type UpdateRoleInput = z.infer<typeof UpdateRoleSchema>

// ═══════════════════════════════════════════════════════════════
// LOCALE MANAGEMENT SCHEMAS
// ═══════════════════════════════════════════════════════════════

/**
 * Locale code validation (BCP47-like, 2-5 chars)
 */
export const LocaleCodeSchema = z
    .string()
    .min(2, 'Locale code must be at least 2 characters')
    .max(10, 'Locale code must be at most 10 characters')
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Invalid locale code format (e.g., en, ru, en-US)')

/**
 * Schema for creating a new locale
 */
export const CreateLocaleSchema = z.object({
    code: LocaleCodeSchema,
    name: LocalizedStringSchema,
    nativeName: z.string().min(1, 'Native name is required').max(100, 'Native name must be at most 100 characters'),
    isEnabledContent: z.boolean().default(true),
    isEnabledUi: z.boolean().default(false),
    isDefaultContent: z.boolean().default(false),
    isDefaultUi: z.boolean().default(false),
    sortOrder: z.number().int().min(0).default(0)
})

export type CreateLocaleInput = z.infer<typeof CreateLocaleSchema>

/**
 * Schema for updating an existing locale
 */
export const UpdateLocaleSchema = z.object({
    name: LocalizedStringSchema.optional(),
    nativeName: z.string().max(100, 'Native name must be at most 100 characters').nullable().optional(),
    isEnabledContent: z.boolean().optional(),
    isEnabledUi: z.boolean().optional(),
    isDefaultContent: z.boolean().optional(),
    isDefaultUi: z.boolean().optional(),
    sortOrder: z.number().int().min(0).optional()
})

export type UpdateLocaleInput = z.infer<typeof UpdateLocaleSchema>

/**
 * Schema for listing locales query parameters
 */
export const LocalesListQuerySchema = z.object({
    includeDisabled: z.preprocess((val) => val === 'true' || val === true, z.boolean()).default(false),
    sortBy: z.enum(['code', 'sort_order', '_upl_created_at']).default('sort_order'),
    sortOrder: z.enum(['asc', 'desc']).default('asc'),
    // Optional pagination (locales list is typically small)
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).optional()
})

export type LocalesListQuery = z.infer<typeof LocalesListQuerySchema>
