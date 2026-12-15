import { isValidUuid, isUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'
import { z } from 'zod'
import { createMmoommDomainStore, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { recordRingoSystemEvent } from './ringoSystemEventService'
import {
    commandResponse,
    commandUnavailable,
    isPlainRecord,
    OBJECTS,
    readFieldNumber,
    readFieldString
} from './runtimeMmoommCommandSupport'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import type { RuntimeLifecycleDispatchRequest } from './runtimeLifecycleDispatch'

const MAX_CATALOG_ROWS = 100
const MAX_PLAYER_MISSIONS = 500
const MAX_JOURNAL_ENTRIES = 100
const MAX_MISSION_JSON_BYTES = 4096
const MAX_PRODUCTION_STATE_JSON_BYTES = 8 * 1024 * 1024
const MAX_PRODUCTION_RECIPES = 256
const MAX_PRODUCTION_JOBS = 2048
const MAX_PRODUCTION_STEPS = 128
const MAX_REWARD_CREDITS = 1_000_000

const missionCodeSchema = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9._-]*$/u)
const missionObjectivesSchema = z
    .array(
        z.discriminatedUnion('type', [
            z
                .object({
                    id: missionCodeSchema,
                    type: z.literal('visit-world'),
                    worldCode: z.string().min(1).max(64),
                    target: z.number().int().min(1).max(1)
                })
                .strict(),
            z
                .object({
                    id: missionCodeSchema,
                    type: z.literal('mine-item'),
                    itemCode: z.string().min(1).max(64),
                    target: z.number().positive().max(1_000_000)
                })
                .strict(),
            z
                .object({
                    id: missionCodeSchema,
                    type: z.literal('complete-recipe'),
                    recipeCode: missionCodeSchema,
                    target: z.number().int().positive().max(1_000_000)
                })
                .strict()
        ])
    )
    .min(1)
    .max(1)
const missionRewardsSchema = z.object({ credits: z.number().int().min(1).max(MAX_REWARD_CREDITS) }).strict()
const missionStatusSchema = z.enum(['available', 'accepted', 'completed', 'claimed', 'declined', 'abandoned'])
const expectedRevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

export const missionPayloadSchemas = {
    'mmoomm.mission.list': z.object({}).strict(),
    'mmoomm.mission.accept': z.object({ missionCode: missionCodeSchema }).strict(),
    'mmoomm.mission.decline': z.object({ missionCode: missionCodeSchema, expectedRevision: expectedRevisionSchema }).strict(),
    'mmoomm.mission.refresh': z.object({ missionCode: missionCodeSchema }).strict(),
    'mmoomm.mission.claim': z.object({ missionCode: missionCodeSchema }).strict(),
    'mmoomm.mission.abandon': z.object({ missionCode: missionCodeSchema, expectedRevision: expectedRevisionSchema }).strict()
}

type MissionCommandName = keyof typeof missionPayloadSchemas
type MissionObjective = z.infer<typeof missionObjectivesSchema>[number]
type MissionStatus = z.infer<typeof missionStatusSchema>

type MissionCatalog = Readonly<{
    id: string
    code: string
    titleEn: string
    titleRu: string
    descriptionEn: string
    descriptionRu: string
    objectives: MissionObjective[]
    rewardCredits: number
    sortOrder: number
}>

type Progress = Readonly<{ current: number; target: number }>

export type GrantMissionReward = (params: {
    executor: DbExecutor
    credits: number
    nowMs: number
}) => Promise<{ operationId: string; afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] }>

const missionConflict = (code: string, message: string): never => {
    throw new UpdateFailure(409, { error: message, code })
}

const missionNotFound = (): never => {
    throw new UpdateFailure(404, { error: 'Mission was not found', code: 'RUNTIME_MISSION_NOT_FOUND' })
}

const parseBoundedJson = (value: unknown, maxBytes: number): unknown => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maxBytes) return commandUnavailable()
    try {
        return JSON.parse(value) as unknown
    } catch {
        return commandUnavailable()
    }
}

const requireString = (row: MmoommDomainRow, field: string, maxLength: number): string => {
    const value = readFieldString(row, field)
    if (value.length > maxLength) return commandUnavailable()
    return value
}

const parseCatalog = (row: MmoommDomainRow): MissionCatalog => {
    const codeResult = missionCodeSchema.safeParse(requireString(row, 'Code', 128))
    const objectives = missionObjectivesSchema.safeParse(parseBoundedJson(row.fields.ObjectivesJson, MAX_MISSION_JSON_BYTES))
    const rewards = missionRewardsSchema.safeParse(parseBoundedJson(row.fields.RewardsJson, MAX_MISSION_JSON_BYTES))
    const sortOrder = readFieldNumber(row, 'SortOrder')
    if (
        !codeResult.success ||
        !objectives.success ||
        !rewards.success ||
        !isUuidV7(row.fields.WorldId) ||
        !Number.isSafeInteger(sortOrder) ||
        sortOrder < 0
    ) {
        return commandUnavailable()
    }
    return {
        id: row.id,
        code: codeResult.data,
        titleEn: requireString(row, 'TitleEn', 256),
        titleRu: requireString(row, 'TitleRu', 256),
        descriptionEn: requireString(row, 'DescriptionEn', 2000),
        descriptionRu: requireString(row, 'DescriptionRu', 2000),
        objectives: objectives.data,
        rewardCredits: rewards.data.credits,
        sortOrder
    }
}

const parseStoredProgress = (value: unknown, target: number): Progress => {
    const parsed = parseBoundedJson(value, MAX_MISSION_JSON_BYTES)
    if (!isPlainRecord(parsed) || Object.keys(parsed).length !== 2) return commandUnavailable()
    const current = parsed.current
    const storedTarget = parsed.target
    if (
        typeof current !== 'number' ||
        !Number.isFinite(current) ||
        current < 0 ||
        typeof storedTarget !== 'number' ||
        storedTarget !== target
    ) {
        return commandUnavailable()
    }
    return { current: Math.min(current, target), target }
}

const parseMissionStatus = (row: MmoommDomainRow): MissionStatus => {
    const status = missionStatusSchema.safeParse(row.fields.Status)
    if (!status.success) return commandUnavailable()
    return status.data
}

const parseProductionState = (
    value: unknown,
    actorId: string
): { facilityId: string; worldId: string; jobs: unknown[]; recipeIds: ReadonlySet<string> } | null => {
    if (value === null || value === undefined) return null
    const parsed = parseBoundedJson(value, MAX_PRODUCTION_STATE_JSON_BYTES)
    if (
        !isPlainRecord(parsed) ||
        !isUuidV7(parsed.facilityId) ||
        !isUuidV7(parsed.worldId) ||
        parsed.ownerUserId !== actorId ||
        !Number.isSafeInteger(parsed.revision) ||
        (parsed.revision as number) < 0 ||
        !Array.isArray(parsed.recipes) ||
        parsed.recipes.length > MAX_PRODUCTION_RECIPES ||
        !Array.isArray(parsed.jobs) ||
        parsed.jobs.length > MAX_PRODUCTION_JOBS
    ) {
        return commandUnavailable()
    }
    const recipeIds = new Set<string>()
    for (const recipe of parsed.recipes) {
        if (!isPlainRecord(recipe)) return commandUnavailable()
        const recipeId = missionCodeSchema.safeParse(recipe.recipeId)
        if (!recipeId.success || recipeIds.has(recipeId.data)) return commandUnavailable()
        recipeIds.add(recipeId.data)
    }
    return { facilityId: parsed.facilityId, worldId: parsed.worldId, jobs: parsed.jobs, recipeIds }
}

const computeObjectiveProgress = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    context: MmoommRuntimeCommandContext
    objective: MissionObjective
}): Promise<number> => {
    const { store, context, objective } = params
    if (objective.type === 'visit-world') {
        const ship = await store.findByField(OBJECTS.ship, 'OwnerUserId', context.actorId, false)
        if (!ship) return 0
        const worldId = readFieldString(ship, 'WorldId')
        const world = await store.findById(OBJECTS.world, worldId, false)
        return readFieldString(world, 'Code') === objective.worldCode ? 1 : 0
    }

    if (objective.type === 'mine-item') {
        const nomenclature = await store.findByField(OBJECTS.nomenclature, 'Code', objective.itemCode, false)
        if (!nomenclature) return 0
        const quantity = await store.sumOwnedField({
            codename: OBJECTS.operation,
            sumField: 'Quantity',
            filters: [
                { fieldCodename: 'OperationKind', value: 'Mine' },
                { fieldCodename: 'Nomenclature', value: nomenclature.id }
            ]
        })
        return Math.min(quantity, objective.target)
    }

    const productionState = await store.findByField(OBJECTS.productionState, 'OwnerUserId', context.actorId, false)
    if (!productionState) return 0
    const state = parseProductionState(productionState.fields.StateJson, context.actorId)
    if (!state) return 0
    // Production plans store recipe IDs; resolve the authored mission code against the canonical recipe snapshot first.
    const resolvedRecipeId = Array.from(state.recipeIds).find((recipeId) => recipeId === objective.recipeCode)
    if (!resolvedRecipeId) return 0

    let completedBatches = 0
    const seenJobIds = new Set<string>()
    for (const job of state.jobs) {
        if (!isPlainRecord(job)) return commandUnavailable()
        if (job.status !== 'completed') continue
        if (
            !isUuidV7(job.jobId) ||
            job.ownerUserId !== context.actorId ||
            job.facilityId !== state.facilityId ||
            job.worldId !== state.worldId ||
            seenJobIds.has(job.jobId) ||
            !isPlainRecord(job.plan) ||
            !Array.isArray(job.plan.steps) ||
            job.plan.steps.length > MAX_PRODUCTION_STEPS
        ) {
            return commandUnavailable()
        }
        seenJobIds.add(job.jobId)
        for (const step of job.plan.steps) {
            if (!isPlainRecord(step)) return commandUnavailable()
            const stepRecipeId = missionCodeSchema.safeParse(step.recipeId)
            if (
                !stepRecipeId.success ||
                !state.recipeIds.has(stepRecipeId.data) ||
                !Number.isSafeInteger(step.batches) ||
                (step.batches as number) < 1
            ) {
                return commandUnavailable()
            }
            if (stepRecipeId.data === resolvedRecipeId) completedBatches += step.batches as number
            if (!Number.isSafeInteger(completedBatches)) return commandUnavailable()
        }
    }
    return Math.min(completedBatches, objective.target)
}

const appendJournalEntry = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    context: MmoommRuntimeCommandContext
    mission: MissionCatalog
    eventType: 'accepted' | 'completed' | 'claimed' | 'declined' | 'abandoned'
    progress: Progress
    nowMs: number
}): Promise<void> => {
    const messages = {
        accepted: { en: 'Mission accepted', ru: 'Миссия принята' },
        completed: { en: 'Mission objectives completed', ru: 'Цели миссии выполнены' },
        claimed: { en: 'Mission reward claimed', ru: 'Награда за миссию получена' },
        declined: { en: 'Mission declined', ru: 'Миссия отклонена' },
        abandoned: { en: 'Mission abandoned', ru: 'Миссия заброшена' }
    }[params.eventType]
    const metadata = JSON.stringify({ current: params.progress.current, target: params.progress.target })
    if (Buffer.byteLength(metadata, 'utf8') > MAX_MISSION_JSON_BYTES) return commandUnavailable()
    await params.store.insert({
        codename: OBJECTS.missionJournalEntry,
        values: {
            OwnerUserId: params.context.actorId,
            MissionCatalogId: params.mission.id,
            EventType: params.eventType,
            MessageEn: messages.en,
            MessageRu: messages.ru,
            MetadataJson: metadata,
            OccurredAtMs: params.nowMs
        }
    })
}

const assertMissionSchema = async (store: ReturnType<typeof createMmoommDomainStore>): Promise<void> => {
    const catalog = await store.resolveObject(OBJECTS.missionCatalog)
    const player = await store.resolveObject(OBJECTS.playerMission)
    const journal = await store.resolveObject(OBJECTS.missionJournalEntry)
    const expected: Array<{ object: typeof catalog; field: string; type: string }> = [
        ...[
            ['Code', 'STRING'],
            ['TitleEn', 'STRING'],
            ['TitleRu', 'STRING'],
            ['DescriptionEn', 'STRING'],
            ['DescriptionRu', 'STRING'],
            ['WorldId', 'REF'],
            ['ObjectivesJson', 'STRING'],
            ['RewardsJson', 'STRING'],
            ['SortOrder', 'NUMBER']
        ].map(([field, type]) => ({ object: catalog, field: field as string, type: type as string })),
        ...[
            ['OwnerUserId', 'STRING'],
            ['MissionCatalogId', 'REF'],
            ['Status', 'STRING'],
            ['ProgressJson', 'STRING'],
            ['Revision', 'NUMBER'],
            ['AcceptedAtMs', 'NUMBER'],
            ['CompletedAtMs', 'NUMBER'],
            ['ClaimedAtMs', 'NUMBER']
        ].map(([field, type]) => ({ object: player, field: field as string, type: type as string })),
        ...[
            ['OwnerUserId', 'STRING'],
            ['MissionCatalogId', 'REF'],
            ['EventType', 'STRING'],
            ['MessageEn', 'STRING'],
            ['MessageRu', 'STRING'],
            ['MetadataJson', 'STRING'],
            ['OccurredAtMs', 'NUMBER']
        ].map(([field, type]) => ({ object: journal, field: field as string, type: type as string }))
    ]
    for (const item of expected) {
        if (item.object.fields.get(item.field)?.dataType !== item.type) return commandUnavailable()
    }
}

const ensureMissionRows = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    context: MmoommRuntimeCommandContext
}): Promise<{ catalog: MissionCatalog[]; players: Map<string, MmoommDomainRow> }> => {
    const catalogRows = await params.store.list({ codename: OBJECTS.missionCatalog, limit: MAX_CATALOG_ROWS, orderBy: 'SortOrder' })
    if (catalogRows.length === 0) return commandUnavailable()
    const catalog = catalogRows.map(parseCatalog)
    const seenCodes = new Set<string>()
    for (const mission of catalog) {
        if (seenCodes.has(mission.code)) return commandUnavailable()
        seenCodes.add(mission.code)
    }
    const playerRows = await params.store.listByField({
        codename: OBJECTS.playerMission,
        fieldCodename: 'OwnerUserId',
        fieldValue: params.context.actorId,
        limit: MAX_PLAYER_MISSIONS
    })
    const players = new Map<string, MmoommDomainRow>()
    for (const row of playerRows) {
        const missionCatalogId = row.fields.MissionCatalogId
        if (!isUuidV7(missionCatalogId) || players.has(missionCatalogId) || row.fields.OwnerUserId !== params.context.actorId) {
            return commandUnavailable()
        }
        players.set(missionCatalogId, row)
    }
    if (catalog.length > MAX_PLAYER_MISSIONS) return commandUnavailable()
    for (const mission of catalog) {
        if (players.has(mission.id)) continue
        const firstObjective = mission.objectives[0]
        const row = await params.store.insert({
            codename: OBJECTS.playerMission,
            values: {
                OwnerUserId: params.context.actorId,
                MissionCatalogId: mission.id,
                Status: 'available',
                ProgressJson: JSON.stringify({ current: 0, target: firstObjective.target }),
                Revision: 0
            }
        })
        players.set(mission.id, row)
    }
    return { catalog, players }
}

const updatePlayerMission = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    row: MmoommDomainRow
    status: MissionStatus
    progress: Progress
    nowMs: number
    acceptedAtMs?: number
    completedAtMs?: number
    claimedAtMs?: number
}): Promise<MmoommDomainRow> => {
    const revision = readFieldNumber(params.row, 'Revision')
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) return commandUnavailable()
    const values: Record<string, unknown> = {
        Status: params.status,
        ProgressJson: JSON.stringify(params.progress),
        Revision: revision + 1
    }
    if (params.acceptedAtMs !== undefined) values.AcceptedAtMs = params.acceptedAtMs
    if (params.completedAtMs !== undefined) values.CompletedAtMs = params.completedAtMs
    if (params.claimedAtMs !== undefined) values.ClaimedAtMs = params.claimedAtMs
    if (Buffer.byteLength(values.ProgressJson as string, 'utf8') > MAX_MISSION_JSON_BYTES) return commandUnavailable()
    return params.store.update({ codename: OBJECTS.playerMission, rowId: params.row.id, expectedVersion: params.row.version, values })
}

const currentProgress = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    context: MmoommRuntimeCommandContext
    mission: MissionCatalog
    row: MmoommDomainRow
}): Promise<Progress> => {
    if (params.mission.objectives.length !== 1) return commandUnavailable()
    const objective = params.mission.objectives[0]
    const existing = parseStoredProgress(params.row.fields.ProgressJson, objective.target)
    const computed = await computeObjectiveProgress({ store: params.store, context: params.context, objective })
    return { current: Math.max(existing.current, Math.min(computed, objective.target)), target: objective.target }
}

const assertMissionTerminalPolicyTransition = (params: {
    policy: MmoommCommandPolicy
    mission: MissionCatalog
    row: MmoommDomainRow
    context: MmoommRuntimeCommandContext
    operationId: string
    expectedRevision: number
    nowMs: number
    action: 'decline' | 'abandon'
    status: 'available' | 'accepted'
    progress: Progress
}): void => {
    const transition = params.policy.transitionMmoommMissionProgression
    if (typeof transition !== 'function') {
        throw new UpdateFailure(409, {
            error: 'Mission actions are unavailable for this application revision',
            code: 'RUNTIME_MISSION_POLICY_UNAVAILABLE'
        })
    }

    const revision = readFieldNumber(params.row, 'Revision')
    if (!Number.isSafeInteger(revision) || revision < 0 || revision !== params.expectedRevision) {
        return missionConflict('RUNTIME_MISSION_CONFLICT', 'The mission changed. Refresh the mission board and try again.')
    }
    const acceptedAtMs = params.status === 'accepted' ? readFieldNumber(params.row, 'AcceptedAtMs') : null
    if (acceptedAtMs !== null && (!Number.isSafeInteger(acceptedAtMs) || acceptedAtMs < 0)) return commandUnavailable()

    const objectiveId = params.mission.id
    // Terminal commands do not consume objective events, so this bounded objective only satisfies the pure policy snapshot contract.
    const definition = {
        missionId: params.mission.id,
        version: 1,
        ownerScope: { type: 'system' },
        eligibility: { minimumCharacterLevel: 1, requiredCompletedMissionIds: [] },
        objectives: [{ objectiveId, type: 'item_delivered', itemDefinitionId: objectiveId, targetCount: 1_000_000 }],
        deadlineMs: null,
        repeatability: { mode: 'once' },
        reward: { experience: 0, currencies: [], items: [] }
    }
    const operationSuffix = Number.parseInt(params.operationId.slice(24), 16)
    if (!Number.isSafeInteger(operationSuffix)) return commandUnavailable()
    // PlayerMission has no product-policy operation ledger; compare its revision above and pass a normalized policy snapshot.
    const state = {
        missionId: params.mission.id,
        missionVersion: 1,
        ownerScope: { type: 'system' },
        subjectUserId: params.context.actorId,
        revision: 0,
        attempt: 1,
        status: params.status,
        counters: [{ objectiveId, count: Math.min(Math.floor(params.progress.current), 999_999) }],
        offeredAtMs: 0,
        acceptedAtMs,
        deadlineAtMs: null,
        completedAtMs: null,
        rewardClaimedAtMs: null,
        terminalAtMs: null,
        reofferAtMs: null,
        lastProgressEventAtMs: null,
        lastTransitionAtMs: acceptedAtMs ?? 0,
        events: [],
        operations: [
            {
                operationId: `${params.operationId.slice(0, 24)}${((operationSuffix + 1) % 281_474_976_710_656)
                    .toString(16)
                    .padStart(12, '0')}`,
                requestFingerprint: 'host-domain-revision:0',
                revision: 0,
                attempt: 1
            }
        ]
    }

    let result: unknown
    try {
        result = transition(definition, state, {
            type: params.action,
            operationId: params.operationId,
            missionId: params.mission.id,
            missionVersion: 1,
            ownerScope: { type: 'system' },
            subjectUserId: params.context.actorId,
            expectedRevision: 0,
            nowMs: params.nowMs
        })
    } catch {
        return commandUnavailable()
    }
    if (
        isPlainRecord(result) &&
        result.ok === true &&
        result.changed === true &&
        result.replayed === false &&
        isPlainRecord(result.state) &&
        result.state.status === (params.action === 'decline' ? 'declined' : 'abandoned') &&
        result.state.revision === 1
    )
        return

    if (
        isPlainRecord(result) &&
        (result.code === 'STALE_REVISION' ||
            result.code === 'INVALID_TRANSITION' ||
            result.code === 'MISSION_DEADLINE_EXCEEDED' ||
            result.code === 'REVISION_EXHAUSTED' ||
            result.code === 'OPERATION_LEDGER_FULL' ||
            result.code === 'TIMESTAMP_OUT_OF_ORDER')
    ) {
        return missionConflict('RUNTIME_MISSION_CONFLICT', 'The mission changed or can no longer be updated. Refresh the mission board.')
    }
    return commandUnavailable()
}

const missionView = (mission: MissionCatalog, row: MmoommDomainRow): Record<string, unknown> => {
    const objective = mission.objectives[0]
    const progress = parseStoredProgress(row.fields.ProgressJson, objective.target)
    return {
        code: mission.code,
        title: { en: mission.titleEn, ru: mission.titleRu },
        description: { en: mission.descriptionEn, ru: mission.descriptionRu },
        status: parseMissionStatus(row),
        progress,
        rewardCredits: mission.rewardCredits,
        revision: readFieldNumber(row, 'Revision')
    }
}

const recordMissionCompletionEvent = async (
    params: { executor: DbExecutor; context: MmoommRuntimeCommandContext; nowMs: number },
    mission: MissionCatalog
): Promise<void> => {
    await recordRingoSystemEvent(params.executor, {
        applicationId: params.context.applicationId,
        workspaceId: params.context.workspaceId,
        recipientUserId: params.context.actorId,
        eventKey: `mission-completed:${mission.id}:${params.nowMs}`,
        event: { type: 'mission_completed', missionName: { en: mission.titleEn, ru: mission.titleRu } }
    })
}

const executeList = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    context: MmoommRuntimeCommandContext
    executor: DbExecutor
    operationId: string
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    await params.store.lockAdvisory(
        `mmoomm-missions:${params.context.applicationId}:${params.context.workspaceId ?? 'global'}:${params.context.actorId}`
    )
    const { catalog, players } = await ensureMissionRows(params)
    for (const mission of catalog) {
        const row = players.get(mission.id)
        if (!row) return commandUnavailable()
        if (parseMissionStatus(row) !== 'accepted') continue
        const progress = await currentProgress({ ...params, mission, row })
        const previousProgress = parseStoredProgress(row.fields.ProgressJson, progress.target)
        const completed = progress.current >= progress.target
        if (!completed && progress.current <= previousProgress.current) continue
        const updated = await updatePlayerMission({
            store: params.store,
            row,
            status: completed ? 'completed' : 'accepted',
            progress,
            nowMs: params.nowMs,
            ...(completed ? { completedAtMs: params.nowMs } : {})
        })
        players.set(mission.id, updated)
        if (completed) {
            await appendJournalEntry({ ...params, mission, eventType: 'completed', progress })
            await recordMissionCompletionEvent(params, mission)
        }
    }
    const journalRows = await params.store.listByField({
        codename: OBJECTS.missionJournalEntry,
        fieldCodename: 'OwnerUserId',
        fieldValue: params.context.actorId,
        limit: MAX_JOURNAL_ENTRIES,
        orderBy: 'OccurredAtMs',
        direction: 'desc'
    })
    const codeByCatalogId = new Map(catalog.map((mission) => [mission.id, mission.code]))
    const journal = journalRows.map((row) => {
        const catalogId = row.fields.MissionCatalogId
        const eventType = row.fields.EventType
        const messageEn = row.fields.MessageEn
        const messageRu = row.fields.MessageRu
        const occurredAtMs = readFieldNumber(row, 'OccurredAtMs')
        if (
            !isUuidV7(catalogId) ||
            !codeByCatalogId.has(catalogId) ||
            (eventType !== 'accepted' &&
                eventType !== 'completed' &&
                eventType !== 'claimed' &&
                eventType !== 'declined' &&
                eventType !== 'abandoned') ||
            typeof messageEn !== 'string' ||
            typeof messageRu !== 'string' ||
            !Number.isSafeInteger(occurredAtMs)
        ) {
            return commandUnavailable()
        }
        return { missionCode: codeByCatalogId.get(catalogId), eventType, message: { en: messageEn, ru: messageRu }, occurredAtMs }
    })
    return {
        response: commandResponse(params.operationId, {
            missions: catalog.map((mission) => missionView(mission, players.get(mission.id) ?? commandUnavailableRow())),
            journal
        })
    }
}

const commandUnavailableRow = (): never => commandUnavailable()

export const executeMmoommMissionCommand = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    context: MmoommRuntimeCommandContext
    executor: DbExecutor
    commandName: MissionCommandName
    operationId: string
    payload: Record<string, unknown>
    nowMs: number
    policy: MmoommCommandPolicy
    grantReward?: GrantMissionReward
}): Promise<MmoommRuntimeCommandExecution> => {
    if (
        !isUuidV7(params.context.applicationId) ||
        !isValidUuid(params.context.actorId) ||
        !Number.isSafeInteger(params.nowMs) ||
        params.nowMs < 0
    ) {
        throw new UpdateFailure(403, { error: 'Runtime mission scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
    }
    if (params.context.workspacesEnabled && !isUuidV7(params.context.workspaceId)) {
        throw new UpdateFailure(403, { error: 'An active workspace is required', code: 'RUNTIME_COMMAND_WORKSPACE_REQUIRED' })
    }
    await assertMissionSchema(params.store)
    if (params.commandName === 'mmoomm.mission.list') return executeList({ ...params, operationId: params.operationId })
    await params.store.lockAdvisory(
        `mmoomm-missions:${params.context.applicationId}:${params.context.workspaceId ?? 'global'}:${params.context.actorId}`
    )
    const { catalog, players } = await ensureMissionRows(params)
    const missionCode = params.payload.missionCode
    if (typeof missionCode !== 'string') return commandUnavailable()
    const mission = catalog.find((candidate) => candidate.code === missionCode)
    if (!mission) return missionNotFound()
    const row = players.get(mission.id)
    if (!row || row.fields.OwnerUserId !== params.context.actorId) return commandUnavailable()
    const status = parseMissionStatus(row)
    const objective = mission.objectives[0]
    const existingProgress = parseStoredProgress(row.fields.ProgressJson, objective.target)

    if (params.commandName === 'mmoomm.mission.accept') {
        if (status !== 'available') {
            if (status === 'declined' || status === 'abandoned') {
                return missionConflict('RUNTIME_MISSION_CONFLICT', 'This mission is no longer available.')
            }
            return { response: commandResponse(params.operationId, { mission: missionView(mission, row), alreadyAccepted: true }) }
        }
        const progress = { current: existingProgress.current, target: objective.target }
        const updated = await updatePlayerMission({
            store: params.store,
            row,
            status: 'accepted',
            progress,
            nowMs: params.nowMs,
            acceptedAtMs: params.nowMs
        })
        await appendJournalEntry({ ...params, mission, eventType: 'accepted', progress })
        return { response: commandResponse(params.operationId, { mission: missionView(mission, updated), accepted: true }) }
    }

    if (params.commandName === 'mmoomm.mission.refresh') {
        if (status !== 'accepted') {
            return { response: commandResponse(params.operationId, { mission: missionView(mission, row), refreshed: false }) }
        }
        const progress = await currentProgress({ ...params, mission, row })
        const completed = progress.current >= progress.target
        if (!completed && progress.current === existingProgress.current) {
            return { response: commandResponse(params.operationId, { mission: missionView(mission, row), refreshed: true }) }
        }
        const updated = await updatePlayerMission({
            store: params.store,
            row,
            status: completed ? 'completed' : 'accepted',
            progress,
            nowMs: params.nowMs,
            ...(completed ? { completedAtMs: params.nowMs } : {})
        })
        if (completed && existingProgress.current < objective.target) {
            await appendJournalEntry({ ...params, mission, eventType: 'completed', progress })
            await recordMissionCompletionEvent(params, mission)
        }
        return { response: commandResponse(params.operationId, { mission: missionView(mission, updated), refreshed: true }) }
    }

    if (params.commandName === 'mmoomm.mission.decline' || params.commandName === 'mmoomm.mission.abandon') {
        const action = params.commandName === 'mmoomm.mission.decline' ? 'decline' : 'abandon'
        const requiredStatus = action === 'decline' ? 'available' : 'accepted'
        const expectedRevision = params.payload.expectedRevision
        if (!Number.isSafeInteger(expectedRevision) || (expectedRevision as number) < 0) return commandUnavailable()
        if (status !== requiredStatus) {
            return missionConflict('RUNTIME_MISSION_CONFLICT', 'The mission changed or is no longer eligible for this action.')
        }
        const progress =
            action === 'abandon' ? await currentProgress({ store: params.store, context: params.context, mission, row }) : existingProgress
        if (action === 'abandon' && progress.current >= progress.target) {
            return missionConflict('RUNTIME_MISSION_CONFLICT', 'The mission is complete. Refresh the mission board to claim its reward.')
        }
        assertMissionTerminalPolicyTransition({
            policy: params.policy,
            mission,
            row,
            context: params.context,
            operationId: params.operationId,
            expectedRevision: expectedRevision as number,
            nowMs: params.nowMs,
            action,
            status: requiredStatus,
            progress
        })
        const terminalStatus = action === 'decline' ? 'declined' : 'abandoned'
        const updated = await updatePlayerMission({ store: params.store, row, status: terminalStatus, progress, nowMs: params.nowMs })
        await appendJournalEntry({ ...params, mission, eventType: terminalStatus, progress })
        return {
            response: commandResponse(params.operationId, {
                mission: missionView(mission, updated),
                [action === 'decline' ? 'declined' : 'abandoned']: true
            })
        }
    }

    if (status === 'claimed') {
        return { response: commandResponse(params.operationId, { mission: missionView(mission, row), alreadyClaimed: true }) }
    }
    if (status !== 'accepted' && status !== 'completed') {
        return missionConflict('RUNTIME_MISSION_NOT_ACCEPTED', 'Accept the mission before claiming its reward')
    }
    const progress = status === 'completed' ? existingProgress : await currentProgress({ ...params, mission, row })
    if (progress.current < progress.target) {
        const updated =
            status === 'accepted' && progress.current !== existingProgress.current
                ? await updatePlayerMission({ store: params.store, row, status: 'accepted', progress, nowMs: params.nowMs })
                : row
        return {
            response: commandResponse(params.operationId, {
                mission: missionView(mission, updated),
                rewardReady: false
            })
        }
    }
    if (!params.grantReward) return commandUnavailable()

    const afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] = []
    if (status === 'accepted') {
        await appendJournalEntry({ ...params, mission, eventType: 'completed', progress })
        await recordMissionCompletionEvent(params, mission)
    }
    const grant = await params.grantReward({ executor: params.executor, credits: mission.rewardCredits, nowMs: params.nowMs })
    if (!isUuidV7(grant.operationId)) return commandUnavailable()
    afterLifecycleRequests.push(...grant.afterLifecycleRequests)
    const claimed = await updatePlayerMission({
        store: params.store,
        row,
        status: 'claimed',
        progress,
        nowMs: params.nowMs,
        ...(status === 'accepted' ? { completedAtMs: params.nowMs } : {}),
        claimedAtMs: params.nowMs
    })
    await appendJournalEntry({ ...params, mission, eventType: 'claimed', progress })
    return {
        response: commandResponse(params.operationId, {
            mission: missionView(mission, claimed),
            rewardReady: true,
            rewardCredits: mission.rewardCredits
        }),
        afterLifecycleRequests
    }
}
