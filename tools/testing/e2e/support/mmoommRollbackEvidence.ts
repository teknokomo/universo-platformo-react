import fs from 'node:fs'
import { listEntityInstances, listRecords } from './backend/api-session.mjs'
import type { ApiContext } from './mmoomm-app-export/shared'

type EntityIdentity = { id?: unknown; codename?: unknown }
type RecordIdentity = { id?: unknown }

const readCodename = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (!value || typeof value !== 'object') return ''
    const localized = value as { _primary?: string; locales?: Record<string, { content?: string }> }
    const primary = localized._primary ? localized.locales?.[localized._primary]?.content : undefined
    return primary ?? Object.values(localized.locales ?? {}).find((entry) => entry.content)?.content ?? ''
}

/** Captures seeded row identities that must survive runtime verification unchanged. */
export const captureMmoommRollbackRows = async (api: ApiContext, metahubId: string): Promise<string[]> => {
    const entitiesPayload = (await listEntityInstances(api, metahubId, { kind: 'object', limit: 200, offset: 0 })) as {
        items?: EntityIdentity[]
    }
    const entities = (entitiesPayload.items ?? []).filter((entity) => ['Asteroid', 'Nomenclature'].includes(readCodename(entity.codename)))
    const rowIds: string[] = []
    for (const entity of entities) {
        if (typeof entity.id !== 'string') throw new Error('MMOOMM rollback sentinel entity is missing an id')
        const recordsPayload = (await listRecords(api, metahubId, entity.id, { limit: 1000, offset: 0 })) as {
            items?: RecordIdentity[]
        }
        for (const record of recordsPayload.items ?? []) {
            if (typeof record.id !== 'string') throw new Error('MMOOMM rollback sentinel row is missing an id')
            rowIds.push(record.id)
        }
    }
    const unique = [...new Set(rowIds)].sort()
    if (unique.length === 0) throw new Error('MMOOMM rollback proof did not find seeded row sentinels')
    return unique
}

export const writeMmoommRollbackEvidence = (input: {
    beforeRows: string[]
    afterRows: string[]
    metahubId: string
    applicationId: string
}): void => {
    const evidencePath = process.env.MMOOMM_ROLLBACK_EVIDENCE_PATH?.trim()
    const contextPath = process.env.MMOOMM_ROLLBACK_CONTEXT_PATH?.trim()
    const fixtureSha256 = process.env.MMOOMM_ROLLBACK_FIXTURE_SHA256?.trim()
    if (!evidencePath || !contextPath || !fixtureSha256) {
        throw new Error('MMOOMM rollback evidence environment is incomplete')
    }
    const context = JSON.parse(fs.readFileSync(contextPath, 'utf8')) as { sourceFingerprints?: unknown }
    if (!context.sourceFingerprints) throw new Error('MMOOMM rollback context is missing source fingerprints')
    if (JSON.stringify([...input.beforeRows].sort()) !== JSON.stringify([...input.afterRows].sort())) {
        throw new Error('MMOOMM rollback row sentinels changed during runtime verification')
    }
    const evidence = {
        schemaVersion: 1,
        status: 'passed',
        fixtureSha256,
        sourceFingerprints: context.sourceFingerprints,
        dataSentinels: {
            rows: { before: [...input.beforeRows].sort(), after: [...input.afterRows].sort() },
            metahubs: { before: [input.metahubId], after: [input.metahubId] },
            applications: { before: [input.applicationId], after: [input.applicationId] }
        }
    }
    fs.writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
}
