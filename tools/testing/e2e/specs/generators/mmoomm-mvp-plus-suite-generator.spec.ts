import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { artifactsDir, repoRoot } from '../../support/env/load-e2e-env.mjs'
import { expect, test } from '../../fixtures/test'
import {
    createLoggedInApiContext,
    disposeApiContext,
    getApplication,
    getConnector,
    getMetahub,
    listConnectors
} from '../../support/backend/api-session.mjs'
import { loadMmoommMvpPlusSuiteCatalog } from '../../support/mmoomm-mvp-plus-suite/productCatalog'
import { generateMmoommMvpPlusSuite } from '../../support/mmoomm-mvp-plus-suite/suiteGenerator'
import { buildExecutionRunId } from '../../support/runIdentity'
import { readMmoommShadowPlanArtifact, runMmoommShadowPlan } from '../../support/mmoomm-shadow'
import { applyBrowserPreferences } from '../../support/browser/preferences'
import { readLocalizedContent } from '../../support/mmoomm-app-export/shared'

test.use({ video: 'off' })

const requireGeneratedPlanPath = (): string => {
    const configuredPath = process.env.MMOOMM_SHADOW_PLAN_PATH?.trim()
    if (!configuredPath) {
        throw new Error('MMOOMM_SHADOW_PLAN_PATH must point to the product-generated plan under tools/testing/e2e/.artifacts')
    }
    const planPath = path.resolve(repoRoot, configuredPath)
    const relative = path.relative(artifactsDir, planPath)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error('MMOOMM product plan must be read from the ignored per-run E2E artifact area')
    }
    return planPath
}

const resolveSuiteRunId = (fallback: string): string => {
    const configured = process.env.MMOOMM_MVP_PLUS_SUITE_RUN_ID?.trim()
    if (!configured) return fallback
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(configured)) {
        throw new Error('MMOOMM_MVP_PLUS_SUITE_RUN_ID must be a safe artifact path segment')
    }
    return configured
}

test('@generator creates the product-driven 20+ MMOOMM application suite and exports its ZIP artifact', async ({
    page,
    runManifest
}, testInfo) => {
    test.setTimeout(3_600_000)
    let api: Awaited<ReturnType<typeof createLoggedInApiContext>> | undefined
    try {
        await applyBrowserPreferences(page, { language: 'en' })
        const product = await loadMmoommMvpPlusSuiteCatalog()
        const suiteRunId = resolveSuiteRunId(buildExecutionRunId(runManifest.runId, testInfo))
        const planPath = requireGeneratedPlanPath()
        const { bytes: planBytes, plan } = await readMmoommShadowPlanArtifact(planPath)
        const planSha256 = createHash('sha256').update(planBytes).digest('hex')

        api = await createLoggedInApiContext({ email: runManifest.testUser.email, password: runManifest.testUser.password })
        const shadowRuntime = await runMmoommShadowPlan({
            page,
            api,
            plan,
            planPath,
            planSha256,
            runId: runManifest.runId,
            testInfo
        })
        const generated = await generateMmoommMvpPlusSuite({
            api,
            runId: suiteRunId,
            product,
            shadowRuntime
        })

        expect(generated.evidence.applications).toHaveLength(product.catalog.applications.length)
        expect(generated.evidence.applications.length).toBeGreaterThanOrEqual(product.catalog.minimumApplicationCount)
        expect(new Set(generated.evidence.applications.map(({ applicationId }) => applicationId)).size).toBe(
            generated.evidence.applications.length
        )
        expect(generated.evidence.sourceMetahubs).toHaveLength(product.catalog.sources.length)

        for (const sourceMetahub of generated.evidence.sourceMetahubs) {
            const source = product.catalog.sources.find(({ key }) => key === sourceMetahub.key)
            expect(source, `catalog source ${sourceMetahub.key}`).toBeDefined()
            if (!source) throw new Error(`Missing product catalog source ${sourceMetahub.key}`)
            const persisted = await getMetahub(api, sourceMetahub.metahubId)
            expect(readLocalizedContent(persisted.name, 'en')).toBe(source.name.en)
            expect(readLocalizedContent(persisted.name, 'ru')).toBe(source.name.ru)
            expect(readLocalizedContent(persisted.description, 'en')).not.toMatch(/\bE2E\b/iu)
            expect(readLocalizedContent(persisted.description, 'ru')).not.toMatch(/\bE2E\b/iu)
        }

        for (const generatedApplication of generated.evidence.applications) {
            const role = product.catalog.applications.find(({ key }) => key === generatedApplication.key)
            expect(role, `catalog application ${generatedApplication.key}`).toBeDefined()
            if (!role) throw new Error(`Missing product catalog application ${generatedApplication.key}`)
            const persisted = await getApplication(api, generatedApplication.applicationId)
            const expectedName =
                role.key === 'mmoomm-full-window' ? { en: `${role.name.en} App`, ru: `Приложение ${role.name.ru}` } : role.name
            const persistedName = {
                en: readLocalizedContent(persisted.name, 'en'),
                ru: readLocalizedContent(persisted.name, 'ru')
            }
            expect(persistedName.en).toBe(expectedName.en)
            expect(persistedName.ru).toBe(expectedName.ru)
            expect(persistedName.en).not.toMatch(/\bE2E\b/iu)
            expect(persistedName.ru).not.toMatch(/\bE2E\b/iu)
            expect(readLocalizedContent(persisted.description, 'en')).not.toMatch(/\bE2E\b/iu)
            expect(readLocalizedContent(persisted.description, 'ru')).not.toMatch(/\bE2E\b/iu)

            const connectorList = (await listConnectors(api, generatedApplication.applicationId)) as {
                items?: Array<{ id?: unknown }>
            }
            for (const connectorSummary of connectorList.items ?? []) {
                if (typeof connectorSummary.id !== 'string') throw new Error(`Connector in ${role.key} has no id`)
                const connector = await getConnector(api, generatedApplication.applicationId, connectorSummary.id)
                for (const locale of ['en', 'ru'] as const) {
                    const connectorName = readLocalizedContent(connector.name, locale)
                    expect(connectorName, `${role.key} connector name (${locale})`).toBeTruthy()
                    expect(connectorName, `${role.key} connector name (${locale})`).not.toMatch(/^E2E\b/iu)
                }
            }
        }

        const applicationRoles = new Map<string, (typeof product.catalog.applications)[number]>(
            product.catalog.applications.map((role) => [role.key, role] as const)
        )
        const sourceByKey = new Map<string, (typeof product.catalog.sources)[number]>(
            product.catalog.sources.map((source) => [source.key, source] as const)
        )
        const expectedComposedSourceKeys = (roleKey: string): string[] => {
            const keys: string[] = []
            const visitedRoles = new Set<string>()
            const visitedSources = new Set<string>()
            const addSource = (sourceKey: string) => {
                if (!visitedSources.has(sourceKey)) {
                    visitedSources.add(sourceKey)
                    keys.push(sourceKey)
                }
            }
            const visitRole = (currentRoleKey: string) => {
                if (visitedRoles.has(currentRoleKey)) return
                visitedRoles.add(currentRoleKey)
                const role = applicationRoles.get(currentRoleKey)
                expect(role, `catalog application role ${currentRoleKey} must exist`).toBeDefined()
                role?.sourceKeys.forEach(addSource)
                for (const requiredLink of role?.requiredLinks ?? []) {
                    addSource(requiredLink.sourceKey)
                    visitRole(requiredLink.targetApplicationKey)
                }
            }
            visitRole(roleKey)
            return keys
        }

        const expectedMetahubLinkCount = product.catalog.applications.reduce(
            (count, role) => count + expectedComposedSourceKeys(role.key).length,
            0
        )
        expect(generated.evidence.sourceMetahubLinks).toHaveLength(expectedMetahubLinkCount)
        for (const role of product.catalog.applications) {
            const expectedSourceKeys = expectedComposedSourceKeys(role.key)
            const expectedPublicationIds = expectedSourceKeys.map((sourceKey) => {
                const source = generated.evidence.sourceMetahubs.find(({ key }) => key === sourceKey)
                expect(source, `metahub evidence for source ${sourceKey}`).toBeDefined()
                if (!source) throw new Error(`Missing metahub evidence for source ${sourceKey}`)
                return source.publicationId
            })
            const expectedDeclaredPublicationIds = role.sourceKeys.map((sourceKey) => {
                const source = generated.evidence.sourceMetahubs.find(({ key }) => key === sourceKey)
                if (!source) throw new Error(`Missing declared metahub evidence for source ${sourceKey}`)
                return source.publicationId
            })
            const application = generated.evidence.applications.find(({ key }) => key === role.key)
            const links = generated.evidence.sourceMetahubLinks.filter(({ applicationKey }) => applicationKey === role.key)
            expect(application, `generated application ${role.key}`).toBeDefined()
            expect(application?.declaredSourceMetahubKeys).toEqual(role.sourceKeys)
            expect(application?.declaredSourcePublicationIds).toEqual(expectedDeclaredPublicationIds)
            expect(application?.sourceMetahubKeys).toEqual(expectedSourceKeys)
            expect(application?.sourcePublicationIds).toEqual(expectedPublicationIds)
            expect(links.map(({ sourceKey }) => sourceKey)).toEqual(expectedSourceKeys)
            expect(links.every(({ status }) => status === 'linked')).toBe(true)
            expect(links.map(({ sourceIdentity }) => sourceIdentity)).toEqual(
                expectedSourceKeys.map((sourceKey) => sourceByKey.get(sourceKey)?.sourceIdentity)
            )
            expect(
                links.every(({ connectorId, publicationLinkId, publicationId }) =>
                    Boolean(connectorId && publicationLinkId && publicationId)
                )
            ).toBe(true)
            expect(new Set(links.map(({ connectorId }) => connectorId)).size).toBe(expectedSourceKeys.length)
            expect(new Set(links.map(({ publicationLinkId }) => publicationLinkId)).size).toBe(expectedSourceKeys.length)
            expect(links.map(({ publicationId }) => publicationId)).toEqual(expectedPublicationIds)
            expect(links.map(({ sourceKind }) => sourceKind)).toEqual(
                expectedSourceKeys.map((sourceKey) => (role.sourceKeys.includes(sourceKey) ? 'direct' : 'transitive'))
            )
        }

        const fullWindowApp = generated.evidence.applications.find(({ key }) => key === 'mmoomm-full-window')
        const ringoProviderApp = generated.evidence.applications.find(({ key }) => key === 'ringo-standalone')
        const ringoProviderRole = applicationRoles.get('ringo-standalone')
        expect(fullWindowApp).toMatchObject({ renderer: 'playcanvas-full-window', templateKey: 'playcanvas' })
        expect(fullWindowApp?.declaredSourceMetahubKeys).toContain('ringo-provider')
        expect(fullWindowApp?.sourceMetahubKeys).toContain('mmoomm-runtime')
        expect(ringoProviderRole).toBeDefined()
        expect(ringoProviderApp).toMatchObject({
            renderer: ringoProviderRole?.renderer,
            templateKey: ringoProviderRole?.templateKey
        })

        const consumerLinks = generated.evidence.sourceLinks.filter(
            ({ consumerApplicationKey }) => consumerApplicationKey === 'mmoomm-full-window'
        )
        expect(consumerLinks).toHaveLength(1)
        expect(consumerLinks[0]).toMatchObject({
            providerApplicationKey: 'ringo-standalone',
            sourceKey: 'ringo-provider',
            status: 'linked',
            capability: 'messaging.conversations',
            contractVersion: '2'
        })
        const ringoMetahubLink = generated.evidence.sourceMetahubLinks.find(
            ({ applicationKey, sourceKey }) => applicationKey === 'mmoomm-full-window' && sourceKey === 'ringo-provider'
        )
        expect(ringoMetahubLink).toMatchObject({ sourceKind: 'direct', status: 'linked' })
        if (generated.exportResult.status !== 'exported') {
            throw new Error(
                `Required suite archive export failed with ${generated.exportResult.errorCode} (${generated.exportResult.httpStatus})`
            )
        }
        const exportedArchivePath = path.resolve(generated.exportResult.file)
        expect(path.dirname(exportedArchivePath)).toBe(generated.artifactDirectory)
        expect(path.basename(exportedArchivePath)).toBe('suite-export.zip')
        const archiveBytes = await fs.readFile(exportedArchivePath)
        expect(generated.evidence.suiteExport).toEqual(generated.exportResult)
        expect(generated.evidence.status).toBe('generated')
        expect(generated.exportResult.byteLength).toBeGreaterThan(0)
        expect(archiveBytes.byteLength).toBe(generated.exportResult.byteLength)
        expect(generated.exportResult.sha256).toMatch(/^[a-f0-9]{64}$/u)
        expect(createHash('sha256').update(archiveBytes).digest('hex')).toBe(generated.exportResult.sha256)
    } finally {
        if (api) await disposeApiContext(api)
    }
})
