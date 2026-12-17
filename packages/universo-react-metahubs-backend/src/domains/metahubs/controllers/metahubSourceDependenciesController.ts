import type { Request, Response } from 'express'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { uuidV7Schema } from '@universo-react/types'
import { getRequestDbExecutor, type DbExecutor } from '../../../utils'
import {
    createMetahubSourceDependency,
    findMetahubById,
    findMetahubSourceDependency,
    findPublicationById,
    findPublicationVersionById,
    hasMetahubSourceDependents,
    insertMetahubSourceDependencyAudit,
    listMetahubSourceDependencies,
    updateMetahubSourceDependency,
    softDeleteMetahubSourceDependency,
    withMetahubSourceGraphLock
} from '../../../persistence'
import { ensureMetahubAccess } from '../../shared/guards'
import { resolveUserId } from '../../shared/routeAuth'
import { buildMetahubSourceUpdateImpact } from '../services/metahubSourceUpdateImpact'

const MAX_SOURCE_GRAPH_NODES = 1_000
const namespaceSchema = z
    .string()
    .min(1)
    .max(96)
    .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u)
const addSourceSchema = z
    .object({
        namespace: namespaceSchema,
        publicationId: uuidV7Schema,
        publicationVersionId: uuidV7Schema,
        updatePolicy: z.enum(['pinned', 'track']).default('pinned'),
        isRequired: z.boolean().default(true),
        sortOrder: z.number().int().safe().default(0)
    })
    .strict()
const removeSourceSchema = z.object({ expectedVersion: z.number().int().safe().positive() }).strict()
const previewUpdateSourceSchema = z
    .object({
        expectedVersion: z.number().int().safe().positive(),
        namespace: namespaceSchema.optional(),
        updatePolicy: z.enum(['pinned', 'track']).optional(),
        isRequired: z.boolean().optional(),
        sortOrder: z.number().int().safe().optional(),
        refreshLatest: z.boolean().optional()
    })
    .strict()
    .refine(
        ({ namespace, updatePolicy, isRequired, sortOrder, refreshLatest }) =>
            namespace !== undefined ||
            updatePolicy !== undefined ||
            isRequired !== undefined ||
            sortOrder !== undefined ||
            refreshLatest === true,
        'At least one source update is required'
    )
const updateSourceSchema = z
    .object({
        expectedVersion: z.number().int().safe().positive(),
        previewFingerprint: z
            .string()
            .regex(/^[a-f0-9]{64}$/u)
            .optional(),
        namespace: namespaceSchema.optional(),
        updatePolicy: z.enum(['pinned', 'track']).optional(),
        isRequired: z.boolean().optional(),
        sortOrder: z.number().int().safe().optional(),
        refreshLatest: z.boolean().optional()
    })
    .strict()
    .refine(
        ({ namespace, updatePolicy, isRequired, sortOrder, refreshLatest }) =>
            namespace !== undefined || updatePolicy !== undefined || isRequired !== undefined || sortOrder !== undefined || refreshLatest,
        'At least one source update is required'
    )

const sourceUpdatePreviewFingerprint = (input: {
    parentMetahubId: string
    dependencyId: string
    expectedVersion: number
    currentLock: object
    nextLock: object
}): string => createHash('sha256').update(JSON.stringify(input)).digest('hex')

const resolveLatestSourceVersion = async (
    executor: DbExecutor,
    userId: string,
    current: Awaited<ReturnType<typeof findMetahubSourceDependency>>
) => {
    if (!current) return { state: 'missing' as const }
    const publication = await findPublicationById(executor, current.publicationId)
    if (!publication || publication.metahubId !== current.sourceMetahubId || !publication.activeVersionId) {
        return { state: 'unavailable' as const }
    }
    await ensureMetahubAccess(executor, userId, current.sourceMetahubId)
    const latestVersion = await findPublicationVersionById(executor, publication.activeVersionId)
    if (!latestVersion || latestVersion.publicationId !== publication.id || !/^[a-f0-9]{64}$/u.test(latestVersion.snapshotHash)) {
        return { state: 'unavailable' as const }
    }
    return { state: 'available' as const, latestVersion }
}

type SourceLock = {
    parentMetahubId: string
    namespace: string
    sourceMetahubId: string
    publicationId: string
    publicationVersionId: string
    snapshotHash: string
    updatePolicy: 'pinned' | 'track'
    isRequired: boolean
    sortOrder: number
}

const sourceLockJson = (source: SourceLock): SourceLock => ({
    parentMetahubId: source.parentMetahubId,
    namespace: source.namespace,
    sourceMetahubId: source.sourceMetahubId,
    publicationId: source.publicationId,
    publicationVersionId: source.publicationVersionId,
    snapshotHash: source.snapshotHash,
    updatePolicy: source.updatePolicy,
    isRequired: source.isRequired,
    sortOrder: source.sortOrder
})

type SourceUpdateRequest = z.infer<typeof previewUpdateSourceSchema>

const buildSourceUpdatePreview = async (
    executor: DbExecutor,
    userId: string,
    current: NonNullable<Awaited<ReturnType<typeof findMetahubSourceDependency>>>,
    requested: SourceUpdateRequest
) => {
    const updatePolicy = requested.updatePolicy ?? current.updatePolicy
    let publicationVersionId = current.publicationVersionId
    let snapshotHash = current.snapshotHash
    let targetVersion: Awaited<ReturnType<typeof findPublicationVersionById>> | null = null

    if (requested.refreshLatest) {
        if (updatePolicy !== 'track') return { state: 'pinned' as const }
        const latest = await resolveLatestSourceVersion(executor, userId, current)
        if (latest.state !== 'available') return latest
        publicationVersionId = latest.latestVersion.id
        snapshotHash = latest.latestVersion.snapshotHash
        targetVersion = latest.latestVersion
    }

    const currentVersion = await findPublicationVersionById(executor, current.publicationVersionId)
    if (!currentVersion || currentVersion.publicationId !== current.publicationId) {
        return { state: 'unavailable' as const }
    }
    if (!targetVersion) targetVersion = currentVersion

    const nextLock = sourceLockJson({
        parentMetahubId: current.parentMetahubId,
        namespace: requested.namespace ?? current.namespace,
        sourceMetahubId: current.sourceMetahubId,
        publicationId: current.publicationId,
        publicationVersionId,
        snapshotHash,
        updatePolicy,
        isRequired: requested.isRequired ?? current.isRequired,
        sortOrder: requested.sortOrder ?? current.sortOrder
    })
    const currentLock = sourceLockJson(current)
    let impact
    try {
        impact = buildMetahubSourceUpdateImpact(currentVersion.snapshotJson, targetVersion.snapshotJson, current.sourceMetahubId)
    } catch {
        return { state: 'unavailable' as const }
    }
    const fingerprint = sourceUpdatePreviewFingerprint({
        parentMetahubId: current.parentMetahubId,
        dependencyId: current.id,
        expectedVersion: current.version,
        currentLock,
        nextLock
    })

    return {
        state: 'ready' as const,
        fingerprint,
        changed: JSON.stringify(currentLock) !== JSON.stringify(nextLock),
        currentVersionNumber: currentVersion.versionNumber,
        targetVersionNumber: targetVersion.versionNumber,
        impact,
        nextLock
    }
}

const throwIfDependencyCycle = async (
    executor: DbExecutor,
    userId: string,
    parentMetahubId: string,
    candidateMetahubId: string
): Promise<void> => {
    const pending = [candidateMetahubId]
    const visited = new Set<string>()

    while (pending.length > 0) {
        const currentMetahubId = pending.pop()
        if (!currentMetahubId) continue
        if (currentMetahubId === parentMetahubId) {
            const error = new Error('METAHUB_SOURCE_DEPENDENCY_CYCLE') as Error & { statusCode: number }
            error.statusCode = 409
            throw error
        }
        if (visited.has(currentMetahubId)) continue
        visited.add(currentMetahubId)
        if (visited.size > MAX_SOURCE_GRAPH_NODES) {
            const error = new Error('METAHUB_SOURCE_GRAPH_LIMIT_EXCEEDED') as Error & { statusCode: number }
            error.statusCode = 413
            throw error
        }

        await ensureMetahubAccess(executor, userId, currentMetahubId)
        const dependencies = await listMetahubSourceDependencies(executor, currentMetahubId)
        for (const dependency of dependencies) pending.push(dependency.sourceMetahubId)
    }
}

const statusOf = (error: unknown): number | undefined => {
    if (!error || typeof error !== 'object') return undefined
    const candidate = error as { status?: unknown; statusCode?: unknown }
    if (typeof candidate.statusCode === 'number') return candidate.statusCode
    return typeof candidate.status === 'number' ? candidate.status : undefined
}

const canReadSourceMetadata = async (executor: DbExecutor, userId: string, sourceMetahubId: string): Promise<boolean> => {
    try {
        await ensureMetahubAccess(executor, userId, sourceMetahubId)
        return true
    } catch (error) {
        if (statusOf(error) === 403) return false
        throw error
    }
}

export function createMetahubSourceDependenciesController(getDbExecutor: () => DbExecutor) {
    const getExecutor = (req: Request): DbExecutor => getRequestDbExecutor(req, getDbExecutor())

    return {
        async list(req: Request, res: Response) {
            const metahubId = uuidV7Schema.safeParse(req.params.metahubId)
            const userId = resolveUserId(req)
            if (!metahubId.success) return res.status(400).json({ error: 'INVALID_METAHUB_ID' })
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const executor = getExecutor(req)
            await ensureMetahubAccess(executor, userId, metahubId.data)
            const items = await listMetahubSourceDependencies(executor, metahubId.data)
            const availability = await Promise.all(
                items.map(async (item) => {
                    const canReadSource = await canReadSourceMetadata(executor, userId, item.sourceMetahubId)
                    if (!canReadSource) return { item, sourceMetahub: null, publication: null, version: null, canReadSource }

                    const [sourceMetahub, publication, version] = await Promise.all([
                        findMetahubById(executor, item.sourceMetahubId),
                        findPublicationById(executor, item.publicationId),
                        findPublicationVersionById(executor, item.publicationVersionId)
                    ])
                    return { item, sourceMetahub, publication, version, canReadSource }
                })
            )

            const listedItems = await Promise.all(
                availability.map(async ({ item, sourceMetahub, publication, version, canReadSource }) => {
                    if (!canReadSource) {
                        return {
                            ...item,
                            sourceName: null,
                            sourceCodename: null,
                            publicationName: null,
                            publicationVersionNumber: null,
                            latestPublicationVersionId: null,
                            latestPublicationVersionNumber: null,
                            hasUpdate: false,
                            availability: 'unavailable'
                        }
                    }

                    return {
                        ...item,
                        sourceName: sourceMetahub?.name ?? null,
                        sourceCodename: sourceMetahub?.codename ?? null,
                        publicationName: publication?.name ?? null,
                        publicationVersionNumber: publication && version?.publicationId === publication.id ? version.versionNumber : null,
                        latestPublicationVersionId: publication?.activeVersionId ?? null,
                        latestPublicationVersionNumber:
                            publication?.activeVersionId && publication.activeVersionId !== item.publicationVersionId
                                ? (await findPublicationVersionById(executor, publication.activeVersionId))?.versionNumber ?? null
                                : version?.versionNumber ?? null,
                        hasUpdate: Boolean(publication?.activeVersionId && publication.activeVersionId !== item.publicationVersionId),
                        availability:
                            sourceMetahub && publication && version?.publicationId === publication.id ? 'available' : 'unavailable'
                    }
                })
            )

            return res.status(200).json({ items: listedItems })
        },

        async add(req: Request, res: Response) {
            const metahubId = uuidV7Schema.safeParse(req.params.metahubId)
            const body = addSourceSchema.safeParse(req.body)
            const userId = resolveUserId(req)
            if (!metahubId.success || !body.success) return res.status(400).json({ error: 'INVALID_METAHUB_SOURCE_REQUEST' })
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const executor = getExecutor(req)
            await ensureMetahubAccess(executor, userId, metahubId.data, 'manageMetahub')
            const requested = body.data

            try {
                const dependency = await withMetahubSourceGraphLock(executor, async (tx) => {
                    const sourcePublication = await findPublicationById(tx, requested.publicationId)
                    if (!sourcePublication) return null
                    await ensureMetahubAccess(tx, userId, sourcePublication.metahubId)
                    if (sourcePublication.metahubId === metahubId.data) {
                        const error = new Error('METAHUB_SOURCE_DEPENDENCY_CYCLE') as Error & { statusCode: number }
                        error.statusCode = 409
                        throw error
                    }

                    const sourceVersion = await findPublicationVersionById(tx, requested.publicationVersionId)
                    if (!sourceVersion || sourceVersion.publicationId !== sourcePublication.id) return null
                    const sourceMetahub = await findMetahubById(tx, sourcePublication.metahubId)
                    if (!sourceMetahub || !/^[a-f0-9]{64}$/u.test(sourceVersion.snapshotHash)) return null

                    await throwIfDependencyCycle(tx, userId, metahubId.data, sourcePublication.metahubId)
                    const source = await createMetahubSourceDependency(tx, {
                        parentMetahubId: metahubId.data,
                        namespace: requested.namespace,
                        sourceMetahubId: sourcePublication.metahubId,
                        publicationId: sourcePublication.id,
                        publicationVersionId: sourceVersion.id,
                        snapshotHash: sourceVersion.snapshotHash,
                        updatePolicy: requested.updatePolicy,
                        isRequired: requested.isRequired,
                        sortOrder: requested.sortOrder,
                        userId
                    })
                    await insertMetahubSourceDependencyAudit(tx, {
                        parentMetahubId: metahubId.data,
                        dependencyId: source.id,
                        eventType: 'linked',
                        previousLock: null,
                        nextLock: sourceLockJson(source),
                        actor: userId
                    })
                    return source
                })

                if (!dependency) return res.status(404).json({ error: 'PUBLISHED_SOURCE_NOT_FOUND' })
                return res.status(201).json({ item: dependency })
            } catch (error) {
                if (statusOf(error) === 409 && (error as Error).message === 'METAHUB_SOURCE_DEPENDENCY_CYCLE') {
                    return res.status(409).json({ error: 'METAHUB_SOURCE_DEPENDENCY_CYCLE' })
                }
                if (statusOf(error) === 413) return res.status(413).json({ error: 'METAHUB_SOURCE_GRAPH_LIMIT_EXCEEDED' })
                const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
                if (code === '23505') return res.status(409).json({ error: 'METAHUB_SOURCE_ALREADY_LINKED_OR_NAMESPACE_TAKEN' })
                throw error
            }
        },

        async remove(req: Request, res: Response) {
            const metahubId = uuidV7Schema.safeParse(req.params.metahubId)
            const dependencyId = uuidV7Schema.safeParse(req.params.dependencyId)
            const body = removeSourceSchema.safeParse(req.body)
            const userId = resolveUserId(req)
            if (!metahubId.success || !dependencyId.success || !body.success) {
                return res.status(400).json({ error: 'INVALID_METAHUB_SOURCE_REQUEST' })
            }
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const executor = getExecutor(req)
            await ensureMetahubAccess(executor, userId, metahubId.data, 'manageMetahub')
            const result = await withMetahubSourceGraphLock(executor, async (tx) => {
                const current = await findMetahubSourceDependency(tx, metahubId.data, dependencyId.data)
                if (!current) return { state: 'missing' as const }
                if (current.version !== body.data.expectedVersion) return { state: 'stale' as const }
                if (await hasMetahubSourceDependents(tx, current.sourceMetahubId, current.id)) {
                    return { state: 'has-dependents' as const }
                }

                const removed = await softDeleteMetahubSourceDependency(tx, {
                    parentMetahubId: metahubId.data,
                    dependencyId: dependencyId.data,
                    expectedVersion: body.data.expectedVersion,
                    userId
                })
                if (!removed) return { state: 'stale' as const }
                await insertMetahubSourceDependencyAudit(tx, {
                    parentMetahubId: metahubId.data,
                    dependencyId: removed.id,
                    eventType: 'unlinked',
                    previousLock: sourceLockJson(current),
                    nextLock: null,
                    actor: userId
                })
                return { state: 'removed' as const }
            })

            if (result.state === 'missing') return res.status(404).json({ error: 'METAHUB_SOURCE_NOT_FOUND' })
            if (result.state === 'stale') return res.status(409).json({ error: 'METAHUB_SOURCE_PREVIEW_STALE' })
            if (result.state === 'has-dependents') return res.status(409).json({ error: 'METAHUB_SOURCE_DEPENDENTS_REQUIRE_REVIEW' })
            return res.status(204).send()
        },

        async previewUpdate(req: Request, res: Response) {
            const metahubId = uuidV7Schema.safeParse(req.params.metahubId)
            const dependencyId = uuidV7Schema.safeParse(req.params.dependencyId)
            const body = previewUpdateSourceSchema.safeParse(req.body)
            const userId = resolveUserId(req)
            if (!metahubId.success || !dependencyId.success || !body.success) {
                return res.status(400).json({ error: 'INVALID_METAHUB_SOURCE_REQUEST' })
            }
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const executor = getExecutor(req)
            await ensureMetahubAccess(executor, userId, metahubId.data, 'manageMetahub')
            const result = await withMetahubSourceGraphLock(executor, async (tx) => {
                const current = await findMetahubSourceDependency(tx, metahubId.data, dependencyId.data)
                if (!current) return { state: 'missing' as const }
                if (current.version !== body.data.expectedVersion) return { state: 'stale' as const }
                return buildSourceUpdatePreview(tx, userId, current, body.data)
            })

            if (result.state === 'missing') return res.status(404).json({ error: 'METAHUB_SOURCE_NOT_FOUND' })
            if (result.state === 'stale') return res.status(409).json({ error: 'METAHUB_SOURCE_PREVIEW_STALE' })
            if (result.state === 'pinned') return res.status(409).json({ error: 'METAHUB_SOURCE_PINNED_UPDATE_NOT_ALLOWED' })
            if (result.state === 'unavailable') return res.status(409).json({ error: 'METAHUB_SOURCE_VERSION_UNAVAILABLE' })
            return res.status(200).json({
                previewFingerprint: result.fingerprint,
                changed: result.changed,
                currentVersionNumber: result.currentVersionNumber,
                targetVersionNumber: result.targetVersionNumber,
                impact: result.impact
            })
        },

        async update(req: Request, res: Response) {
            const metahubId = uuidV7Schema.safeParse(req.params.metahubId)
            const dependencyId = uuidV7Schema.safeParse(req.params.dependencyId)
            const body = updateSourceSchema.safeParse(req.body)
            const userId = resolveUserId(req)
            if (!metahubId.success || !dependencyId.success || !body.success) {
                return res.status(400).json({ error: 'INVALID_METAHUB_SOURCE_REQUEST' })
            }
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const executor = getExecutor(req)
            await ensureMetahubAccess(executor, userId, metahubId.data, 'manageMetahub')
            const result = await withMetahubSourceGraphLock(executor, async (tx) => {
                const current = await findMetahubSourceDependency(tx, metahubId.data, dependencyId.data)
                if (!current) return { state: 'missing' as const }
                if (current.version !== body.data.expectedVersion) return { state: 'stale' as const }
                const preview = await buildSourceUpdatePreview(tx, userId, current, body.data)
                if (preview.state !== 'ready') return preview
                if (!body.data.previewFingerprint || body.data.previewFingerprint !== preview.fingerprint) {
                    return { state: 'stale' as const }
                }
                if (!preview.changed) return { state: 'updated' as const, item: current }

                const updated = await updateMetahubSourceDependency(tx, {
                    parentMetahubId: metahubId.data,
                    dependencyId: dependencyId.data,
                    expectedVersion: body.data.expectedVersion,
                    namespace: preview.nextLock.namespace,
                    sourceMetahubId: current.sourceMetahubId,
                    publicationId: current.publicationId,
                    publicationVersionId: preview.nextLock.publicationVersionId,
                    snapshotHash: preview.nextLock.snapshotHash,
                    updatePolicy: preview.nextLock.updatePolicy,
                    isRequired: preview.nextLock.isRequired,
                    sortOrder: preview.nextLock.sortOrder,
                    userId
                })
                if (!updated) return { state: 'stale' as const }

                await insertMetahubSourceDependencyAudit(tx, {
                    parentMetahubId: metahubId.data,
                    dependencyId: updated.id,
                    eventType: 'updated',
                    previousLock: sourceLockJson(current),
                    nextLock: sourceLockJson(updated),
                    actor: userId
                })
                return { state: 'updated' as const, item: updated }
            })

            if (result.state === 'missing') return res.status(404).json({ error: 'METAHUB_SOURCE_NOT_FOUND' })
            if (result.state === 'stale') return res.status(409).json({ error: 'METAHUB_SOURCE_PREVIEW_STALE' })
            if (result.state === 'pinned') return res.status(409).json({ error: 'METAHUB_SOURCE_PINNED_UPDATE_NOT_ALLOWED' })
            if (result.state === 'unavailable') return res.status(409).json({ error: 'METAHUB_SOURCE_VERSION_UNAVAILABLE' })
            return res.status(200).json({ item: result.item })
        }
    }
}
