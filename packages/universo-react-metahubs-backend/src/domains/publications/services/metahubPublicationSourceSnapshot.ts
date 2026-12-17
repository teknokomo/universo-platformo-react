import type { DbExecutor } from '../../../utils'
import { z } from 'zod'
import { uuidV7Schema } from '@universo-react/types'
import {
    findMetahubById,
    findPublicationById,
    findPublicationVersionById,
    listMetahubSourceDependencies,
    lockMetahubSourceGraph
} from '../../../persistence'
import { getCodenamePrimary } from '@universo-react/utils'
import { ensureMetahubAccess } from '../../shared/guards'
import type { MetahubPublicationSourceSnapshot, MetahubSnapshot } from './SnapshotSerializer'

const SOURCE_NAMESPACE_PREFIX = 'metahub.'
const namespaceSchema = z
    .string()
    .min(1)
    .max(96)
    .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u)

export const metahubPublicationSourceSnapshotSchema = z
    .object({
        schemaVersion: z.literal(1),
        sourceId: uuidV7Schema,
        namespace: namespaceSchema,
        owner: z.object({ kind: z.literal('user'), id: z.string().uuid() }).strict(),
        dependencies: z
            .array(
                z
                    .object({
                        sourceId: uuidV7Schema,
                        namespace: namespaceSchema,
                        sourceMetahubId: uuidV7Schema,
                        publicationId: uuidV7Schema,
                        publicationVersionId: uuidV7Schema,
                        snapshotHash: z.string().regex(/^[a-f0-9]{64}$/u),
                        required: z.boolean()
                    })
                    .strict()
            )
            .max(1_000)
    })
    .strict()
    .superRefine((source, context) => {
        const sourceIds = new Set<string>()
        const namespaces = new Set<string>()
        source.dependencies.forEach((dependency, index) => {
            if (sourceIds.has(dependency.sourceId)) {
                context.addIssue({ code: 'custom', path: ['dependencies', index, 'sourceId'], message: 'Source IDs must be unique' })
            }
            if (namespaces.has(dependency.namespace)) {
                context.addIssue({
                    code: 'custom',
                    path: ['dependencies', index, 'namespace'],
                    message: 'Source namespaces must be unique'
                })
            }
            sourceIds.add(dependency.sourceId)
            namespaces.add(dependency.namespace)
        })
    })

const namespaceFromCodename = (codename: unknown, metahubId: string): string => {
    const candidate = typeof codename === 'string' ? codename : ''
    const normalized = candidate
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '.')
        .replace(/^\.+|\.+$/gu, '')
        .slice(0, 78)
    const identity = normalized || metahubId.replace(/-/gu, '').slice(0, 24)
    return `${SOURCE_NAMESPACE_PREFIX}${identity}`
}

/**
 * Captures the exact source edges under the shared graph lock so a publication
 * cannot race a concurrent dependency edit and silently publish a stale lock.
 */
export async function captureMetahubPublicationSourceSnapshot(
    executor: DbExecutor,
    metahubId: string,
    userId: string,
    snapshot: MetahubSnapshot
): Promise<MetahubSnapshot> {
    await lockMetahubSourceGraph(executor)

    const metahub = await findMetahubById(executor, metahubId)
    const ownerId = metahub?._appOwnerId ?? metahub?._uplCreatedBy
    if (!metahub || !ownerId) throw new Error('METAHUB_SOURCE_OWNER_UNAVAILABLE')

    const dependencies = await listMetahubSourceDependencies(executor, metahubId)
    const dependencySnapshots: MetahubPublicationSourceSnapshot['dependencies'] = []

    for (const dependency of dependencies) {
        const [publication, version, sourceMetahub] = await Promise.all([
            findPublicationById(executor, dependency.publicationId),
            findPublicationVersionById(executor, dependency.publicationVersionId),
            findMetahubById(executor, dependency.sourceMetahubId)
        ])
        if (
            !publication ||
            publication.metahubId !== dependency.sourceMetahubId ||
            !version ||
            version.publicationId !== publication.id ||
            !sourceMetahub ||
            version.snapshotHash !== dependency.snapshotHash
        ) {
            throw new Error('METAHUB_SOURCE_DEPENDENCY_UNAVAILABLE')
        }
        await ensureMetahubAccess(executor, userId, dependency.sourceMetahubId)

        dependencySnapshots.push({
            sourceId: dependency.sourceMetahubId,
            namespace: dependency.namespace,
            sourceMetahubId: dependency.sourceMetahubId,
            publicationId: publication.id,
            publicationVersionId: version.id,
            snapshotHash: version.snapshotHash,
            required: dependency.isRequired
        })
    }

    dependencySnapshots.sort((left, right) =>
        left.namespace < right.namespace ? -1 : left.namespace > right.namespace ? 1 : left.sourceId < right.sourceId ? -1 : 1
    )

    const sourceGraph = metahubPublicationSourceSnapshotSchema.parse({
        schemaVersion: 1,
        sourceId: metahub.id,
        namespace: namespaceFromCodename(getCodenamePrimary(metahub.codename), metahub.id),
        owner: { kind: 'user', id: ownerId },
        dependencies: dependencySnapshots
    })

    return { ...snapshot, sourceGraph }
}
