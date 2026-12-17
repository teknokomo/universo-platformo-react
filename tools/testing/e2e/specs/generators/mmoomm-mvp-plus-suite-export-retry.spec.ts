import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from '../../fixtures/test'
import { createLoggedInApiContext, disposeApiContext } from '../../support/backend/api-session.mjs'
import {
    createSuiteRunArtifactWriter,
    loadSuiteRunArchiveArtifact,
    type SuiteRunEvidence,
    writeSuiteRunArtifactFile
} from '../../support/mmoomm-mvp-plus-suite/artifacts'
import { loadMmoommMvpPlusSuiteCatalog, mmoommSuiteArtifactRoot } from '../../support/mmoomm-mvp-plus-suite/productCatalog'
import { PlatformSuiteArchiveExportPort } from '../../support/mmoomm-mvp-plus-suite/suiteGenerator'

const SAFE_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

const requireSourceRunId = (): string => {
    const sourceRunId = process.env.MMOOMM_MVP_PLUS_SUITE_SOURCE_RUN_ID?.trim()
    if (!sourceRunId || !SAFE_RUN_ID.test(sourceRunId)) {
        throw new Error('MMOOMM_MVP_PLUS_SUITE_SOURCE_RUN_ID must identify an existing preserved source run')
    }
    return sourceRunId
}

const requireExportRunId = (): string => {
    const exportRunId = process.env.MMOOMM_MVP_PLUS_SUITE_EXPORT_RUN_ID?.trim()
    if (!exportRunId || !SAFE_RUN_ID.test(exportRunId)) {
        throw new Error('MMOOMM_MVP_PLUS_SUITE_EXPORT_RUN_ID must identify a new export artifact run')
    }
    return exportRunId
}

const readBlockedSourceEvidence = async (runId: string): Promise<SuiteRunEvidence> => {
    const artifactRoot = await fs.realpath(mmoommSuiteArtifactRoot())
    const runDirectory = path.resolve(artifactRoot, runId)
    if (path.dirname(runDirectory) !== artifactRoot) throw new Error('Suite source run must be inside the artifact root')

    const directoryStat = await fs.lstat(runDirectory)
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || (await fs.realpath(runDirectory)) !== runDirectory) {
        throw new Error('Suite source run must be a regular directory inside the artifact root')
    }

    const evidencePath = path.join(runDirectory, 'source-run.json')
    const evidenceStat = await fs.lstat(evidencePath)
    if (!evidenceStat.isFile() || evidenceStat.isSymbolicLink() || (await fs.realpath(evidencePath)) !== evidencePath) {
        throw new Error('Suite source evidence must be a regular file inside its run directory')
    }
    if (evidenceStat.size < 1 || evidenceStat.size > 8 * 1024 * 1024) {
        throw new Error('Suite source evidence has an invalid size')
    }

    const value: unknown = JSON.parse(await fs.readFile(evidencePath, 'utf8'))
    if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        (value as Record<string, unknown>).schemaVersion !== 1 ||
        (value as Record<string, unknown>).runId !== runId ||
        (value as Record<string, unknown>).status !== 'blocked'
    ) {
        throw new Error('Suite source evidence must describe the requested blocked run')
    }

    const evidence = value as SuiteRunEvidence
    if (
        evidence.suiteExport?.status !== 'blocked' ||
        evidence.suiteExport.errorCode !== 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE' ||
        evidence.applications.length < 20 ||
        new Set(evidence.applications.map(({ applicationId }) => applicationId)).size !== evidence.applications.length
    ) {
        throw new Error('Suite source evidence does not contain the expected export-only recovery state')
    }

    return evidence
}

test('@generator retries only the archive export for a preserved MMOOMM suite source run', async ({ runManifest }) => {
    test.setTimeout(180_000)
    const sourceRunId = requireSourceRunId()
    const exportRunId = requireExportRunId()
    if (sourceRunId === exportRunId) throw new Error('Suite export retry must use a distinct artifact run id')
    const evidence = await readBlockedSourceEvidence(sourceRunId)
    const product = await loadMmoommMvpPlusSuiteCatalog()
    expect(evidence.catalog).toMatchObject({
        catalogId: product.catalog.catalogId,
        catalogVersion: product.catalog.catalogVersion,
        sha256: product.catalogSha256,
        productPackage: product.catalog.productPackage,
        productVersion: product.productVersion,
        protocolVersion: product.protocolVersion,
        schemaFingerprint: product.schemaFingerprint,
        runtimeArtifactIntegrity: product.runtimeArtifactIntegrity
    })
    expect(evidence.applications).toHaveLength(product.catalog.applications.length)
    expect(evidence.sourceMetahubs).toHaveLength(product.catalog.sources.length)

    const api = await createLoggedInApiContext({ email: runManifest.testUser.email, password: runManifest.testUser.password })
    try {
        const writer = await createSuiteRunArtifactWriter(exportRunId)
        const exporter = new PlatformSuiteArchiveExportPort(api, (archive) => writer.writeArchive(archive))
        const exportResult = await exporter.exportApplications(evidence.applications.map(({ applicationId }) => applicationId))
        const updatedEvidence: SuiteRunEvidence = {
            ...evidence,
            runId: exportRunId,
            status: exportResult.status === 'exported' ? 'generated' : 'blocked',
            suiteExport: exportResult
        }
        await writer.writeEvidence(updatedEvidence)
        await writeSuiteRunArtifactFile(
            exportRunId,
            'export-retry-lineage.json',
            Buffer.from(`${JSON.stringify({ sourceRunId, sourceEvidenceRunId: evidence.runId, exportRunId }, null, 2)}\n`, 'utf8')
        )

        expect(exportResult.status, 'The preserved suite source should now export as a complete ZIP').toBe('exported')
        const archive = await loadSuiteRunArchiveArtifact(exportRunId)
        expect(archive.evidence.status).toBe('generated')
        expect(archive.evidence.applications).toHaveLength(product.catalog.applications.length)
        expect(archive.evidence.sourceMetahubs).toHaveLength(product.catalog.sources.length)
        console.info(
            '[mmoomm-suite-export-retry]',
            JSON.stringify({
                runId: sourceRunId,
                exportRunId,
                applicationCount: archive.evidence.applications.length,
                metahubCount: archive.evidence.sourceMetahubs.length,
                archivePath: archive.archivePath,
                sha256: archive.archiveSha256,
                byteLength: archive.archiveByteLength
            })
        )
    } finally {
        await disposeApiContext(api)
    }
})
