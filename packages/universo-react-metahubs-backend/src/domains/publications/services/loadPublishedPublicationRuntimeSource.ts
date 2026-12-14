import type {
    LoadPublishedPublicationRuntimeSource,
    LoadSuiteArchiveMetahubAuthoringSnapshot,
    PublishedApplicationSnapshot
} from '@universo-react/applications-backend'
import { findBranchByIdAndMetahub, findMetahubById, findPublicationById, findPublicationVersionById } from '../../../persistence'
import { ensureMetahubAccess } from '../../shared/guards'
import { MetahubSchemaService } from '../../metahubs/services/MetahubSchemaService'
import { MetahubObjectsService } from '../../metahubs/services/MetahubObjectsService'
import { MetahubComponentsService } from '../../metahubs/services/MetahubComponentsService'
import { PlayCanvasProjectSnapshotService } from '../../playcanvas-projects/services/PlayCanvasProjectSnapshotService'
import { enrichDefinitionsWithValueGroupFixedValues } from '../../shared/valueGroupFixedValueRefs'
import { SnapshotSerializer, type MetahubSnapshot } from './SnapshotSerializer'
import { validateMarketingSnapshotLayouts, validateSnapshotLayoutIdentities } from './marketingSnapshotValidation'
import { validateSnapshotWidgetPlacements } from '../../shared/snapshotLayouts'

export const loadPublishedPublicationRuntimeSource: LoadPublishedPublicationRuntimeSource = async (
    executor,
    publicationId,
    publicationVersionId,
    userId
) => {
    const publication = await findPublicationById(executor, publicationId)
    if (!publication) {
        return null
    }

    if (userId) {
        try {
            await ensureMetahubAccess(executor, userId, publication.metahubId)
        } catch (error) {
            const accessError = error as { status?: number; statusCode?: number }
            if (accessError.statusCode === 403 || accessError.status === 403) {
                return null
            }
            throw error
        }
    }

    const selectedVersionId = publicationVersionId ?? publication.activeVersionId
    if (!selectedVersionId) return null
    const selectedVersion = await findPublicationVersionById(executor, selectedVersionId)
    if (!selectedVersion || selectedVersion.publicationId !== publication.id) {
        return null
    }

    const snapshot = selectedVersion.snapshotJson as unknown as MetahubSnapshot
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.entities || typeof snapshot.entities !== 'object') {
        return null
    }
    validateSnapshotLayoutIdentities(snapshot)
    validateSnapshotWidgetPlacements(snapshot)
    validateMarketingSnapshotLayouts(snapshot)

    const schemaService = new MetahubSchemaService(executor)
    const objectsService = new MetahubObjectsService(executor, schemaService)
    const componentsService = new MetahubComponentsService(executor, schemaService)
    const serializer = new SnapshotSerializer(objectsService, componentsService)
    const runtimeSnapshot = SnapshotSerializer.materializeSharedEntitiesForRuntime(snapshot)
    const rawObjectDefs = serializer.deserializeSnapshot(runtimeSnapshot)

    return {
        publicationId: publication.id,
        publicationVersionId: selectedVersion.id,
        publicationVersionNumber: selectedVersion.versionNumber,
        snapshotHash: serializer.calculateHash(runtimeSnapshot as MetahubSnapshot),
        snapshot: runtimeSnapshot as unknown as PublishedApplicationSnapshot,
        entities: enrichDefinitionsWithValueGroupFixedValues(rawObjectDefs, runtimeSnapshot),
        publicationSnapshot: snapshot as unknown as Record<string, unknown>
    }
}

export const loadSuiteArchiveMetahubAuthoringSnapshot: LoadSuiteArchiveMetahubAuthoringSnapshot = async (executor, metahubId, userId) => {
    try {
        await ensureMetahubAccess(executor, userId, metahubId, 'manageMetahub')
    } catch (error) {
        const accessError = error as { status?: number; statusCode?: number }
        if ([403, 404].includes(accessError.statusCode ?? accessError.status ?? 0)) return null
        throw error
    }

    const metahub = await findMetahubById(executor, metahubId)
    if (!metahub || !metahub.defaultBranchId) return null
    const branch = await findBranchByIdAndMetahub(executor, metahub.defaultBranchId, metahubId)
    if (!branch?.schemaName) return null

    const schemaService = new MetahubSchemaService(executor, branch.id)
    const playCanvasProjectSnapshotService = new PlayCanvasProjectSnapshotService(executor, schemaService)
    return (
        (await playCanvasProjectSnapshotService.exportSnapshotFromSchema(metahubId, branch.schemaName, {
            includeRuntimeManifests: false
        })) ?? null
    )
}
