import { z } from 'zod'
import { moduleBackedWidgetConfigSchema } from './moduleBackedWidgetConfig'
import { WORKSPACE_WIDGET_SETTING_REGISTRY } from './workspaceWidgetSettingRegistry'

export const INTERPRETATION_NETWORK_SPLIT_PANE_DEFAULT = 50
export const INTERPRETATION_NETWORK_SPLIT_PANE_MIN_PERCENT = 25
export const INTERPRETATION_NETWORK_SPLIT_PANE_MAX_PERCENT = 75

export const interpretationNetworkMatrixModes = ['hierarchicalCells', 'independentRows'] as const
export type InterpretationNetworkMatrixMode = (typeof interpretationNetworkMatrixModes)[number]

export const interpretationNetworkStructureModes = ['multiple', 'singleSystem'] as const
export type InterpretationNetworkStructureMode = (typeof interpretationNetworkStructureModes)[number]

export const interpretationNetworkMatrixViews = ['table', 'horizontalRows', 'verticalTree'] as const
export type InterpretationNetworkMatrixView = (typeof interpretationNetworkMatrixViews)[number]

export const interpretationNetworkTableProjections = ['hierarchicalPath', 'independentAxes'] as const
export type InterpretationNetworkTableProjection = (typeof interpretationNetworkTableProjections)[number]

export const interpretationNetworkToolbarLayouts = ['horizontal', 'vertical'] as const
export type InterpretationNetworkToolbarLayout = (typeof interpretationNetworkToolbarLayouts)[number]

export const interpretationNetworkBreadcrumbDepthCounts = [1, 2, 3, 4, 5, 6, 8, 10, 12] as const
export type InterpretationNetworkBreadcrumbDepthCount = (typeof interpretationNetworkBreadcrumbDepthCounts)[number]

export const interpretationNetworkBreadcrumbDepthSchema = z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('full') }).strict(),
    z
        .object({
            mode: z.literal('last'),
            count: z.union([
                z.literal(1),
                z.literal(2),
                z.literal(3),
                z.literal(4),
                z.literal(5),
                z.literal(6),
                z.literal(8),
                z.literal(10),
                z.literal(12)
            ])
        })
        .strict()
])
export type InterpretationNetworkBreadcrumbDepth = z.infer<typeof interpretationNetworkBreadcrumbDepthSchema>

export interface InterpretationNetworkMatrixViewSettings {
    allowedMatrixViews: InterpretationNetworkMatrixView[]
    defaultMatrixView: InterpretationNetworkMatrixView
}

export interface InterpretationNetworkTableSettings {
    tableProjection: InterpretationNetworkTableProjection
    breadcrumbDepth: InterpretationNetworkBreadcrumbDepth
    toolbarLayout: InterpretationNetworkToolbarLayout
    showHierarchicalTableHeaders: boolean
    showHierarchicalTableHeaderCard: boolean
    showMatrixTreeTotalCells: boolean
    colorBreadcrumbsByCell: boolean
}

export interface InterpretationNetworkSplitPaneSettings {
    enabled: boolean
}

export interface InterpretationNetworkTemplatePanelSettings {
    showInStructureList: boolean
    showInMatrix: boolean
}

export const INTERPRETATION_NETWORK_DEFAULT_CELL_STYLE_COLORS = [
    '#000000',
    '#FFFFFF',
    '#E53935',
    '#FB8C00',
    '#FDD835',
    '#43A047',
    '#00897B',
    '#1E88E5',
    '#3949AB',
    '#8E24AA'
] as const

const interpretationNetworkStyleColorSchema = z
    .string()
    .trim()
    .regex(/^#(?:[0-9A-F]{3}|[0-9A-F]{6})$/iu)
    .transform((color) => {
        const normalized = color.toUpperCase()
        if (normalized.length === 4) {
            return `#${normalized
                .slice(1)
                .split('')
                .map((digit) => `${digit}${digit}`)
                .join('')}`
        }
        return normalized
    })

const interpretationNetworkCellStylePolicyObjectSchema = z
    .object({
        allowedColors: z.array(interpretationNetworkStyleColorSchema),
        allowCustomColors: z.boolean(),
        editable: z
            .object({
                fillColor: z.boolean(),
                textColor: z.boolean(),
                borderColor: z.boolean(),
                borderWidth: z.boolean(),
                borderStyle: z.boolean()
            })
            .strict()
    })
    .strict()
    .superRefine((policy, context) => {
        const colors = policy.allowedColors
        if (new Set(colors).size !== colors.length) {
            context.addIssue({ code: z.ZodIssueCode.custom, path: ['allowedColors'], message: 'Allowed colors must be unique.' })
        }
    })
export const interpretationNetworkCellStylePolicySchema = interpretationNetworkCellStylePolicyObjectSchema.default({
    allowedColors: [...INTERPRETATION_NETWORK_DEFAULT_CELL_STYLE_COLORS],
    allowCustomColors: true,
    editable: { fillColor: true, textColor: true, borderColor: true, borderWidth: true, borderStyle: true }
})

export type InterpretationNetworkCellStylePolicy = z.infer<typeof interpretationNetworkCellStylePolicySchema>

export const INTERPRETATION_NETWORK_CELL_STYLE_WORKSPACE_SETTING_PATHS =
    WORKSPACE_WIDGET_SETTING_REGISTRY.interpretationNetwork.settingPaths

export type InterpretationNetworkCellStyleWorkspaceSettingKey = keyof typeof INTERPRETATION_NETWORK_CELL_STYLE_WORKSPACE_SETTING_PATHS

export const isInterpretationNetworkCellStyleWorkspaceSettingKey = (
    key: string
): key is InterpretationNetworkCellStyleWorkspaceSettingKey =>
    Object.prototype.hasOwnProperty.call(INTERPRETATION_NETWORK_CELL_STYLE_WORKSPACE_SETTING_PATHS, key)

export const normalizeInterpretationNetworkCellStylePolicy = (value: unknown): InterpretationNetworkCellStylePolicy => {
    const parsed = interpretationNetworkCellStylePolicySchema.safeParse(value)
    return parsed.success ? parsed.data : interpretationNetworkCellStylePolicySchema.parse(undefined)
}

export const interpretationNetworkSplitPaneSettingsSchema = z
    .object({
        enabled: z.boolean()
    })
    .strict()

export const interpretationNetworkTemplatePanelSettingsSchema = z
    .object({
        showInStructureList: z.boolean().optional(),
        showInMatrix: z.boolean().optional()
    })
    .strict()

export const parseInterpretationNetworkStructureMode = (value: unknown): InterpretationNetworkStructureMode =>
    value === 'singleSystem' ? 'singleSystem' : 'multiple'

export const normalizeInterpretationNetworkSplitPaneSettings = (value: unknown): InterpretationNetworkSplitPaneSettings => {
    const parsed = interpretationNetworkSplitPaneSettingsSchema.safeParse(value)
    return parsed.success ? parsed.data : { enabled: true }
}

export const normalizeInterpretationNetworkTemplatePanelSettings = (value: unknown): InterpretationNetworkTemplatePanelSettings => {
    const parsed = interpretationNetworkTemplatePanelSettingsSchema.safeParse(value)
    return parsed.success
        ? {
              showInStructureList: parsed.data.showInStructureList !== false,
              showInMatrix: parsed.data.showInMatrix !== false
          }
        : { showInStructureList: true, showInMatrix: true }
}

export const normalizeInterpretationNetworkMatrixViewSettings = (
    matrixMode: InterpretationNetworkMatrixMode,
    allowedMatrixViews: readonly unknown[] | undefined,
    defaultMatrixView: unknown
): InterpretationNetworkMatrixViewSettings => {
    const fallbackView: InterpretationNetworkMatrixView = 'table'
    const requestedViews = allowedMatrixViews ?? [fallbackView]
    const allowedViews = interpretationNetworkMatrixViews.filter(
        (view) => requestedViews.includes(view) && (matrixMode === 'hierarchicalCells' || view !== 'verticalTree')
    )
    const normalizedAllowedViews: InterpretationNetworkMatrixView[] = allowedViews.length > 0 ? allowedViews : [fallbackView]
    const normalizedDefaultView =
        interpretationNetworkMatrixViews.includes(defaultMatrixView as InterpretationNetworkMatrixView) &&
        normalizedAllowedViews.includes(defaultMatrixView as InterpretationNetworkMatrixView)
            ? (defaultMatrixView as InterpretationNetworkMatrixView)
            : normalizedAllowedViews[0]

    return {
        allowedMatrixViews: normalizedAllowedViews,
        defaultMatrixView: normalizedDefaultView
    }
}

export const normalizeInterpretationNetworkTableSettings = (
    matrixMode: InterpretationNetworkMatrixMode,
    tableProjection: unknown,
    breadcrumbDepth: unknown,
    toolbarLayout: unknown,
    showHierarchicalTableHeaders: unknown = false,
    showHierarchicalTableHeaderCard: unknown = true,
    showMatrixTreeTotalCells: unknown = true,
    colorBreadcrumbsByCell: unknown = true
): InterpretationNetworkTableSettings => {
    const normalizedProjection: InterpretationNetworkTableProjection =
        matrixMode === 'independentRows'
            ? 'independentAxes'
            : tableProjection === 'independentAxes'
            ? 'independentAxes'
            : 'hierarchicalPath'
    const parsedBreadcrumbDepth = interpretationNetworkBreadcrumbDepthSchema.safeParse(breadcrumbDepth)

    return {
        tableProjection: normalizedProjection,
        breadcrumbDepth: parsedBreadcrumbDepth.success ? parsedBreadcrumbDepth.data : { mode: 'full' },
        toolbarLayout: toolbarLayout === 'vertical' ? 'vertical' : 'horizontal',
        showHierarchicalTableHeaders: showHierarchicalTableHeaders === true,
        showHierarchicalTableHeaderCard: showHierarchicalTableHeaderCard !== false,
        showMatrixTreeTotalCells: showMatrixTreeTotalCells !== false,
        colorBreadcrumbsByCell: colorBreadcrumbsByCell !== false
    }
}

export const interpretationNetworkHierarchyRowModes = ['focusedPath', 'allNodes'] as const
export type InterpretationNetworkHierarchyRowMode = (typeof interpretationNetworkHierarchyRowModes)[number]

export const interpretationNetworkPositionNumberingSchema = z
    .object({
        enabled: z.boolean().optional(),
        includeRoot: z.boolean().optional(),
        startIndex: z.number().int().min(0).max(999).optional()
    })
    .strict()

export const interpretationNetworkWorkspaceWidgetConfigObjectSchema = moduleBackedWidgetConfigSchema
    .extend({
        structureMode: z.enum(interpretationNetworkStructureModes).optional(),
        matrixMode: z.enum(interpretationNetworkMatrixModes).optional(),
        allowedMatrixViews: z.array(z.enum(interpretationNetworkMatrixViews)).min(1).max(3).optional(),
        defaultMatrixView: z.enum(interpretationNetworkMatrixViews).optional(),
        tableProjection: z.enum(interpretationNetworkTableProjections).optional(),
        breadcrumbDepth: interpretationNetworkBreadcrumbDepthSchema.optional(),
        toolbarLayout: z.enum(interpretationNetworkToolbarLayouts).optional(),
        showHierarchicalTableHeaders: z.boolean().optional(),
        showHierarchicalTableHeaderCard: z.boolean().optional(),
        showMatrixTreeTotalCells: z.boolean().optional(),
        colorBreadcrumbsByCell: z.boolean().optional(),
        cellStylePolicy: interpretationNetworkCellStylePolicyObjectSchema.optional(),
        splitPane: interpretationNetworkSplitPaneSettingsSchema.optional(),
        templatePanel: interpretationNetworkTemplatePanelSettingsSchema.optional(),
        hierarchyRowMode: z.enum(interpretationNetworkHierarchyRowModes).optional(),
        positionNumbering: interpretationNetworkPositionNumberingSchema.optional(),
        allowNewAxesInCellDialog: z.boolean().optional(),
        conceptCodename: z.string().trim().min(1).max(128).optional(),
        conceptNameField: z.string().trim().min(1).max(128).optional(),
        conceptDescriptionField: z.string().trim().min(1).max(128).optional(),
        interpretationCodename: z.string().trim().min(1).max(128).optional(),
        interpretationParentField: z.string().trim().min(1).max(128).optional(),
        matrixField: z.string().trim().min(1).max(128).optional(),
        relationCodename: z.string().trim().min(1).max(128).optional(),
        materialCodename: z.string().trim().min(1).max(128).optional(),
        materialTitleField: z.string().trim().min(1).max(128).optional(),
        interpretationTitleField: z.string().trim().min(1).max(128).optional(),
        tableTemplateCodename: z.string().trim().min(1).max(128).optional(),
        tableTemplateNameField: z.string().trim().min(1).max(128).optional(),
        tableTemplateDescriptionField: z.string().trim().min(1).max(128).optional(),
        tableTemplateMatrixField: z.string().trim().min(1).max(128).optional()
    })
    .strict()

export const interpretationNetworkWorkspaceWidgetConfigSchema = interpretationNetworkWorkspaceWidgetConfigObjectSchema.superRefine(
    (config, ctx) => {
        const matrixMode = config.matrixMode ?? 'hierarchicalCells'
        const allowedMatrixViews = config.allowedMatrixViews ?? (config.defaultMatrixView ? [config.defaultMatrixView] : ['table'])
        const uniqueViews = new Set(allowedMatrixViews)

        if (uniqueViews.size !== allowedMatrixViews.length) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['allowedMatrixViews'],
                message: 'Matrix views must be unique'
            })
        }
        if (matrixMode === 'independentRows' && uniqueViews.has('verticalTree')) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['allowedMatrixViews'],
                message: 'Vertical tree view is available only for hierarchical matrix cells'
            })
        }
        if (config.defaultMatrixView && !uniqueViews.has(config.defaultMatrixView)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['defaultMatrixView'],
                message: 'Default Matrix view must be allowed'
            })
        }
        if (matrixMode === 'independentRows' && config.tableProjection === 'hierarchicalPath') {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['tableProjection'],
                message: 'Hierarchical table projection is available only for hierarchical matrix cells'
            })
        }
    }
)

export type InterpretationNetworkWorkspaceWidgetConfig = z.infer<typeof interpretationNetworkWorkspaceWidgetConfigSchema>
