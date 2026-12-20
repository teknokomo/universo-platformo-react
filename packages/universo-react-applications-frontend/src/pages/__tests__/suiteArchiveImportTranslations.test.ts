import { createInstance } from 'i18next'
import { describe, expect, it } from 'vitest'

import applicationsEn from '../../i18n/locales/en/applications.json'
import applicationsRu from '../../i18n/locales/ru/applications.json'

type DataTransferCountLabel = 'applicationManifests' | 'datasets' | 'dataFiles' | 'records'

const createApplicationsI18n = async (language: 'en' | 'ru') => {
    const i18n = createInstance()
    await i18n.init({
        lng: language,
        fallbackLng: false,
        resources: {
            en: { applications: applicationsEn },
            ru: { applications: applicationsRu }
        },
        ns: ['applications'],
        defaultNS: 'applications'
    })
    return i18n
}

describe('suite archive data-transfer count translations', () => {
    it('uses singular and plural English nouns in archive summaries', async () => {
        const i18n = await createApplicationsI18n('en')
        const countLabel = (key: DataTransferCountLabel, count: number) =>
            i18n.t(`suiteArchiveImport.dataTransfer.countLabels.${key}`, { count })

        expect(countLabel('applicationManifests', 1)).toBe('1 application manifest')
        expect(countLabel('datasets', 1)).toBe('1 dataset')
        expect(countLabel('dataFiles', 1)).toBe('1 data file')
        expect(countLabel('records', 1)).toBe('1 record')
        expect(countLabel('datasets', 2)).toBe('2 datasets')
        expect(countLabel('dataFiles', 2)).toBe('2 data files')
        expect(countLabel('records', 2)).toBe('2 records')
    })

    it('uses the Russian one, few, and many forms for transfer counts', async () => {
        const i18n = await createApplicationsI18n('ru')
        const countLabel = (key: DataTransferCountLabel, count: number) =>
            i18n.t(`suiteArchiveImport.dataTransfer.countLabels.${key}`, { count })

        expect(countLabel('applicationManifests', 1)).toBe('1 манифест приложения')
        expect(countLabel('applicationManifests', 2)).toBe('2 манифеста приложения')
        expect(countLabel('applicationManifests', 5)).toBe('5 манифестов приложений')
        expect(countLabel('applicationManifests', 21)).toBe('21 манифест приложения')
        expect(countLabel('datasets', 1)).toBe('1 набор данных')
        expect(countLabel('datasets', 2)).toBe('2 набора данных')
        expect(countLabel('datasets', 5)).toBe('5 наборов данных')
        expect(countLabel('datasets', 21)).toBe('21 набор данных')
        expect(countLabel('dataFiles', 1)).toBe('1 файл данных')
        expect(countLabel('dataFiles', 2)).toBe('2 файла данных')
        expect(countLabel('dataFiles', 5)).toBe('5 файлов данных')
        expect(countLabel('dataFiles', 21)).toBe('21 файл данных')
        expect(countLabel('records', 1)).toBe('1 запись')
        expect(countLabel('records', 2)).toBe('2 записи')
        expect(countLabel('records', 5)).toBe('5 записей')
        expect(countLabel('records', 21)).toBe('21 запись')
    })
})
