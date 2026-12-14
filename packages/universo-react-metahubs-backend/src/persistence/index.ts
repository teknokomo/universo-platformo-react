// Row types and shared contracts
export type {
    SqlQueryable,
    UplSystemFields,
    AppSystemFields,
    MetahubRow,
    MetahubBranchRow,
    MetahubUserRow,
    PublicationRow,
    PublicationVersionRow,
    PublicationAccessMode,
    PublicationSchemaStatus,
    TemplateRow,
    TemplateVersionRow,
    PackageRow,
    MetahubPackageRow
} from './types'
export { uplFieldAliases, appFieldAliases } from './types'

// Metahub + MetahubUser store
export {
    findMetahubById,
    findMetahubForUpdate,
    updateMetahubFieldsRaw,
    findMetahubByIdNotDeleted,
    findMetahubByCodename,
    findMetahubBySlug,
    findPublicMetahubBySlug,
    listMetahubs,
    createMetahub,
    updateMetahub,
    incrementBranchNumber,
    findMetahubMembership,
    findMetahubMemberById,
    listMetahubMembers,
    addMetahubMember,
    updateMetahubMember,
    removeMetahubMember,
    countMetahubMembers
} from './metahubsStore'
export type { MetahubListItem, CreateMetahubInput, UpdateMetahubInput, MetahubMemberListItem, AddMetahubMemberInput } from './metahubsStore'

// Branch store
export {
    findBranchById,
    findBranchByIdNotDeleted,
    findBranchByIdAndMetahub,
    findBranchByCodename,
    findBranchBySchemaName,
    findBranchesByMetahub,
    findBranchForUpdate,
    listBranches,
    listAllBranches,
    createBranch,
    updateBranch,
    countBranches,
    deleteBranchById,
    getMaxBranchNumber,
    countMembersOnBranch,
    clearMemberActiveBranch
} from './branchesStore'
export type { BranchListItem, CreateBranchInput, UpdateBranchInput } from './branchesStore'

// Publication + PublicationVersion store
export {
    findPublicationById,
    findPublicationByIdNotDeleted,
    listPublications,
    listPublicationsByMetahub,
    createPublication,
    updatePublication,
    findPublicationVersionById,
    findActivePublicationVersion,
    listPublicationVersions,
    getMaxPublicationVersionNumber,
    createPublicationVersion,
    deactivatePublicationVersions,
    activatePublicationVersion
} from './publicationsStore'
export type {
    PublicationListItem,
    CreatePublicationInput,
    UpdatePublicationInput,
    CreatePublicationVersionInput
} from './publicationsStore'

// Template + TemplateVersion store
export {
    findTemplateById,
    findTemplateByCodename,
    findTemplateByIdNotDeleted,
    listActiveTemplatesForCatalog,
    listTemplates,
    createTemplate,
    updateTemplate,
    findTemplateVersionById,
    findActiveTemplateVersion,
    listTemplateVersions,
    getMaxTemplateVersionNumber,
    createTemplateVersion,
    deactivateTemplateVersions
} from './templatesStore'
export type { TemplateCatalogItem, TemplateListItem, CreateTemplateInput, CreateTemplateVersionInput } from './templatesStore'

// Published metahub composition source dependencies
export {
    listMetahubSourceDependencies,
    findMetahubSourceDependency,
    hasMetahubSourceDependents,
    createMetahubSourceDependency,
    updateMetahubSourceDependency,
    softDeleteMetahubSourceDependency,
    insertMetahubSourceDependencyAudit,
    lockMetahubSourceGraph,
    withMetahubSourceGraphLock
} from './metahubSourceDependenciesStore'
export type {
    MetahubSourceDependencyRow,
    MetahubSourceDependencyInput,
    MetahubSourceDependencyAuditInput,
    MetahubSourceUpdatePolicy
} from './metahubSourceDependenciesStore'

// Exact publication origins for forked metahubs
export {
    createMetahubPublicationForkOrigin,
    createMetahubPublicationForkOriginInTransaction,
    findMetahubPublicationForkOrigin,
    findMetahubPublicationForkOriginForUpdate,
    lockMetahubPublicationForkUpdateBranch,
    lockMetahubPublicationForkUpdateMetahub,
    applyMetahubPublicationForkUpdateInTransaction
} from './metahubPublicationForkOriginsStore'
export type {
    ApplyMetahubPublicationForkUpdateInput,
    CreateMetahubPublicationForkOriginInput,
    MetahubPublicationForkIdMaps,
    MetahubPublicationForkOriginRow
} from './metahubPublicationForkOriginsStore'

export {
    upsertPackageRegistryItem,
    findPackageByNameVersion,
    listPackageCatalog,
    listMetahubPackages,
    copyMetahubPackages,
    prepareMetahubPackagesFromSnapshot,
    replaceMetahubPackagesFromSnapshot,
    attachMetahubPackage,
    changeMetahubPackageVersion,
    updateMetahubPackageConfig,
    detachMetahubPackage
} from './packagesStore'
export type { UpsertPackageInput } from './packagesStore'

// SQL-first soft delete helpers
export { softDeleteCondition, softDelete, restoreDeleted, purgeOldDeleted, countDeleted, setPurgeAfter } from './metahubsQueryHelpers'
export type { SoftDeleteFilterOptions } from './metahubsQueryHelpers'

// Cross-package application queries (SQL-first, no entity imports)
export {
    findApplicationById,
    updateApplicationFields,
    createApplication,
    findApplicationUser,
    createApplicationUser,
    findConnectorsByApplicationId,
    findFirstConnectorByApplicationId,
    createConnector,
    findConnectorPublications,
    findFirstConnectorPublication,
    createConnectorPublication,
    notifyLinkedAppsUpdateAvailable,
    resetLinkedAppsToSynced
} from './applicationQueriesStore'
export type { AppRow, AppUserRow, ConnectorRow, ConnectorPublicationRow } from './applicationQueriesStore'
