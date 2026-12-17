// Universo Platformo | Metahubs module i18n
// Register consolidated metahubs namespace (includes meta_sections, meta_entities, members)
import { registerNamespace } from '@universo-react/i18n/registry'
import enMetahubs from './locales/en/metahubs.json'
import ruMetahubs from './locales/ru/metahubs.json'

interface MetahubsBundle {
    menu?: Record<string, unknown>
    metahubs?: Record<string, unknown>
    export?: Record<string, unknown>
    layouts?: Record<string, unknown>
    general?: Record<string, unknown>
    shared?: Record<string, unknown>
    menus?: Record<string, unknown>
    templates?: Record<string, unknown>
    meta_sections?: Record<string, unknown>
    meta_entities?: Record<string, unknown>
    members?: Record<string, unknown>
    branches?: Record<string, unknown>
    entities?: Record<string, unknown>
    documents?: Record<string, unknown>
    hubs?: Record<string, unknown>
    pages?: Record<string, unknown>
    objects?: Record<string, unknown>
    ledgers?: Record<string, unknown>
    sets?: Record<string, unknown>
    fixedValues?: Record<string, unknown>
    enumerations?: Record<string, unknown>
    optionValues?: Record<string, unknown>
    components?: Record<string, unknown>
    records?: Record<string, unknown>
    publications?: Record<string, unknown>
    packages?: Record<string, unknown>
    modules?: Record<string, unknown>
    migrations?: Record<string, unknown>
    settings?: Record<string, unknown>
    createOptions?: Record<string, unknown>
    oneCCompatible?: Record<string, unknown>
    ref?: Record<string, unknown>
    common?: Record<string, unknown>
    table?: Record<string, unknown>
    actions?: Record<string, unknown>
    errors?: Record<string, unknown>
    projects?: Record<string, unknown>
    resourceSource?: Record<string, unknown>
}

registerNamespace('menu', {
    en: (enMetahubs as MetahubsBundle).menu ?? {},
    ru: (ruMetahubs as MetahubsBundle).menu ?? {}
})

const consolidateMetahubsNamespace = (bundle: MetahubsBundle) => {
    const metahubsRoot = (bundle?.metahubs ?? {}) as Record<string, unknown>
    const metahubsActions = (metahubsRoot?.actions && typeof metahubsRoot.actions === 'object' ? metahubsRoot.actions : {}) as Record<
        string,
        unknown
    >

    return {
        ...metahubsRoot,
        // Merge metahubs-level actions with top-level actions (e.g., generic backToList)
        actions: {
            ...metahubsActions,
            ...(bundle?.actions ?? {})
        },
        general: bundle?.general ?? {},
        shared: bundle?.shared ?? {},
        templates: bundle?.templates ?? {},
        branches: bundle?.branches ?? {},
        layouts: bundle?.layouts ?? {},
        menus: bundle?.menus ?? {},
        meta_sections: bundle?.meta_sections ?? {},
        meta_entities: bundle?.meta_entities ?? {},
        members: bundle?.members ?? {},
        entities: bundle?.entities ?? {},
        documents: bundle?.documents ?? {},
        hubs: bundle?.hubs ?? {},
        pages: bundle?.pages ?? {},
        objects: bundle?.objects ?? {},
        ledgers: bundle?.ledgers ?? {},
        sets: bundle?.sets ?? {},
        fixedValues: bundle?.fixedValues ?? {},
        enumerations: bundle?.enumerations ?? {},
        optionValues: bundle?.optionValues ?? {},
        components: bundle?.components ?? {},
        records: bundle?.records ?? {},
        publications: bundle?.publications ?? {},
        packages: bundle?.packages ?? {},
        // Keep the module authoring translations from the metahubs bundle and
        // add the resource-surface scope labels contributed at the top level.
        modules: {
            ...((metahubsRoot.modules && typeof metahubsRoot.modules === 'object' ? metahubsRoot.modules : {}) as Record<string, unknown>),
            ...(bundle?.modules ?? {})
        },
        migrations: bundle?.migrations ?? {},
        settings: bundle?.settings ?? {},
        export: bundle?.export ?? {},
        createOptions: bundle?.createOptions ?? {},
        oneCCompatible: bundle?.oneCCompatible ?? {},
        ref: bundle?.ref ?? {},
        common: bundle?.common ?? {},
        table: {
            ...((metahubsRoot.table && typeof metahubsRoot.table === 'object' ? metahubsRoot.table : {}) as Record<string, unknown>),
            ...(bundle?.table ?? {})
        },
        errors: bundle?.errors ?? {},
        projects: bundle?.projects ?? {},
        resourceSource: bundle?.resourceSource ?? {}
    }
}

// Register single consolidated namespace
registerNamespace('metahubs', {
    en: consolidateMetahubsNamespace(enMetahubs),
    ru: consolidateMetahubsNamespace(ruMetahubs)
})

type LanguageCode = 'en' | 'ru'

interface MetahubsTranslation {
    metahubs: Record<string, unknown>
    layouts?: Record<string, unknown>
    menus?: Record<string, unknown>
    templates?: Record<string, unknown>
    shared?: Record<string, unknown>
    meta_sections?: Record<string, unknown>
    meta_entities?: Record<string, unknown>
    members?: Record<string, unknown>
    branches?: Record<string, unknown>
    entities?: Record<string, unknown>
    documents?: Record<string, unknown>
    hubs?: Record<string, unknown>
    pages?: Record<string, unknown>
    objects?: Record<string, unknown>
    ledgers?: Record<string, unknown>
    sets?: Record<string, unknown>
    fixedValues?: Record<string, unknown>
    enumerations?: Record<string, unknown>
    optionValues?: Record<string, unknown>
    publications?: Record<string, unknown>
    packages?: Record<string, unknown>
    modules?: Record<string, unknown>
    migrations?: Record<string, unknown>
    settings?: Record<string, unknown>
    export?: Record<string, unknown>
    oneCCompatible?: Record<string, unknown>
    ref?: Record<string, unknown>
    common?: Record<string, unknown>
    errors?: Record<string, unknown>
    projects?: Record<string, unknown>
}

interface TranslationsMap {
    [key: string]: MetahubsTranslation
}

// Export translations for backwards compatibility
export const metahubsTranslations: TranslationsMap = {
    en: { metahubs: consolidateMetahubsNamespace(enMetahubs) },
    ru: { metahubs: consolidateMetahubsNamespace(ruMetahubs) }
}

export function getMetahubsTranslations(language: LanguageCode): Record<string, unknown> {
    return metahubsTranslations[language]?.metahubs || metahubsTranslations.en.metahubs
}
