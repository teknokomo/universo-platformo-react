---
description: Различия между авторизованным полноэкранным PlayCanvas renderer и ограниченным generic canvas-widget в MUI.
---

# PlayCanvas runtime-приложение MMOOMM

> **Статус приёмки:** Чистый целевой прогон `mmoomm-pa8-20261220-06` от 2026-12-20 прошёл 2/2 на отдельном авторизованном PlayCanvas renderer. Проверены полноэкранный импортированный runtime, два независимо авторизованных пользователя с общим движением кораблей и управлением, fencing lease, reconnect, клавиатурные и адаптивные проверки, отсутствие горизонтального переполнения страницы и список участников встроенного Ringo. Кандидат соответствует Platformo commit `2251b9c332a92dbe7a565313fac6190fd096ff62` и MMOOMM revision `ef4fa2589c2682c4aca457442867f4d5f5ef1320`; открытые draft PR нужно объединить до пересборки релизного архива.

![Русскоязычный снимок полноэкранного MMOOMM PlayCanvas runtime на планшетном viewport.](../.gitbook/assets/mmoomm-mvp-plus/full-window-runtime-ru-tablet.png)

## Выбор renderer приложения

Эффективный макет приложения выбирает <code>templateKey: playcanvas</code>, чтобы открыть полноэкранную поверхность приложения. Это ключ renderer для runtime приложения. Он отличается от шаблона метахаба <code>PlayCanvas</code>, который задаёт пресеты для проектирования метахаба. Выбор renderer приложения не встраивает MMOOMM в dashboard.

Host остаётся авторизованный маршрут приложения Platformo. Он разрешает эффективный макет, контекст приложения и рабочего пространства, runtime manifest и доверенный PlayCanvas adapter. Пакет <code>@universo-react/apps-template-playcanvas</code> предоставляет React-компонент с canvas и DOM-слотами, которыми управляет host; он не создаёт второй React root, провайдер аутентификации, игровой сервер или продуктовый runtime. Platformo управляет жизненным циклом canvas/движка и передаёт управление полноэкранным режимом, темой, языком и узкими host-возможностями.

Браузерный UI MMOOMM — отдельный продуктовый артефакт из репозитория MMOOMM PlayCanvas. Перед импортом ESM-модуля host проверяет его descriptor и SHA-256, затем размещает PCUI DOM-контролы в предоставленных слотах. Продуктовый интерфейс получает только явно переданные host-клиенты для поддерживаемых операций, например Ringo; он не получает учётные данные Platformo и не обслуживает авторизованный API самостоятельно.

## Граница generic MUI-widget

Generic PlayCanvas canvas-widget в <code>apps-template-mui</code> остаётся ограниченным виджетом внутри MUI dashboard. Он использует общий PlayCanvas host для canvas, встроенного в границы этого виджета, и продолжает обслуживать обычные приложения, которым подходит такая модель интерфейса.

Полноэкранный маршрут MMOOMM — отдельный renderer приложения. Он занимает поверхность runtime приложения и размещает навигацию, окна и PCUI-контролы MMOOMM рядом с canvas. Разделение этих поверхностей сохраняет существующий контракт MUI-widget и даёт MMOOMM собственное игровое рабочее пространство.

| Поверхность                                        | Владелец                   | Назначение                                                                  |
| -------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------- |
| <code>apps-template-playcanvas</code>              | Universo Platformo React   | Общая полноэкранная поверхность приложения и lifecycle-слоты.               |
| Артефакт браузерного UI MMOOMM                     | Universo MMOOMM PlayCanvas | Продуктовые окна, контролы, локализованный интерфейс и отображение на PCUI. |
| PlayCanvas-widget в <code>apps-template-mui</code> | Universo Platformo React   | Ограниченный canvas-widget внутри общего MUI dashboard.                     |

См. [Шаблон метахаба PlayCanvas](./playcanvas-template.md), [Realtime multiplayer](./multiplayer-realtime.md) и [Тестирование и доказательства MMOOMM Extraction](./mmoomm-extraction-testing.md), чтобы узнать о смежных границах и требованиях к evidence.
