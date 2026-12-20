import { createHash } from 'node:crypto'
import {
    createApplicationLayout,
    createMetahub,
    createPublication,
    createPublicationLinkedApplication,
    listApplicationLayouts,
    listConnectorPublicationLinks,
    listConnectors,
    updateApplicationLayout,
    syncApplicationSchema
} from '../backend/api-session.mjs'
import { recordCreatedApplication, recordCreatedMetahub, recordCreatedPublication } from '../backend/run-manifest.mjs'
import { createCodenameVLC } from '@universo-react/utils'
import { apiGet, apiSend } from '../mmoomm-app-export/shared'
import type { ApiContext } from '../mmoomm-app-export/shared'
import { createSuiteRunArtifactWriter, type SuiteRunEvidence } from './artifacts'
import type { LoadedProductCatalog, ProductSuiteCatalog } from './productCatalog'

type ShadowRuntime = {
    metahubId: string
    publicationId: string
    applicationId: string
    connectorId: string
}

type SourceRuntime = {
    metahubId: string
    publicationId: string
    templateCodename: string
}

type CreatedApplication = {
    key: string
    role: string
    productId: string
    sourceIdentity: string
    applicationId: string
    connectorId: string
    declaredSourceMetahubKeys: string[]
    declaredSourcePublicationIds: string[]
    sourceMetahubKeys: string[]
    sourcePublicationIds: string[]
    renderer: string
    templateKey: string
}

export type SuiteArchiveExportResult =
    | { status: 'exported'; file: string; sha256: string; byteLength: number }
    | { status: 'blocked'; errorCode: string; httpStatus: number }

export type SuiteArchiveExportOptions = {
    readonly mode: 'configuration+selected-runtime-data'
    readonly selectedDataCategories: readonly ['application-records']
}

export interface SuiteArchiveExportPort {
    exportApplications(applicationIds: readonly string[], options?: SuiteArchiveExportOptions): Promise<SuiteArchiveExportResult>
}

export class PlatformSuiteArchiveExportPort implements SuiteArchiveExportPort {
    public constructor(private readonly api: ApiContext, private readonly writeArchive: (archive: Uint8Array) => Promise<string>) {}

    public async exportApplications(
        applicationIds: readonly string[],
        options?: SuiteArchiveExportOptions
    ): Promise<SuiteArchiveExportResult> {
        if (applicationIds.length < 20 || new Set(applicationIds).size !== applicationIds.length) {
            throw new Error('Suite archive export requires at least 20 distinct application ids')
        }
        const response = await apiSend(this.api, 'POST', '/api/v1/applications/suite-archive/export', {
            applicationIds: [...applicationIds],
            ...(options
                ? {
                      mode: options.mode,
                      selectedDataCategories: [...options.selectedDataCategories]
                  }
                : {})
        })
        if (!response.ok) {
            const body = (await response.json().catch(() => null)) as { error?: unknown } | null
            const errorCode =
                typeof body?.error === 'string' && /^[A-Z0-9_]+$/u.test(body.error) ? body.error : 'SUITE_EXPORT_REQUEST_REJECTED'
            return { status: 'blocked', errorCode, httpStatus: response.status }
        }
        const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
        if (contentType !== 'application/zip') {
            return { status: 'blocked', errorCode: 'SUITE_EXPORT_UNEXPECTED_CONTENT_TYPE', httpStatus: response.status }
        }
        const archive = new Uint8Array(await response.arrayBuffer())
        if (archive.byteLength === 0) return { status: 'blocked', errorCode: 'SUITE_EXPORT_EMPTY_ARCHIVE', httpStatus: response.status }
        const file = await this.writeArchive(archive)
        return {
            status: 'exported',
            file,
            sha256: createHash('sha256').update(archive).digest('hex'),
            byteLength: archive.byteLength
        }
    }
}

const requireId = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} authoring route returned no id`)
    return value
}

export const slugForRun = (runId: string, key: string): string => {
    const normalizedRun = runId
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '-')
        .replace(/^-+|-+$/gu, '')
    const normalizedKey = key
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '-')
        .replace(/^-+|-+$/gu, '')
    const runPrefixLength = 92 - normalizedKey.length - 1
    if (runPrefixLength < 1 || !normalizedKey || !/^[a-z0-9][a-z0-9-]*$/u.test(normalizedKey)) {
        throw new Error(`Cannot make a metahub codename from ${key}`)
    }
    const needsHashSuffix = normalizedRun.length > runPrefixLength
    const hashSuffix = needsHashSuffix ? `-${createHash('sha256').update(normalizedRun).digest('hex').slice(0, 12)}` : ''
    const readablePrefixLength = runPrefixLength - hashSuffix.length
    if (readablePrefixLength < 1) throw new Error(`Cannot make a metahub codename from ${key}`)
    const readablePrefix = normalizedRun.slice(0, readablePrefixLength).replace(/-+$/gu, '')
    const runPrefix = `${readablePrefix}${hashSuffix}`
    const value = `${runPrefix}-${normalizedKey}`
    if (!runPrefix || !/^[a-z0-9][a-z0-9-]*$/u.test(value)) throw new Error(`Cannot make a metahub codename from ${key}`)
    return value
}

const applicationDisplayName = (runId: string, name: { en: string; ru: string }) => ({
    en: `E2E ${runId} ${name.en}`,
    ru: `E2E ${runId} ${name.ru}`
})

const createSourceRuntime = async (
    api: ApiContext,
    runId: string,
    source: ProductSuiteCatalog['sources'][number]
): Promise<SourceRuntime> => {
    const name = applicationDisplayName(runId, source.name)
    const description = applicationDisplayName(runId, source.purpose)
    const codename = slugForRun(runId, source.key)
    const metahub = (await createMetahub(api, {
        name,
        namePrimaryLocale: 'en',
        description,
        descriptionPrimaryLocale: 'en',
        codename: createCodenameVLC('en', codename),
        templateCodename: source.templateCodename
    })) as { id?: unknown }
    const metahubId = requireId(metahub?.id, `Metahub ${source.key}`)
    await recordCreatedMetahub({ id: metahubId, name: name.en, codename })

    const publication = (await createPublication(api, metahubId, {
        name,
        namePrimaryLocale: 'en',
        description,
        descriptionPrimaryLocale: 'en',
        autoCreateApplication: false
    })) as { id?: unknown; schemaName?: unknown }
    const publicationId = requireId(publication?.id, `Publication ${source.key}`)
    await recordCreatedPublication({
        id: publicationId,
        metahubId,
        schemaName: typeof publication.schemaName === 'string' ? publication.schemaName : null
    })
    return { metahubId, publicationId, templateCodename: source.templateCodename }
}

const findConnectorId = async (api: ApiContext, applicationId: string, returnedConnectorId: unknown): Promise<string> => {
    if (typeof returnedConnectorId === 'string' && returnedConnectorId.length > 0) return returnedConnectorId
    const payload = (await listConnectors(api, applicationId)) as { items?: Array<{ id?: unknown }> }
    if (payload.items?.length !== 1) {
        throw new Error(`Application ${applicationId} did not return an unambiguous primary connector`)
    }
    return requireId(payload.items[0]?.id, `Connector for application ${applicationId}`)
}

const verifyApplicationRenderer = async (
    api: ApiContext,
    applicationId: string,
    expectedTemplateKey: string,
    applicationKey: string
): Promise<void> => {
    const payload = (await listApplicationLayouts(api, applicationId)) as { items?: Array<Record<string, unknown>> }
    const defaultLayout = payload.items?.find((layout) => layout.isDefault === true && (layout.scopeEntityId ?? null) === null)
    if (defaultLayout?.templateKey !== expectedTemplateKey) {
        throw new Error(`Application ${applicationKey} did not persist its ${expectedTemplateKey} default renderer layout`)
    }
}

const ensureApplicationRenderer = async (
    api: ApiContext,
    applicationId: string,
    role: ProductSuiteCatalog['applications'][number]
): Promise<void> => {
    const payload = (await listApplicationLayouts(api, applicationId, { limit: 100, offset: 0 })) as {
        items?: Array<Record<string, unknown>>
    }
    const existing = payload.items?.find((layout) => (layout.scopeEntityId ?? null) === null && layout.templateKey === role.templateKey)
    if (existing?.isDefault !== true) {
        const createdResponse = existing
            ? existing
            : await createApplicationLayout(api, applicationId, {
                  templateKey: role.templateKey,
                  scopeEntityId: null,
                  name: role.name,
                  isActive: true,
                  isDefault: false,
                  sortOrder: 100
              })
        const created =
            createdResponse && typeof createdResponse === 'object' && 'item' in createdResponse
                ? (createdResponse as { item?: Record<string, unknown> }).item
                : (createdResponse as Record<string, unknown>)
        if (typeof created?.id !== 'string' || typeof created.version !== 'number') {
            throw new Error(`Application ${role.key} did not return a versioned ${role.templateKey} layout`)
        }
        await updateApplicationLayout(api, applicationId, created.id, {
            isDefault: true,
            expectedVersion: created.version
        })
    }
    await verifyApplicationRenderer(api, applicationId, role.templateKey, role.key)
}

const attachRequiredSourceLinks = async (
    api: ApiContext,
    role: ProductSuiteCatalog['applications'][number],
    applicationId: string,
    applications: Map<string, CreatedApplication>,
    sourceLinks: SuiteRunEvidence['sourceLinks']
): Promise<void> => {
    for (const requiredLink of role.requiredLinks) {
        const providerApplication = applications.get(requiredLink.targetApplicationKey)
        if (!providerApplication) throw new Error(`Required provider app for ${role.key} was not authored`)
        const providersResponse = await apiGet(api, `/api/v1/applications/${applicationId}/ringo/providers`)
        if (!providersResponse.ok) {
            sourceLinks.push({
                consumerApplicationKey: role.key,
                providerApplicationKey: providerApplication.key,
                sourceKey: requiredLink.sourceKey,
                status: 'blocked',
                errorCode: 'RINGO_PROVIDER_LIST_FAILED',
                httpStatus: providersResponse.status
            })
            continue
        }
        const existingProviders = (await providersResponse.json()) as Array<{
            providerApplicationId?: unknown
            capability?: unknown
            contractVersion?: unknown
        }>
        const existingLink = existingProviders.find(
            (item) =>
                item.providerApplicationId === providerApplication.applicationId &&
                item.capability === 'messaging.conversations' &&
                item.contractVersion === '2'
        )
        if (existingLink) {
            sourceLinks.push({
                consumerApplicationKey: role.key,
                providerApplicationKey: providerApplication.key,
                sourceKey: requiredLink.sourceKey,
                status: 'linked',
                capability: 'messaging.conversations',
                contractVersion: '2'
            })
            continue
        }
        const response = await apiSend(api, 'POST', `/api/v1/applications/${applicationId}/ringo/providers`, {
            providerApplicationId: providerApplication.applicationId
        })
        if (response.ok) {
            const listResponse = await apiGet(api, `/api/v1/applications/${applicationId}/ringo/providers`)
            const providers = listResponse.ok
                ? ((await listResponse.json()) as Array<{
                      providerApplicationId?: unknown
                      capability?: unknown
                      contractVersion?: unknown
                  }>)
                : []
            const linkedProvider = providers.some(
                (item) =>
                    item.providerApplicationId === providerApplication.applicationId &&
                    item.capability === 'messaging.conversations' &&
                    item.contractVersion === '2'
            )
            sourceLinks.push({
                consumerApplicationKey: role.key,
                providerApplicationKey: providerApplication.key,
                sourceKey: requiredLink.sourceKey,
                status: linkedProvider ? 'linked' : 'blocked',
                ...(linkedProvider ? { capability: 'messaging.conversations', contractVersion: '2' } : {}),
                ...(!linkedProvider
                    ? {
                          errorCode: listResponse.ok ? 'RINGO_PROVIDER_LINK_NOT_PERSISTED' : 'RINGO_PROVIDER_LIST_FAILED',
                          httpStatus: listResponse.status
                      }
                    : {})
            })
            continue
        }

        const responseBody = (await response.json().catch(() => null)) as { code?: unknown; error?: unknown } | null
        const candidateCode = responseBody?.code ?? responseBody?.error
        const errorCode =
            typeof candidateCode === 'string' && /^[A-Z0-9_]+$/u.test(candidateCode) ? candidateCode : 'RINGO_PROVIDER_LINK_REJECTED'
        sourceLinks.push({
            consumerApplicationKey: role.key,
            providerApplicationKey: providerApplication.key,
            sourceKey: requiredLink.sourceKey,
            status: 'blocked',
            errorCode,
            httpStatus: response.status
        })
    }
}

type ConnectorPublication = {
    connectorId: string
    publicationLinkId: string
    publicationId: string
    schemaOptions: Record<string, unknown>
}

type ConnectorPublicationGraph = {
    connectors: Map<string, ConnectorPublication[]>
    links: ConnectorPublication[]
}

const readConnectorPublicationGraph = async (api: ApiContext, applicationId: string): Promise<ConnectorPublicationGraph> => {
    const connectorPayload = (await listConnectors(api, applicationId)) as { items?: Array<{ id?: unknown }> }
    const connectors = new Map<string, ConnectorPublication[]>()
    const links: ConnectorPublication[] = []
    for (const item of connectorPayload.items ?? []) {
        const connectorId = requireId(item.id, `Connector in application ${applicationId}`)
        const publicationPayload = (await listConnectorPublicationLinks(api, applicationId, connectorId)) as {
            items?: Array<{ id?: unknown; publicationId?: unknown; schemaOptions?: Record<string, unknown> | null }>
        }
        const connectorLinks = (publicationPayload.items ?? []).map((link) => ({
            connectorId,
            publicationLinkId: requireId(link.id, `Publication link in connector ${connectorId}`),
            publicationId: requireId(link.publicationId, `Publication in connector ${connectorId}`),
            schemaOptions: link.schemaOptions ?? {}
        }))
        connectors.set(connectorId, connectorLinks)
        links.push(...connectorLinks)
    }
    return { connectors, links }
}

const attachMetahubSources = async (
    api: ApiContext,
    runId: string,
    role: ProductSuiteCatalog['applications'][number],
    compositionSourceKeys: readonly string[],
    application: CreatedApplication,
    sources: Map<string, SourceRuntime>,
    catalogSources: Map<string, ProductSuiteCatalog['sources'][number]>,
    sourceMetahubs: Map<string, SuiteRunEvidence['sourceMetahubs'][number]>,
    sourceMetahubLinks: SuiteRunEvidence['sourceMetahubLinks']
): Promise<{ sourceMetahubKeys: string[]; sourcePublicationIds: string[] }> => {
    let currentGraph = await readConnectorPublicationGraph(api, application.applicationId)
    const primarySourceKey = role.sourceKeys[0]
    const primarySource = primarySourceKey ? sources.get(primarySourceKey) : undefined
    if (!primarySource) throw new Error(`Primary source for application ${role.key} is unavailable`)
    const linkedSourceKeys = new Set<string>()
    const connectorIds = new Set<string>()
    const publicationLinkIds = new Set<string>()
    const sourceByPublicationId = new Map<string, string>(
        [...sources.entries()].map(([key, source]) => [source.publicationId, key] as const)
    )

    for (const link of currentGraph.links) {
        const sourceKey = sourceByPublicationId.get(link.publicationId)
        if (!sourceKey) throw new Error(`Application ${role.key} contains a publication outside the product source catalog`)
        if (!compositionSourceKeys.includes(sourceKey)) throw new Error(`Application ${role.key} contains undeclared source ${sourceKey}`)
    }

    const linkedEvidence = new Map<string, SuiteRunEvidence['sourceMetahubLinks'][number]>()
    for (const [sourceIndex, sourceKey] of compositionSourceKeys.entries()) {
        const source = sources.get(sourceKey)
        if (!source) throw new Error(`Source metahub ${sourceKey} was not authored`)
        const sourceEvidence = sourceMetahubs.get(sourceKey)
        if (!sourceEvidence) throw new Error(`Source evidence for ${sourceKey} was not recorded`)
        let matches = currentGraph.links.filter(({ publicationId }) => publicationId === source.publicationId)

        if (matches.length === 0 && sourceKey !== primarySourceKey) {
            const sourceCatalogEntry = catalogSources.get(sourceKey)
            if (!sourceCatalogEntry) throw new Error(`Catalog metadata for source ${sourceKey} is unavailable`)
            const primaryLink = currentGraph.links.find(({ publicationId }) => publicationId === primarySource.publicationId)
            if (!primaryLink) throw new Error(`Primary publication link for application ${role.key} is unavailable`)
            const localizedName = applicationDisplayName(runId, sourceCatalogEntry.name)
            const localizedDescription = applicationDisplayName(runId, sourceCatalogEntry.purpose)
            const response = await apiSend(api, 'POST', `/api/v1/applications/${application.applicationId}/connectors`, {
                name: localizedName,
                namePrimaryLocale: 'en',
                description: localizedDescription,
                descriptionPrimaryLocale: 'en',
                sortOrder: sourceIndex,
                publicationId: source.publicationId,
                schemaOptions: primaryLink.schemaOptions
            })
            if (!response.ok) {
                const responseBody = (await response.json().catch(() => null)) as { error?: unknown } | null
                const candidateCode = responseBody?.error
                const errorCode =
                    typeof candidateCode === 'string' && /^[A-Z0-9_]+$/u.test(candidateCode)
                        ? candidateCode
                        : 'SOURCE_CONNECTOR_CREATE_REJECTED'
                linkedEvidence.set(sourceKey, {
                    applicationKey: role.key,
                    sourceKey,
                    sourceKind: role.sourceKeys.includes(sourceKey) ? 'direct' : 'transitive',
                    sourceIdentity: sourceEvidence.sourceIdentity,
                    publicationId: source.publicationId,
                    status: 'blocked',
                    errorCode,
                    httpStatus: response.status
                })
                continue
            }
            const createdConnector = (await response.json()) as { id?: unknown }
            const createdConnectorId = requireId(createdConnector.id, `Connector for source ${sourceKey}`)
            currentGraph = await readConnectorPublicationGraph(api, application.applicationId)
            matches = currentGraph.links.filter(({ publicationId }) => publicationId === source.publicationId)
            if (!matches.some(({ connectorId }) => connectorId === createdConnectorId)) {
                linkedEvidence.set(sourceKey, {
                    applicationKey: role.key,
                    sourceKey,
                    sourceKind: role.sourceKeys.includes(sourceKey) ? 'direct' : 'transitive',
                    sourceIdentity: sourceEvidence.sourceIdentity,
                    publicationId: source.publicationId,
                    connectorId: createdConnectorId,
                    status: 'blocked',
                    errorCode: 'SOURCE_CONNECTOR_LINK_NOT_PERSISTED'
                })
                continue
            }
        }

        const connectorId = matches.length === 1 ? matches[0]?.connectorId : undefined
        const connectorLinks = connectorId ? currentGraph.connectors.get(connectorId) ?? [] : []
        const validLink =
            matches.length === 1 &&
            connectorLinks.length === 1 &&
            connectorLinks[0]?.publicationId === source.publicationId &&
            (sourceKey !== primarySourceKey || connectorId === application.connectorId)
        if (!validLink) {
            linkedEvidence.set(sourceKey, {
                applicationKey: role.key,
                sourceKey,
                sourceKind: role.sourceKeys.includes(sourceKey) ? 'direct' : 'transitive',
                sourceIdentity: sourceEvidence.sourceIdentity,
                publicationId: source.publicationId,
                ...(connectorId ? { connectorId } : {}),
                ...(matches[0]?.publicationLinkId ? { publicationLinkId: matches[0].publicationLinkId } : {}),
                status: 'blocked',
                errorCode:
                    sourceKey === primarySourceKey && matches.length === 0
                        ? 'PRIMARY_SOURCE_LINK_MISSING'
                        : matches.length > 1
                        ? 'SOURCE_PUBLICATION_LINK_DUPLICATED'
                        : connectorId && connectorLinks.length > 1
                        ? 'SOURCE_CONNECTOR_HAS_MULTIPLE_PUBLICATIONS'
                        : 'SOURCE_METAHUB_LINK_NOT_PERSISTED'
            })
            continue
        }

        const persistedLink = matches[0]
        const stable = sourceEvidence.sourceIdentity
        const connectorReused = connectorIds.has(persistedLink.connectorId)
        const linkReused = publicationLinkIds.has(persistedLink.publicationLinkId)
        if (connectorReused || linkReused || linkedSourceKeys.has(sourceKey)) {
            linkedEvidence.set(sourceKey, {
                applicationKey: role.key,
                sourceKey,
                sourceKind: role.sourceKeys.includes(sourceKey) ? 'direct' : 'transitive',
                sourceIdentity: stable,
                publicationId: source.publicationId,
                connectorId: persistedLink.connectorId,
                publicationLinkId: persistedLink.publicationLinkId,
                status: 'blocked',
                errorCode: connectorReused ? 'SOURCE_CONNECTOR_REUSED' : 'SOURCE_PUBLICATION_LINK_REUSED'
            })
            continue
        }
        linkedSourceKeys.add(sourceKey)
        connectorIds.add(persistedLink.connectorId)
        publicationLinkIds.add(persistedLink.publicationLinkId)
        linkedEvidence.set(sourceKey, {
            applicationKey: role.key,
            sourceKey,
            sourceKind: role.sourceKeys.includes(sourceKey) ? 'direct' : 'transitive',
            sourceIdentity: stable,
            publicationId: source.publicationId,
            connectorId: persistedLink.connectorId,
            publicationLinkId: persistedLink.publicationLinkId,
            status: 'linked'
        })
    }

    for (const sourceKey of compositionSourceKeys) {
        const link = linkedEvidence.get(sourceKey)
        if (link) sourceMetahubLinks.push(link)
    }
    const finalGraph = await readConnectorPublicationGraph(api, application.applicationId)
    const persistedBySource = new Map<string, ConnectorPublication>()
    for (const link of finalGraph.links) {
        const sourceKey = sourceByPublicationId.get(link.publicationId)
        if (sourceKey && compositionSourceKeys.includes(sourceKey) && !persistedBySource.has(sourceKey)) {
            persistedBySource.set(sourceKey, link)
        }
    }
    return {
        sourceMetahubKeys: compositionSourceKeys.filter((sourceKey) => persistedBySource.has(sourceKey)),
        sourcePublicationIds: compositionSourceKeys.flatMap((sourceKey) => {
            const link = persistedBySource.get(sourceKey)
            return link ? [link.publicationId] : []
        })
    }
}

const readPersistedSources = async (
    api: ApiContext,
    applicationId: string,
    sources: Map<string, SourceRuntime>,
    sourceKeys: readonly string[]
): Promise<{ sourceMetahubKeys: string[]; sourcePublicationIds: string[] }> => {
    const graph = await readConnectorPublicationGraph(api, applicationId)
    const linkedPublicationIds = new Set(graph.links.map(({ publicationId }) => publicationId))
    const persisted = sourceKeys.flatMap((sourceKey) => {
        const source = sources.get(sourceKey)
        if (!source || !linkedPublicationIds.has(source.publicationId)) return []
        const connector = graph.links.find(({ publicationId }) => publicationId === source.publicationId)
        return connector ? [{ sourceKey, source }] : []
    })
    return {
        sourceMetahubKeys: persisted.map(({ sourceKey }) => sourceKey),
        sourcePublicationIds: persisted.map(({ source }) => source.publicationId)
    }
}

const getDeclaredPublicationIds = (sourceKeys: readonly string[], sources: Map<string, SourceRuntime>): string[] =>
    sourceKeys.map((sourceKey) => {
        const source = sources.get(sourceKey)
        if (!source) throw new Error(`Publication for source ${sourceKey} is unavailable`)
        return source.publicationId
    })

const getComposedSourceKeys = (
    role: ProductSuiteCatalog['applications'][number],
    rolesByKey: Map<string, ProductSuiteCatalog['applications'][number]>
): string[] => {
    const sourceKeys: string[] = []
    const seenSources = new Set<string>()
    const visitedRoles = new Set<string>()
    const addSource = (sourceKey: string): void => {
        if (!seenSources.has(sourceKey)) {
            seenSources.add(sourceKey)
            sourceKeys.push(sourceKey)
        }
    }
    const visitRole = (current: ProductSuiteCatalog['applications'][number]): void => {
        if (visitedRoles.has(current.key)) return
        visitedRoles.add(current.key)
        current.sourceKeys.forEach(addSource)
        for (const link of current.requiredLinks) {
            addSource(link.sourceKey)
            const providerRole = rolesByKey.get(link.targetApplicationKey)
            if (!providerRole) throw new Error(`Required provider role ${link.targetApplicationKey} is missing from the catalog`)
            visitRole(providerRole)
        }
    }
    visitRole(role)
    return sourceKeys
}

const createApplicationForRole = async (
    api: ApiContext,
    runId: string,
    role: ProductSuiteCatalog['applications'][number],
    sources: Map<string, SourceRuntime>,
    sourceMetahubs: Map<string, SuiteRunEvidence['sourceMetahubs'][number]>
): Promise<CreatedApplication> => {
    const primarySourceKey = role.sourceKeys[0]
    if (!primarySourceKey) throw new Error(`Application ${role.key} has no declared primary source`)
    const primarySource = sources.get(primarySourceKey)
    if (!primarySource) throw new Error(`Source ${primarySourceKey} was not authored before application ${role.key}`)
    const name = applicationDisplayName(runId, role.name)
    const linked = (await createPublicationLinkedApplication(api, primarySource.metahubId, primarySource.publicationId, {
        name,
        namePrimaryLocale: 'en',
        description: role.purpose,
        descriptionPrimaryLocale: 'en',
        createApplicationSchema: false,
        isPublic: false
    })) as {
        application?: { id?: unknown }
        connector?: { id?: unknown }
    }
    const applicationId = requireId(linked.application?.id, `Application ${role.key}`)
    await recordCreatedApplication({ id: applicationId })
    await syncApplicationSchema(api, applicationId)
    const connectorId = await findConnectorId(api, applicationId, linked.connector?.id)

    const persistedSources = await readPersistedSources(api, applicationId, sources, [primarySourceKey])
    if (!persistedSources.sourcePublicationIds.includes(primarySource.publicationId)) {
        throw new Error(`Application ${role.key} did not retain its primary publication source`)
    }

    for (const sourceKey of role.sourceKeys) {
        const sourceEvidence = sourceMetahubs.get(sourceKey)
        if (!sourceEvidence) throw new Error(`Source evidence for ${sourceKey} was not recorded`)
    }
    await ensureApplicationRenderer(api, applicationId, role)

    return {
        key: role.key,
        role: role.role,
        productId: role.productId,
        sourceIdentity: role.sourceIdentity,
        applicationId,
        connectorId,
        declaredSourceMetahubKeys: [...role.sourceKeys],
        declaredSourcePublicationIds: getDeclaredPublicationIds(role.sourceKeys, sources),
        ...persistedSources,
        renderer: role.renderer,
        templateKey: role.templateKey
    }
}

const createBaseEvidence = (runId: string, product: LoadedProductCatalog): SuiteRunEvidence => ({
    schemaVersion: 1,
    runId,
    status: 'authoring',
    catalog: {
        catalogId: product.catalog.catalogId,
        catalogVersion: product.catalog.catalogVersion,
        sha256: product.catalogSha256,
        productPackage: product.catalog.productPackage,
        productVersion: product.productVersion,
        protocolVersion: product.protocolVersion,
        schemaFingerprint: product.schemaFingerprint,
        runtimeArtifactIntegrity: product.runtimeArtifactIntegrity
    },
    sourceMetahubs: [],
    applications: [],
    sourceLinks: [],
    sourceMetahubLinks: []
})

export type GenerateSuiteInput = {
    api: ApiContext
    runId: string
    product: LoadedProductCatalog
    shadowRuntime: ShadowRuntime
}

export type GenerateSuiteResult = {
    evidence: SuiteRunEvidence
    exportResult: SuiteArchiveExportResult
    artifactDirectory: string
}

export const generateMmoommMvpPlusSuite = async ({
    api,
    runId,
    product,
    shadowRuntime
}: GenerateSuiteInput): Promise<GenerateSuiteResult> => {
    const { catalog } = product
    if (catalog.applications.length < catalog.minimumApplicationCount)
        throw new Error('Product suite catalog does not satisfy its declared minimum')
    const writer = await createSuiteRunArtifactWriter(runId)
    const evidence = createBaseEvidence(runId, product)
    await writer.writeEvidence(evidence)

    const sources = new Map<string, SourceRuntime>()
    const sourceMetahubs = new Map<string, SuiteRunEvidence['sourceMetahubs'][number]>()
    const catalogSources = new Map<string, ProductSuiteCatalog['sources'][number]>(
        catalog.sources.map((source) => [source.key, source] as const)
    )
    for (const source of catalog.sources) {
        if (source.key === 'mmoomm-runtime') {
            const metahub = {
                key: source.key,
                productId: source.productId,
                sourceIdentity: source.sourceIdentity,
                metahubId: shadowRuntime.metahubId,
                publicationId: shadowRuntime.publicationId,
                templateCodename: source.templateCodename
            }
            sources.set(source.key, {
                metahubId: shadowRuntime.metahubId,
                publicationId: shadowRuntime.publicationId,
                templateCodename: source.templateCodename
            })
            sourceMetahubs.set(source.key, metahub)
            continue
        }
        const created = await createSourceRuntime(api, runId, source)
        const metahub = { key: source.key, productId: source.productId, sourceIdentity: source.sourceIdentity, ...created }
        sources.set(source.key, created)
        sourceMetahubs.set(source.key, metahub)
        evidence.sourceMetahubs.push(metahub)
        await writer.writeEvidence(evidence)
    }
    evidence.sourceMetahubs.unshift(sourceMetahubs.get('mmoomm-runtime')!)
    await writer.writeEvidence(evidence)

    const applications = new Map<string, CreatedApplication>()
    const rolesByKey = new Map<string, ProductSuiteCatalog['applications'][number]>(
        catalog.applications.map((role) => [role.key, role] as const)
    )
    const composedSourceKeysByRole = new Map<string, string[]>(
        catalog.applications.map((role) => [role.key, getComposedSourceKeys(role, rolesByKey)] as const)
    )
    const mmoommRole = catalog.applications.find(({ role }) => role === 'mmoomm-full-window')
    if (!mmoommRole || mmoommRole.key !== 'mmoomm-full-window') throw new Error('Product catalog has no canonical MMOOMM full-window role')
    const mmoommSource = sourceMetahubs.get('mmoomm-runtime')
    if (!mmoommSource || sources.get('mmoomm-runtime')?.templateCodename !== 'playcanvas') {
        throw new Error('MMOOMM full-window app is not connected to the current PlayCanvas metahub template')
    }
    const persistedRootSources = await readPersistedSources(api, shadowRuntime.applicationId, sources, ['mmoomm-runtime'])
    const rootApplication: CreatedApplication = {
        key: mmoommRole.key,
        role: mmoommRole.role,
        productId: mmoommRole.productId,
        sourceIdentity: mmoommRole.sourceIdentity,
        applicationId: shadowRuntime.applicationId,
        connectorId: shadowRuntime.connectorId,
        declaredSourceMetahubKeys: [...mmoommRole.sourceKeys],
        declaredSourcePublicationIds: getDeclaredPublicationIds(mmoommRole.sourceKeys, sources),
        ...persistedRootSources,
        renderer: mmoommRole.renderer,
        templateKey: mmoommRole.templateKey
    }
    await verifyApplicationRenderer(api, rootApplication.applicationId, mmoommRole.templateKey, mmoommRole.key)
    applications.set(mmoommRole.key, rootApplication)
    evidence.applications.push({
        key: rootApplication.key,
        role: rootApplication.role,
        productId: rootApplication.productId,
        sourceIdentity: rootApplication.sourceIdentity,
        applicationId: rootApplication.applicationId,
        declaredSourceMetahubKeys: rootApplication.declaredSourceMetahubKeys,
        declaredSourcePublicationIds: rootApplication.declaredSourcePublicationIds,
        sourceMetahubKeys: rootApplication.sourceMetahubKeys,
        sourcePublicationIds: rootApplication.sourcePublicationIds,
        renderer: rootApplication.renderer,
        templateKey: rootApplication.templateKey
    })
    await writer.writeEvidence(evidence)

    for (const role of catalog.applications) {
        if (role.key === mmoommRole.key) continue
        const created = await createApplicationForRole(api, runId, role, sources, sourceMetahubs)
        applications.set(role.key, created)
        evidence.applications.push({
            key: created.key,
            role: created.role,
            productId: created.productId,
            sourceIdentity: created.sourceIdentity,
            applicationId: created.applicationId,
            declaredSourceMetahubKeys: created.declaredSourceMetahubKeys,
            declaredSourcePublicationIds: created.declaredSourcePublicationIds,
            sourceMetahubKeys: created.sourceMetahubKeys,
            sourcePublicationIds: created.sourcePublicationIds,
            renderer: created.renderer,
            templateKey: created.templateKey
        })
        await writer.writeEvidence(evidence)
    }

    for (const role of catalog.applications) {
        const consumerApplication = applications.get(role.key)
        if (!consumerApplication) throw new Error(`Application ${role.key} was not generated before link authoring`)
        if (role.requiredLinks.length > 0) {
            await attachRequiredSourceLinks(api, role, consumerApplication.applicationId, applications, evidence.sourceLinks)
        }
        const persistedSources = await attachMetahubSources(
            api,
            runId,
            role,
            composedSourceKeysByRole.get(role.key) ?? [...role.sourceKeys],
            consumerApplication,
            sources,
            catalogSources,
            sourceMetahubs,
            evidence.sourceMetahubLinks
        )
        consumerApplication.sourceMetahubKeys = persistedSources.sourceMetahubKeys
        consumerApplication.sourcePublicationIds = persistedSources.sourcePublicationIds
        const evidenceApplication = evidence.applications.find(({ key }) => key === role.key)
        if (evidenceApplication) {
            evidenceApplication.sourceMetahubKeys = persistedSources.sourceMetahubKeys
            evidenceApplication.sourcePublicationIds = persistedSources.sourcePublicationIds
        }
        await writer.writeEvidence(evidence)
    }

    for (const application of applications.values()) {
        await syncApplicationSchema(api, application.applicationId, {
            layoutResolutionPolicy: { default: 'keep_local' }
        })
        await verifyApplicationRenderer(api, application.applicationId, application.templateKey, application.key)
    }

    if (
        applications.size !== catalog.applications.length ||
        new Set([...applications.values()].map(({ applicationId }) => applicationId)).size !== applications.size
    ) {
        throw new Error('Generated application identities do not match the distinct product catalog roles')
    }

    const exporter = new PlatformSuiteArchiveExportPort(api, (archive) => writer.writeArchive(archive))
    const exportResult = await exporter.exportApplications(
        [...applications.values()].map(({ applicationId }) => applicationId),
        { mode: 'configuration+selected-runtime-data', selectedDataCategories: ['application-records'] }
    )
    evidence.suiteExport = exportResult
    const sourceLinkBlocked = evidence.sourceLinks.some(({ status }) => status === 'blocked')
    const sourceMetahubLinkBlocked = evidence.sourceMetahubLinks.some(({ status }) => status === 'blocked')
    evidence.status = exportResult.status === 'exported' && !sourceLinkBlocked && !sourceMetahubLinkBlocked ? 'generated' : 'blocked'
    await writer.writeEvidence(evidence)

    return { evidence, exportResult, artifactDirectory: writer.directory }
}
