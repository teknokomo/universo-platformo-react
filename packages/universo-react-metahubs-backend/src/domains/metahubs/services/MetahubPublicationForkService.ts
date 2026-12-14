import { computeSnapshotHash } from '@universo-react/utils'
import type { DbExecutor } from '../../../utils'
import { findMetahubById, findPublicationById, findPublicationVersionById } from '../../../persistence'
import { ensureMetahubAccess } from '../../shared/guards'
import { metahubPublicationSourceSnapshotSchema } from '../../publications/services/metahubPublicationSourceSnapshot'
import type {
    MetahubPublicationSourceSnapshot,
    MetahubSnapshot as PublicationSnapshot
} from '../../publications/services/SnapshotSerializer'

export const MAX_METAHUB_FORK_SOURCE_NODES = 1_000

export interface MetahubPublicationForkPin {
    publicationId: string
    publicationVersionId: string
    snapshotHash: string
}

export interface MetahubPublicationForkSnapshot {
    sourceMetahubId: string
    sourceBranchId: string | null
    publicationId: string
    publicationVersionId: string
    publicationVersionNumber: number
    snapshotHash: string
    snapshot: PublicationSnapshot
    sourceGraph: MetahubPublicationSourceSnapshot | null
}

export class MetahubPublicationForkError extends Error {
    constructor(public readonly statusCode: 404 | 409 | 413, public readonly code: string) {
        super(code)
        this.name = 'MetahubPublicationForkError'
    }
}

interface ResolvedSourceNode extends MetahubPublicationForkPin {
    sourceMetahubId: string
    sourceBranchId: string | null
    publicationVersionNumber: number
    snapshot: PublicationSnapshot
    sourceGraph: MetahubPublicationSourceSnapshot | null
    state: 'visiting' | 'complete'
}

const unavailable = (): MetahubPublicationForkError => new MetahubPublicationForkError(409, 'METAHUB_FORK_SOURCE_UNAVAILABLE')
const graphInvalid = (): MetahubPublicationForkError => new MetahubPublicationForkError(409, 'METAHUB_FORK_SOURCE_GRAPH_INVALID')
const stale = (): MetahubPublicationForkError => new MetahubPublicationForkError(409, 'METAHUB_FORK_SOURCE_STALE')
const tooManySources = (): MetahubPublicationForkError => new MetahubPublicationForkError(413, 'METAHUB_FORK_SOURCE_LIMIT_EXCEEDED')

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const compareStrings = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

const readSnapshot = (value: unknown, sourceMetahubId: string): PublicationSnapshot => {
    if (!isRecord(value) || value.metahubId !== sourceMetahubId || !isRecord(value.entities)) throw graphInvalid()
    try {
        return JSON.parse(JSON.stringify(value)) as PublicationSnapshot
    } catch {
        throw graphInvalid()
    }
}

const readSourceGraph = (
    snapshot: PublicationSnapshot,
    sourceMetahubId: string,
    isDependency: boolean
): MetahubPublicationSourceSnapshot | null => {
    if (snapshot.sourceGraph === undefined || snapshot.sourceGraph === null) {
        if (isDependency) throw graphInvalid()
        return null
    }
    const parsed = metahubPublicationSourceSnapshotSchema.safeParse(snapshot.sourceGraph)
    if (!parsed.success || parsed.data.sourceId !== sourceMetahubId) throw graphInvalid()
    return parsed.data
}

const resolveSnapshotHash = (snapshot: PublicationSnapshot, expectedHash: string): void => {
    if (!/^[a-f0-9]{64}$/u.test(expectedHash)) throw stale()
    try {
        if (computeSnapshotHash(snapshot as unknown as Record<string, unknown>) !== expectedHash) throw stale()
    } catch (error) {
        if (error instanceof MetahubPublicationForkError) throw error
        throw stale()
    }
}

/**
 * Loads and validates the exact immutable publication graph before a caller
 * creates any target schema. Only the root snapshot is copied; its dependencies
 * remain pinned links and can be resolved recursively by application sync.
 */
export async function loadExactMetahubPublicationForkSnapshot(
    executor: DbExecutor,
    userId: string,
    sourceMetahubId: string,
    pin: MetahubPublicationForkPin
): Promise<MetahubPublicationForkSnapshot> {
    const nodesBySourceId = new Map<string, ResolvedSourceNode>()
    const namespacesBySourceId = new Map<string, string>()
    const publicationOwners = new Map<string, string>()
    const versionOwners = new Map<string, string>()

    const visit = async (
        expected: MetahubPublicationForkPin & { sourceMetahubId: string; namespace?: string },
        isDependency: boolean
    ): Promise<ResolvedSourceNode> => {
        const existing = nodesBySourceId.get(expected.sourceMetahubId)
        if (existing) {
            if (
                existing.state === 'visiting' ||
                existing.publicationId !== expected.publicationId ||
                existing.publicationVersionId !== expected.publicationVersionId ||
                existing.snapshotHash !== expected.snapshotHash ||
                (expected.namespace !== undefined && existing.sourceGraph?.namespace !== expected.namespace)
            ) {
                throw graphInvalid()
            }
            return existing
        }
        if (nodesBySourceId.size >= MAX_METAHUB_FORK_SOURCE_NODES) throw tooManySources()

        try {
            await ensureMetahubAccess(executor, userId, expected.sourceMetahubId)
        } catch {
            throw unavailable()
        }

        const [sourceMetahub, publication, version] = await Promise.all([
            findMetahubById(executor, expected.sourceMetahubId),
            findPublicationById(executor, expected.publicationId),
            findPublicationVersionById(executor, expected.publicationVersionId)
        ])
        if (!sourceMetahub || !publication || !version) throw unavailable()
        if (
            publication.metahubId !== expected.sourceMetahubId ||
            version.publicationId !== publication.id ||
            version.id !== expected.publicationVersionId ||
            version.snapshotHash !== expected.snapshotHash
        ) {
            throw stale()
        }

        const priorPublicationOwner = publicationOwners.get(publication.id)
        const priorVersionOwner = versionOwners.get(version.id)
        if (
            (priorPublicationOwner && priorPublicationOwner !== expected.sourceMetahubId) ||
            (priorVersionOwner && priorVersionOwner !== expected.sourceMetahubId)
        ) {
            throw graphInvalid()
        }
        publicationOwners.set(publication.id, expected.sourceMetahubId)
        versionOwners.set(version.id, expected.sourceMetahubId)

        const snapshot = readSnapshot(version.snapshotJson, expected.sourceMetahubId)
        resolveSnapshotHash(snapshot, expected.snapshotHash)
        const sourceGraph = readSourceGraph(snapshot, expected.sourceMetahubId, isDependency)
        if (expected.namespace !== undefined && sourceGraph?.namespace !== expected.namespace) throw stale()

        if (sourceGraph) {
            const registeredNamespace = namespacesBySourceId.get(expected.sourceMetahubId)
            if (registeredNamespace && registeredNamespace !== sourceGraph.namespace) throw graphInvalid()
            for (const [otherSourceId, namespace] of namespacesBySourceId) {
                if (otherSourceId !== expected.sourceMetahubId && namespace === sourceGraph.namespace) throw graphInvalid()
            }
            namespacesBySourceId.set(expected.sourceMetahubId, sourceGraph.namespace)
        }

        const node: ResolvedSourceNode = {
            ...expected,
            sourceBranchId: version.branchId,
            publicationVersionNumber: version.versionNumber,
            snapshot,
            sourceGraph,
            state: 'visiting'
        }
        nodesBySourceId.set(expected.sourceMetahubId, node)

        for (const dependency of (sourceGraph?.dependencies ?? [])
            .slice()
            .sort((left, right) => compareStrings(left.namespace, right.namespace))) {
            if (dependency.sourceId !== dependency.sourceMetahubId || dependency.sourceMetahubId === expected.sourceMetahubId) {
                throw graphInvalid()
            }
            const child = await visit(
                {
                    sourceMetahubId: dependency.sourceMetahubId,
                    namespace: dependency.namespace,
                    publicationId: dependency.publicationId,
                    publicationVersionId: dependency.publicationVersionId,
                    snapshotHash: dependency.snapshotHash
                },
                true
            )
            if (
                child.snapshotHash !== dependency.snapshotHash ||
                child.sourceGraph?.sourceId !== dependency.sourceId ||
                child.sourceGraph?.namespace !== dependency.namespace
            ) {
                throw stale()
            }
        }

        node.state = 'complete'
        return node
    }

    const root = await visit({ ...pin, sourceMetahubId }, false)
    if ([...nodesBySourceId.values()].some((node) => node.state !== 'complete')) throw graphInvalid()

    const sourceSnapshot = root.snapshot
    const forkSnapshot = JSON.parse(JSON.stringify(sourceSnapshot)) as PublicationSnapshot
    return {
        sourceMetahubId,
        sourceBranchId: root.sourceBranchId,
        publicationId: root.publicationId,
        publicationVersionId: root.publicationVersionId,
        publicationVersionNumber: root.publicationVersionNumber,
        snapshotHash: root.snapshotHash,
        snapshot: forkSnapshot,
        sourceGraph: root.sourceGraph
    }
}

export const isMetahubPublicationForkError = (error: unknown): error is MetahubPublicationForkError =>
    error instanceof MetahubPublicationForkError
