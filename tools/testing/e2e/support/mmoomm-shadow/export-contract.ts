import { validateSnapshotEnvelope } from '@universo-react/utils'
import { readCodenameText, readLocalizedContent } from '../mmoomm-app-export/shared'
import { paramsFor, type LocalizedText, type MmoommShadowPlan, type MmoommShadowPlanStep, type ShadowExportParams } from './types'

const stepByType = (plan: MmoommShadowPlan, type: MmoommShadowPlanStep['type']): MmoommShadowPlanStep => {
    const step = plan.steps.find((candidate) => candidate.type === type)
    if (!step) throw new Error(`Validated shadow plan is missing ${type}`)
    return step
}

const assertLocalizedSnapshotValue = (actual: unknown, expected: LocalizedText, label: string): void => {
    if (readLocalizedContent(actual, 'en') !== expected.en || readLocalizedContent(actual, 'ru') !== expected.ru) {
        throw new Error(`Shadow export ${label} differs from the product plan`)
    }
}

const assertPrimarySnapshotValue = (actual: unknown, expected: LocalizedText, label: string): void => {
    if (readLocalizedContent(actual, 'en') !== expected.en) throw new Error(`Shadow export ${label} differs from the product plan`)
}

/** Verifies that the exported Platformo envelope matches the authoritative product plan. */
export const assertPlanExport = (
    envelope: ReturnType<typeof validateSnapshotEnvelope>,
    params: ShadowExportParams,
    plan: MmoommShadowPlan
): void => {
    if (params.format !== 'platformo-shadow-export-v1' || params.snapshotOwner !== 'platformo') {
        throw new Error('Shadow export request is not owned by Platformo')
    }
    for (const key of params.include) {
        if (!Object.prototype.hasOwnProperty.call(envelope, key)) throw new Error(`Shadow export is missing planned ${key} content`)
    }
    if (envelope.kind !== 'metahub_snapshot_bundle' || envelope.snapshot.version !== 1) {
        throw new Error('Shadow export does not use the Platformo snapshot envelope contract')
    }
    const identity = paramsFor(stepByType(plan, 'createMetahub'), 'createMetahub')
    assertLocalizedSnapshotValue(envelope.metahub.name, identity.name, 'metahub name')
    assertLocalizedSnapshotValue(envelope.metahub.description, identity.description, 'metahub description')
    if (readCodenameText(envelope.metahub.codename) !== identity.codename)
        throw new Error('Shadow export metahub codename differs from plan')

    const snapshot = envelope.snapshot as Record<string, unknown>
    const packages = Array.isArray(snapshot.packages) ? (snapshot.packages as Array<Record<string, unknown>>) : []
    const plannedPackages = paramsFor(stepByType(plan, 'connectPackages'), 'connectPackages').packages
    if (packages.length !== plannedPackages.length) throw new Error('Shadow export package count differs from plan')
    for (const expected of plannedPackages) {
        const attached = packages.find((item) => item.packageName === expected.packageName)
        const source = attached?.source as { upstreamVersion?: unknown; runtimeTargets?: unknown } | undefined
        const targets = Array.isArray(source?.runtimeTargets) ? source.runtimeTargets : []
        if (
            !attached ||
            attached.version !== expected.version ||
            source?.upstreamVersion !== expected.upstreamVersion ||
            (expected.target === null ? targets.length !== 0 : targets.length !== 1 || targets[0] !== expected.target)
        ) {
            throw new Error(`Shadow export package ${expected.packageName} differs from plan`)
        }
    }

    const playcanvas = snapshot.playcanvasProjects as
        | {
              projects?: Array<{ id?: unknown; codename?: unknown; displayName?: unknown }>
              scenes?: Array<{ projectId?: unknown; codename?: unknown; displayName?: unknown }>
          }
        | undefined
    const exportedProjects = playcanvas?.projects ?? []
    const exportedScenes = playcanvas?.scenes ?? []
    const plannedProjects = paramsFor(stepByType(plan, 'createProject'), 'createProject').projects
    const plannedScenes = paramsFor(stepByType(plan, 'authorScene'), 'authorScene').scenes
    if (exportedProjects.length !== plannedProjects.length || exportedScenes.length !== plannedScenes.length) {
        throw new Error('Shadow export PlayCanvas project or scene count differs from plan')
    }
    for (const project of plannedProjects) {
        const exportedProject = exportedProjects.find((item) => readCodenameText(item.codename) === project.codename)
        if (!exportedProject || typeof exportedProject.id !== 'string') {
            throw new Error(`Shadow export is missing planned project ${project.codename}`)
        }
        assertLocalizedSnapshotValue(exportedProject.displayName, project.name, `project ${project.codename} name`)
        const scene = plannedScenes.find((candidate) => candidate.projectCodename === project.codename)!
        const exportedScene = exportedScenes.find(
            (item) => item.projectId === exportedProject.id && readCodenameText(item.codename) === scene.codename
        )
        if (!exportedScene) throw new Error(`Shadow export is missing planned scene ${project.codename}/${scene.codename}`)
        assertPrimarySnapshotValue(exportedScene.displayName, scene.name, `scene ${project.codename}/${scene.codename} name`)
    }
}
