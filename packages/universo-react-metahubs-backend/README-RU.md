# Metahubs Backend (@universo-react/metahubs-backend)

Backend-пакет для design-time ресурсов metahub, metadata publication, seed встроенных шаблонов и контролируемой orchestration runtime schema.

## Overview

Этот пакет владеет design-time стороной платформы: metahubs, branches, direct-standard metadata kinds через entity-owned routes, field definitions, fixed values, records, layouts, settings, templates, publications и маршрутами управления миграциями.
Он объединяет SQL-first domain services с изолированными DDL boundaries, template seeding, publication export flows и metahub-специфичной coordination runtime schema.

## Граница извлечения MMOOMM

Пакет остаётся владельцем persistence PlayCanvas scene/script/sourcefile, атомарной reconciliation bindings, snapshot envelope и публикации. MMOOMM владеет продуктовыми исходниками авторинга, declarative generator plan и деривацией MMOOMM runtime scene metadata. Проверенный adapter может проецировать metadata из нейтральных сводок сущностей без components и script bindings; без optional projector scene metadata остаётся opaque и сохраняется без изменений. Scene JSON остаётся единственным источником script bindings.

## Architecture

-   Доменные routes и services используют `DbExecutor` или `SqlQueryable` вместо raw Knex builder-ов.
-   Чтения и записи в branch schema соблюдают metahub active-row predicate `_upl_deleted = false AND _mhb_deleted = false`.
-   Tier 3 raw Knex остаётся изолированным в package DDL seams и путях интеграции schema-ddl.
-   Publication-driven application sync компонуется через package boundaries вместо дублирования runtime ownership внутри этого пакета.
-   Service-level mutations fail closed и используют `RETURNING`, когда нужно подтверждение затронутой строки.

## Direct Standard Kind Contract

-   Standard metadata entity types используют прямые kind keys: `hub`, `page`, `object`, `set`, `enumeration` и `ledger`.
-   Platform-provided standard metadata requests входят через entity-owned top-level routes и при необходимости переиспользуют entity-owned child controllers under `domains/entities/**`.
-   Template presets и default instances остаются на прямых standard kind keys вместо алиасов `custom.*-v2`.
-   Publication, runtime и schema seams классифицируют standard metadata по сохранённым entity definitions вместо V2-specific compatibility aliases.

## Контракт Marketing Hero на основе Сущностей

-   Размещения `marketing.hero` хранят представление и ссылаются на запись Объекта `MarketingPageHero` через проверяемый семантический слот `content`; тексты и действия остаются данными Сущности.
-   Добавление и дублирование Hero атомарно создают новую запись с отдельным UUID v7 семантическим ключом. Расширенный authoring позволяет выбрать совместимый существующий Объект/запись или создать совместимый Объект с теми же Компонентами.
-   Endpoint источников проверяет policy записи, типы, обязательность и validation rules Компонентов; endpoint использования показывает остальные размещения до перепривязки или редактирования общей записи.
-   Обычное удаление размещения не удаляет запись. Серверная policy блокирует удаление записи, пока она привязана, и сохраняет source binding при изменении только настроек представления в приложении.
-   Публичный runtime выбирает только опубликованные записи, ограниченные семантическими ключами используемых размещений, и сериализует проверенную проекцию без UUID записи или SQL-метаданных.

## LMS Template Contract

-   Встроенный `lms` template остаётся entity-first: classes, students, content projects, resources, courses, course sections, course items, learning tracks, track stages, track steps, modules, quizzes, assignments, events, certificates, reports, knowledge spaces, development plans, access links, progress, enrollments, sharing/star/recent/trash projections, supporting enumerations и Object-backed ledgers являются обычными metadata entities.
-   Тесты остаются entity-backed: `Quizzes` содержит упорядоченные таблицы `Blocks` и `Questions`, а настройки теста задают лимит времени, остановку таймера на заглавных страницах и способ нумерации вопросов. `Questions.BlockKey` — скрытый серверный UUID v7; сервер проверяет его принадлежность тому же тесту и защищает блоки от удаления, пока на них ссылаются вопросы.
-   Выбор блока использует общий selector metadata с проверкой обязательной связи (`requiredWithRows`), поэтому для этого сценария не вводится отдельная LMS-only форма. `AccessLinks` задаёт гостевую анкету; попытки и ответы сохраняются в `QuizAttempts` и `QuizResponses`, а результаты показывает seeded report `QuizAttemptResults`.
-   LMS ledgers экспортируются как metadata с `config.ledger`; operational ledger facts не экспортируются как обычные Object runtime rows.
-   Default LMS layout использует shared dashboard shell (`menuWidget`, `appNavbar`, `header`, `detailsTitle`, `detailsTable`) вместо глобальных LMS-only widgets.
-   Learning Content layouts используют generic runtime widgets и datasource contracts, включая `records.union` для unified libraries и deleted-row queries для trash views.

## Контракт шаблона трактовочной сети

-   Специализированный шаблон трактовочной сети компонуется из существующих пресетов Hub, Object, Page, Set и Enumeration и не добавляет новый вид сущности платформы.
-   Виджет `interpretationNetworkWorkspace` хранит исходный режим Структур и настройки равноправных представлений Матрицы в `structureMode`, `allowedMatrixViews` и `defaultMatrixView`; их проверяет общий контракт `@universo-react/types`.
-   `templatePanel.showInStructureList` и `templatePanel.showInMatrix` — канонические настройки метахаба, обе по умолчанию равны `true`. Приложение может переопределить или сбросить эти значения материализованного виджета; рабочие пространства их не переопределяют. Когда оба флага равны `false`, шаблоны остаются данными рабочего пространства без интерфейса шаблонов в опубликованном приложении.
-   Метахаб владеет исходными настройками. Материализованное Приложение может переопределить их для конкретного развёртывания, а пользователи рабочего пространства создают Структуры, ячейки, Связи, Материалы и шаблоны таблиц.
-   `Structure.SystemKey`, `TableTemplate.MaterialPolicy` и `Material.TemplateOwnerId` — скрытые серверные поля среды выполнения, которые используют команды одной системной Структуры и транзакционные команды копирования и очистки шаблонов. Поле Матрицы `MaterialRef` также является серверным и изменяется только через агрегатный сценарий Материалов; `uiConfig.runtimeReadable: true` явно разрешает читать эту ссылку в ограниченных runtime-ответах, не делая её доступной для записи или показа пользователю.
-   Тесты шаблона и фикстуры требуют согласованное непустое подмножество `table`, `horizontalRows` и `verticalTree` с разрешённым значением по умолчанию и запрещают посторонние демонстрационные или конфигурационно-зависимые виджеты.
-   Записи Матрицы содержат задаваемые пользователем `RowLabel`, `ColLabel`, `CellValue` и многострочное `CellDescription`; идентификатор UUID v7, родительский и осевые ключи, а также сохраняемый порядок остаются системными.
-   Изменяется только конфигурация: версии схемы, шаблона и минимальной структуры не увеличиваются.

## Main Responsibilities

-   Экспортировать authenticated CRUD routes для design-time metahub resources.
-   Держать design-time surfaces исходников и bundle-артефактов modules за permission `manageMetahub`, а не за широкими member-level reads.
-   Экспортировать public read-only routes для опубликованных данных metahub.
-   Инициализировать rate limiters и собирать полное дерево маршрутов metahubs.
-   Выполнять seed platform templates через unified platform migration flow.
-   Предоставлять metahub migration history, dry-run, apply, rollback и publication-linked sync seams.
-   Держать DDL orchestration за выделенными package-local boundaries.

## Database Access Rules

-   Видимая пользователю доменная работа использует request или pool executor-ы, а не прямые импорты Knex.
-   Динамические identifiers схем, таблиц и колонок проходят через shared quoting helpers.
-   Доменный SQL остаётся schema-qualified и parameterized с PostgreSQL-style bindings.
-   Потоки copy, delete, restore и reorder обязаны сохранять active-row и fail-closed contracts.
-   Активные design-time module codenames уникальны только внутри scope tuple `(attached_to_kind, attached_to_id, module_role)`.
-   Package-local DDL helpers являются единственным допустимым местом для raw Knex и transport wiring schema-ddl.

## DDL And Publication Boundaries

-   Native SQL platform migration definitions находятся в `src/platform/migrations/`.
-   Primitive runtime schema generation, diff и rollback приходят из `@universo-react/schema-ddl`.
-   Пакет использует shared runtime из `@universo-react/database`; private Knex singleton здесь не допускается.
-   Publication routes могут запускать downstream application sync seams, но ownership runtime routes приложений остаётся в `@universo-react/applications-backend`.

## Router Composition

-   `createMetahubsServiceRoutes()` монтирует metahubs, branches, publications, migrations, entity types, entity instances, entity-owned metadata routes для field definitions, fixed values и records, а также actions, event bindings, layouts, modules, shared entity overrides, settings и templates.
-   `createPublicMetahubsServiceRoutes()` предоставляет публичное чтение опубликованных metahub без аутентификации.
-   Package services и persistence helpers остаются переиспользуемыми вне top-level router composition.
-   Tests напрямую доказывают service-level contracts там, где route tests используют mocks.

## Паттерн Controller–Service–Store

Каждый домен следует трёхслойному разделению:

1. **Routes** (`domains/<domain>/routes/<domain>Routes.ts`) — тонкие Express route definitions (извлечение параметров, коды ответов, делегирование controller-у).
2. **Controller** (`domains/<domain>/controllers/<domain>Controller.ts`) — функции-обработчики, валидирующие input, вызывающие services/stores и формирующие ответы.
3. **Store** (`persistence/<domain>Store.ts`) — raw SQL queries через `DbExecutor.query()` с параметризованными bindings.

### `createMetahubHandler()`

Фабрично-сгенерированный handler, оборачивающий каждое metahub-scoped действие controller-а:

-   Получает `userId` из request-а.
-   Получает request-scoped `DbExecutor` (с RLS context).
-   Выполняет `ensureMetahubAccess()` permission check.
-   Предоставляет `MetahubHandlerContext` (`req`, `res`, `userId`, `metahubId`, `exec`, `schemaService`) обработчику.

```ts
const handle = createMetahubHandler(getDbExecutor)
router.post('/metahub/:metahubId/entities', handle(entityInstancesController.create, { permission: 'editor' }))
```

### Иерархия доменных ошибок

`MetahubDomainError` — базовый класс с `statusCode`, `code` и опциональным `details`:

| Подкласс                                | Статус | Код                            |
| --------------------------------------- | ------ | ------------------------------ |
| `MetahubMigrationRequiredError`         | 428    | `MIGRATION_REQUIRED`           |
| `MetahubPoolExhaustedError`             | 503    | `CONNECTION_POOL_EXHAUSTED`    |
| `MetahubSchemaLockTimeoutError`         | 503    | `SCHEMA_LOCK_TIMEOUT`          |
| `MetahubMigrationApplyLockTimeoutError` | 409    | `MIGRATION_APPLY_LOCK_TIMEOUT` |

### Пагинация запросов

`paginateItems(items, { limit, offset })` обеспечивает in-memory пагинацию с `{ items, pagination: { limit, offset, total, hasMore } }`. Валидация входных данных использует `validateListQuery()` с Zod schema.

### Экспорт/импорт снимков

| Метод  | Путь                                                            | Описание                                          |
| ------ | --------------------------------------------------------------- | ------------------------------------------------- |
| `GET`  | `/api/v1/metahub/:id/export`                                    | Экспорт полного метахаба как JSON-конверта снимка |
| `POST` | `/api/v1/metahubs/import`                                       | Импорт конверта снимка как нового метахаба        |
| `GET`  | `/api/v1/metahub/:id/publication/:pubId/versions/:verId/export` | Экспорт снимка версии публикации                  |
| `POST` | `/api/v1/metahub/:id/publication/:pubId/versions/import`        | Импорт снимка как новой версии публикации         |

Конечные точки импорта проверяют целостность конверта (хеш SHA-256), глубину вложенности, защиту от загрязнения прототипа и лимиты количества сущностей. Подробнее в [руководстве по экспорту и импорту снимков](../../../docs/ru/guides/snapshot-export-import.md).

## Идентичность реестра пакетов

-   Строки реестра идентифицируют workspace wrapper по их собственной версии в реестре (например, `@universo-react/colyseus-server@0.1.0`). Версия в реестре не зависит от версии обёрнутой upstream-библиотеки (например, `@colyseus/core@0.17.50`) и не должна подниматься в зеркальность upstream-релизам.
-   Встроенные пакеты сидируются через platform bootstrap миграции на чистой базе данных; изменение seed-контента поднимает построчный `_upl_version` вместо перезаписи идентичности пакета.
-   Восстановление снимка разрешает каждый пакет снимка по точному совпадению `(packageName, version)` среди активных строк реестра и завершается по fail-closed, если такая идентичность не зарегистрирована.

## Development

```bash
pnpm --filter @universo-react/metahubs-backend lint
pnpm --filter @universo-react/metahubs-backend test
pnpm --filter @universo-react/metahubs-backend build
```

## Related References

-   [Стандарт доступа к базе данных](../../../docs/ru/architecture/database-access-standard.md)
-   [Чеклист ревью кода базы данных](../../../docs/ru/contributing/database-code-review-checklist.md)
-   [Создание пакетов](../../../docs/ru/contributing/creating-packages.md)
-   [MIGRATIONS-RU.md](MIGRATIONS-RU.md)

## Интеграционные тесты

Интеграционные тесты целостности записей (защита REF-ссылок, уникальность semantic-ключей) выполняются на реальном PostgreSQL при заданной переменной `DATABASE_TEST_URL`:

```bash
DATABASE_TEST_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres pnpm test:records-integration
```

Без переменной набор пропускается, как и остальные `.integration.test.ts` в этом пакете.

## Related Packages

-   `@universo-react/database` для владения Knex runtime и фабрик executor-ов.
-   `@universo-react/migrations-core` и `@universo-react/migrations-catalog` для planning миграций и lifecycle tracking.
-   `@universo-react/schema-ddl` для runtime-генерации схем и DDL execution.
-   `@universo-react/applications-backend` для downstream ownership runtime sync приложений.

## License

Omsk Open License
