import { describe, expect, it } from 'vitest'

import commonRu from '@universo-react/i18n/locales/ru/common.json'
import { applicationsTranslations } from '../index'

const getPath = (source: Record<string, unknown>, path: string): unknown =>
    path
        .split('.')
        .reduce<unknown>(
            (current, segment) =>
                current && typeof current === 'object' && !Array.isArray(current)
                    ? (current as Record<string, unknown>)[segment]
                    : undefined,
            source
        )

describe('applications translations', () => {
    it('localizes layout widget labels used by the application layout editor', () => {
        const ru = applicationsTranslations.ru.applications
        const common = commonRu.common

        expect(getPath(common, 'layouts.widgets.relationBuilder')).toBe('Конструктор связей')
        expect(getPath(common, 'layouts.widgets.detailsTabs')).toBe('Вкладки деталей')
        expect(getPath(common, 'layouts.widgets.interpretationNetworkWorkspace')).toBe('Рабочая область трактовочной сети')
        expect(getPath(common, 'layouts.widgets.playcanvasCanvas')).toBe('Холст PlayCanvas')
        expect(getPath(common, 'layouts.widgets.learnerPlayer')).toBe('Плеер обучения')
        expect(getPath(ru, 'layouts.editWidgetNamed')).toBe('Редактировать виджет: {{label}}')
        expect(getPath(ru, 'layouts.interpretationNetworkEditor.title')).toBe('Рабочая область трактовочной сети')
        expect(getPath(ru, 'layouts.workspaceSwitcherEditor.title')).toBe('Переключатель рабочих пространств')
        expect(getPath(ru, 'layouts.widgetCustomization.application')).toBe('Настроено в приложении')
    })

    it('keeps ownership badges localized in both supported locales', () => {
        expect(getPath(applicationsTranslations.en.applications, 'layouts.widgetCustomization.application')).toBe(
            'Customized in application'
        )
        expect(getPath(applicationsTranslations.en.applications, 'layouts.widgetCustomization.metahub')).toBe('Inherited from metahub')
        expect(getPath(applicationsTranslations.ru.applications, 'layouts.widgetCustomization.application')).toBe('Настроено в приложении')
        expect(getPath(applicationsTranslations.ru.applications, 'layouts.widgetCustomization.metahub')).toBe('Унаследовано из метахаба')
    })

    it('localizes workspace settings navigation in the applications runtime host', () => {
        const ru = applicationsTranslations.ru.applications

        expect(getPath(ru, 'workspace.settings')).toBe('Настройки')
    })

    it('localizes application layout side-menu settings', () => {
        const ru = applicationsTranslations.ru.applications

        expect(getPath(ru, 'layouts.sideMenu.title')).toBe('Отображение бокового меню')
        expect(getPath(ru, 'layouts.sideMenu.primaryMode')).toBe('Основной режим отображения')
        expect(getPath(ru, 'layouts.sideMenu.rememberUserChoice')).toBe('Запоминать выбор пользователя')
        expect(getPath(ru, 'layouts.sideMenu.modes.wide')).toBe('Широкое')
        expect(getPath(ru, 'layouts.sideMenu.modes.compact')).toBe('Компактное с иконками')
        expect(getPath(ru, 'layouts.sideMenu.modes.overlay')).toBe('Шторка поверх контента')
    })

    it('registers localized suite import and full-window PlayCanvas runtime labels', () => {
        const en = applicationsTranslations.en.applications
        const ru = applicationsTranslations.ru.applications

        expect(getPath(en, 'suiteArchiveImport.action')).toBe('Import suite archive')
        expect(getPath(ru, 'suiteArchiveImport.action')).toBe('Импортировать архив комплекса')
        expect(getPath(en, 'playcanvasApplication.loading')).toBe('Loading the 3D application…')
        expect(getPath(ru, 'playcanvasApplication.loading')).toBe('Загрузка 3D-приложения…')
        expect(getPath(en, 'playcanvasApplication.returnToPlatform')).toBe('Return to Platformo')
        expect(getPath(ru, 'playcanvasApplication.returnToPlatform')).toBe('Вернуться на платформу')
    })
})
