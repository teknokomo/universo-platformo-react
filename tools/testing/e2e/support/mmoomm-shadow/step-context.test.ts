import type { PlayCanvasRuntimeManifest } from '@universo-react/types'
import { describe, expect, it } from 'vitest'
import { MmoommShadowStepContext } from './step-context'
import { createValidShadowPlanFixture } from './test-fixtures'

const manifest = { projectId: 'project-1', checksum: 'a'.repeat(64), scripts: [] } as unknown as PlayCanvasRuntimeManifest

const populatedContext = () => {
    const context = new MmoommShadowStepContext(createValidShadowPlanFixture(), 'run-1', 'a'.repeat(64))
    context.setMetahubId('metahub-1')
    context.setProjectId('mmoomm_authoring', 'project-1')
    context.setSceneId('mmoomm_authoring', 'space', 'scene-1')
    context.setScriptAsset('FlightControl', { id: 'script-1', scriptName: 'FlightControl' })
    context.setRuntimeModuleId('fixed-tick-flight-runtime', 'module-1')
    context.setOperationId('operation-1')
    context.setAsteroidId('asteroid-1')
    context.setManifest('mmoomm_authoring', manifest)
    context.setLayoutId('default', 'layout-1')
    context.setPublishedRuntime({ publicationId: 'publication-1', applicationId: 'application-1', connectorId: 'connector-1' })
    context.setRuntimeVerification(2, [{ name: 'desktop', width: 1440, height: 900 }])
    context.setArtifact({ snapshotPath: '/repo/snapshot.json', evidencePath: '/repo/evidence.json' })
    return context
}

describe('MMOOMM shadow step context', () => {
    it('carries every durable identity needed by later steps and export', () => {
        const result = populatedContext().toResult()
        expect(result).toMatchObject({
            metahubId: 'metahub-1',
            projectIds: { mmoomm_authoring: 'project-1' },
            sceneIds: { 'mmoomm_authoring/space': 'scene-1' },
            scriptAssetIds: { FlightControl: 'script-1' },
            runtimeModuleIds: { 'fixed-tick-flight-runtime': 'module-1' },
            operationId: 'operation-1',
            asteroidId: 'asteroid-1',
            layoutIds: { default: 'layout-1' },
            publicationId: 'publication-1',
            applicationId: 'application-1',
            connectorId: 'connector-1',
            scopedLayoutCount: 2
        })
        expect(result.manifests.mmoomm_authoring).toBe(manifest)
    })

    it('fails closed when a step requests an unresolved identity', () => {
        const context = new MmoommShadowStepContext(createValidShadowPlanFixture(), 'run-1', 'a'.repeat(64))
        expect(() => context.requireMetahubId()).toThrow(/durable non-empty identity/)
        expect(() => context.requireProjectId('missing')).toThrow(/Project missing/)
        expect(() => context.requireScene('missing', 'space')).toThrow(/has not been authored/)
        expect(() => context.requireScriptAsset('Missing')).toThrow(/no durable script asset id/)
        expect(() => context.toResult()).toThrow(/Metahub/)
    })

    it('rejects duplicate identities and cross-project scene ambiguity', () => {
        const context = populatedContext()
        expect(() => context.setProjectId('mmoomm_authoring', 'other')).toThrow(/registered twice/)
        expect(() => context.setScriptAsset('FlightControl', { id: 'other', scriptName: 'FlightControl' })).toThrow(/registered twice/)
        expect(() => context.setScriptAsset('Other', { id: 'other', scriptName: 'Wrong' })).toThrow(/identity mismatch/)
        context.setProjectId('visual_linkup_lab', 'project-2')
        context.setSceneId('visual_linkup_lab', 'lab', 'scene-2')
        expect(context.requireSingleScene('mmoomm_authoring').sceneId).toBe('scene-1')
        context.setSceneId('mmoomm_authoring', 'second', 'scene-3')
        expect(() => context.requireSingleScene('mmoomm_authoring')).toThrow(/exactly one/)
    })

    it('rejects unsafe run directory segments', () => {
        for (const runId of ['../escape', '/absolute', 'nested/run', '']) {
            expect(() => new MmoommShadowStepContext(createValidShadowPlanFixture(), runId, 'a'.repeat(64))).toThrow(/safe path segment/)
        }
    })
})
