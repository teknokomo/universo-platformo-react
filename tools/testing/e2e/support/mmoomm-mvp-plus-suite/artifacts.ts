import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { repoRoot } from '../env/load-e2e-env.mjs'
import { mmoommSuiteArtifactRoot } from './productCatalog'

const SAFE_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
const SAFE_ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
const SHA256_PATTERN = /^[a-f0-9]{64}$/u
const MAX_SUITE_ARCHIVE_ARTIFACT_BYTES = 512 * 1024 * 1024
const MAX_SUITE_EVIDENCE_BYTES = 8 * 1024 * 1024

export type SuiteRunEvidence = {
    schemaVersion: 1
    runId: string
    status: 'authoring' | 'generated' | 'blocked'
    catalog: {
        catalogId: string
        catalogVersion: string
        sha256: string
        productPackage: string
        productVersion: string
        protocolVersion: string
        schemaFingerprint: string
        runtimeArtifactIntegrity: string
    }
    sourceMetahubs: Array<{
        key: string
        productId: string
        sourceIdentity: string
        metahubId: string
        publicationId: string
        templateCodename: string
    }>
    applications: Array<{
        key: string
        role: string
        productId: string
        sourceIdentity: string
        applicationId: string
        declaredSourceMetahubKeys: string[]
        declaredSourcePublicationIds: string[]
        sourceMetahubKeys: string[]
        sourcePublicationIds: string[]
        renderer: string
        templateKey: string
    }>
    sourceLinks: Array<{
        consumerApplicationKey: string
        providerApplicationKey: string
        sourceKey: string
        status: 'linked' | 'blocked'
        capability?: string
        contractVersion?: string
        errorCode?: string
        httpStatus?: number
    }>
    sourceMetahubLinks: Array<{
        applicationKey: string
        sourceKey: string
        sourceKind: 'direct' | 'transitive'
        sourceIdentity: string
        publicationId: string
        connectorId?: string
        publicationLinkId?: string
        status: 'linked' | 'blocked'
        errorCode?: string
        httpStatus?: number
    }>
    suiteExport?:
        | { status: 'exported'; file: string; sha256: string; byteLength: number }
        | { status: 'blocked'; errorCode: string; httpStatus: number }
}

export type SuiteRunArtifactWriter = {
    directory: string
    evidencePath: string
    writeEvidence: (evidence: SuiteRunEvidence) => Promise<void>
    writeArchive: (archive: Uint8Array) => Promise<string>
}

export type SuiteRunArchiveArtifact = {
    directory: string
    archivePath: string
    archiveSha256: string
    archiveByteLength: number
    evidence: SuiteRunEvidence
}

const assertRunId = (runId: string): void => {
    if (!SAFE_RUN_ID.test(runId)) throw new Error('MMOOMM suite run id must be a safe path segment')
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const resolveSuiteArtifactRoot = async (create: boolean): Promise<string> => {
    const configuredArtifactRoot = mmoommSuiteArtifactRoot()
    const configuredRepositoryRoot = path.resolve(repoRoot)
    const repositoryRoot = await fs.realpath(configuredRepositoryRoot)
    const expectedConfiguredRoot = path.resolve(configuredRepositoryRoot, 'tools/testing/e2e/.artifacts/mmoomm-mvp-plus-suite')
    if (configuredArtifactRoot !== expectedConfiguredRoot) {
        throw new Error('MMOOMM suite artifacts must use the ignored per-run E2E artifact directory')
    }
    const expectedArtifactRoot = path.resolve(repositoryRoot, 'tools/testing/e2e/.artifacts/mmoomm-mvp-plus-suite')
    if (create) await fs.mkdir(configuredArtifactRoot, { recursive: true })
    const artifactRoot = await fs.realpath(configuredArtifactRoot)
    if (artifactRoot !== expectedArtifactRoot) {
        throw new Error('MMOOMM suite artifact root must not resolve through a filesystem link')
    }
    return artifactRoot
}

const resolveSuiteRunDirectory = async (runId: string, create: boolean): Promise<string> => {
    assertRunId(runId)
    const artifactRoot = await resolveSuiteArtifactRoot(create)
    const directory = path.resolve(artifactRoot, runId)
    const relativeDirectory = path.relative(artifactRoot, directory)
    if (!relativeDirectory || relativeDirectory.startsWith('..') || path.isAbsolute(relativeDirectory)) {
        throw new Error('MMOOMM suite run artifacts must stay inside the ignored E2E artifact root')
    }
    if (create) await fs.mkdir(directory)
    const resolvedDirectory = await fs.realpath(directory)
    const relativeResolvedDirectory = path.relative(artifactRoot, resolvedDirectory)
    if (
        !relativeResolvedDirectory ||
        relativeResolvedDirectory.startsWith('..') ||
        path.isAbsolute(relativeResolvedDirectory) ||
        resolvedDirectory !== directory
    ) {
        throw new Error('MMOOMM suite run artifact directory must not escape through a filesystem link')
    }
    return resolvedDirectory
}

const writeAtomically = async (targetPath: string, contents: string | Uint8Array): Promise<void> => {
    const temporaryPath = `${targetPath}.${randomUUID()}.tmp`
    try {
        await fs.writeFile(temporaryPath, contents, { flag: 'wx' })
        await fs.rename(temporaryPath, targetPath)
    } catch (error) {
        await fs.rm(temporaryPath, { force: true }).catch(() => undefined)
        throw error
    }
}

const writeAtomicallyWithoutReplacement = async (targetPath: string, contents: Uint8Array): Promise<void> => {
    const temporaryPath = `${targetPath}.${randomUUID()}.tmp`
    try {
        await fs.writeFile(temporaryPath, contents, { flag: 'wx' })
        await fs.link(temporaryPath, targetPath)
    } catch (error) {
        await fs.rm(temporaryPath, { force: true }).catch(() => undefined)
        throw error
    }
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined)
}

export const createSuiteRunArtifactWriter = async (runId: string): Promise<SuiteRunArtifactWriter> => {
    const directory = await resolveSuiteRunDirectory(runId, true)
    const evidencePath = path.join(directory, 'source-run.json')
    return {
        directory,
        evidencePath,
        writeEvidence: async (evidence) => {
            if (evidence.runId !== runId) throw new Error('Suite evidence run id does not match its artifact directory')
            await writeAtomically(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
        },
        writeArchive: async (archive) => {
            const archivePath = path.join(directory, 'suite-export.zip')
            await writeAtomicallyWithoutReplacement(archivePath, archive)
            return archivePath
        }
    }
}

export const loadSuiteRunArchiveArtifact = async (runId: string): Promise<SuiteRunArchiveArtifact> => {
    const directory = await resolveSuiteRunDirectory(runId, false)
    const evidencePath = path.join(directory, 'source-run.json')
    const archivePath = path.join(directory, 'suite-export.zip')
    for (const filePath of [evidencePath, archivePath]) {
        const fileStat = await fs.lstat(filePath)
        if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
            throw new Error('MMOOMM suite source-run files must be regular files, not links')
        }
        if ((await fs.realpath(filePath)) !== filePath) {
            throw new Error('MMOOMM suite source-run files must not resolve through filesystem links')
        }
    }

    const evidenceStat = await fs.stat(evidencePath)
    if (evidenceStat.size < 1 || evidenceStat.size > MAX_SUITE_EVIDENCE_BYTES) {
        throw new Error('MMOOMM suite source-run evidence has an invalid size')
    }
    const evidenceValue: unknown = JSON.parse(await fs.readFile(evidencePath, 'utf8'))
    if (
        !isRecord(evidenceValue) ||
        evidenceValue.schemaVersion !== 1 ||
        evidenceValue.runId !== runId ||
        evidenceValue.status !== 'generated'
    ) {
        throw new Error('MMOOMM suite source-run evidence is incomplete or belongs to a different run')
    }
    const rawExport = evidenceValue.suiteExport
    const rawCatalog = evidenceValue.catalog
    const rawApplications = evidenceValue.applications
    const rawSources = evidenceValue.sourceMetahubs
    const rawSourceLinks = evidenceValue.sourceLinks
    const rawSourceMetahubLinks = evidenceValue.sourceMetahubLinks
    if (
        !isRecord(rawExport) ||
        rawExport.status !== 'exported' ||
        rawExport.file !== archivePath ||
        typeof rawExport.sha256 !== 'string' ||
        !SHA256_PATTERN.test(rawExport.sha256) ||
        !Number.isSafeInteger(rawExport.byteLength) ||
        (rawExport.byteLength as number) < 1 ||
        !isRecord(rawCatalog) ||
        typeof rawCatalog.catalogId !== 'string' ||
        typeof rawCatalog.catalogVersion !== 'string' ||
        typeof rawCatalog.sha256 !== 'string' ||
        !SHA256_PATTERN.test(rawCatalog.sha256) ||
        typeof rawCatalog.productPackage !== 'string' ||
        typeof rawCatalog.productVersion !== 'string' ||
        typeof rawCatalog.protocolVersion !== 'string' ||
        typeof rawCatalog.schemaFingerprint !== 'string' ||
        typeof rawCatalog.runtimeArtifactIntegrity !== 'string' ||
        !Array.isArray(rawApplications) ||
        rawApplications.length < 20 ||
        !rawApplications.every(
            (application) =>
                isRecord(application) &&
                typeof application.key === 'string' &&
                typeof application.applicationId === 'string' &&
                typeof application.renderer === 'string' &&
                typeof application.templateKey === 'string'
        ) ||
        !Array.isArray(rawSources) ||
        rawSources.length < 1 ||
        !rawSources.every(
            (source) =>
                isRecord(source) &&
                typeof source.key === 'string' &&
                typeof source.metahubId === 'string' &&
                typeof source.publicationId === 'string'
        ) ||
        !Array.isArray(rawSourceLinks) ||
        !rawSourceLinks.every(
            (link) =>
                isRecord(link) &&
                typeof link.consumerApplicationKey === 'string' &&
                typeof link.providerApplicationKey === 'string' &&
                typeof link.status === 'string'
        ) ||
        !Array.isArray(rawSourceMetahubLinks) ||
        !rawSourceMetahubLinks.every(
            (link) => isRecord(link) && typeof link.applicationKey === 'string' && typeof link.sourceKey === 'string'
        )
    ) {
        throw new Error('MMOOMM suite source-run evidence does not describe a complete ZIP export')
    }

    const archiveStat = await fs.stat(archivePath)
    if (archiveStat.size < 1 || archiveStat.size > MAX_SUITE_ARCHIVE_ARTIFACT_BYTES || archiveStat.size !== rawExport.byteLength) {
        throw new Error('MMOOMM suite ZIP size does not match its source-run evidence')
    }
    const archiveDigest = createHash('sha256')
    for await (const chunk of createReadStream(archivePath)) archiveDigest.update(chunk)
    const archiveSha256 = archiveDigest.digest('hex')
    if (archiveSha256 !== rawExport.sha256) {
        throw new Error('MMOOMM suite ZIP SHA-256 does not match its source-run evidence')
    }

    return {
        directory,
        archivePath,
        archiveSha256,
        archiveByteLength: archiveStat.size,
        evidence: evidenceValue as unknown as SuiteRunEvidence
    }
}

export const writeSuiteRunArtifactFile = async (runId: string, fileName: string, contents: Uint8Array): Promise<string> => {
    if (
        !SAFE_ARTIFACT_NAME.test(fileName) ||
        fileName.includes('..') ||
        fileName === 'suite-export.zip' ||
        fileName === 'source-run.json'
    ) {
        throw new Error('MMOOMM suite evidence filename is invalid or reserved')
    }
    const directory = await resolveSuiteRunDirectory(runId, false)
    const filePath = path.join(directory, fileName)
    await writeAtomicallyWithoutReplacement(filePath, contents)
    return filePath
}
