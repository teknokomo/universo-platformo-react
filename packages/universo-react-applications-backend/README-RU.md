# @universo-react/applications-backend

Бэкенд-пакет для applications, connectors, memberships, runtime sync и orchestration release bundle в Universo Platformo.

## Overview

Этот пакет владеет слоем metadata и runtime coordination на стороне приложений.
Он экспортирует authenticated CRUD routes, application membership guards, connector flows, runtime schema sync routes и endpoints экспорта/применения release bundle.

## Граница извлечения MMOOMM

Platformo владеет realtime authentication, matchmaking, transport, database/ledger adapters и runtime hosting. Product Schema classes, room policy и optional generic Editor scene metadata projector загружаются через trusted versioned Node-side adapter boundary; продуктовые исходники MMOOMM не компилируются в этот пакет. Startup проверяет точные origin/revision или local path, artifact SHA-256, product/version, policy/protocol versions и Schema fingerprint до регистрации.

## Architecture

-   Доменные routes и persistence helpers используют SQL-first доступ через `DbExecutor` или `SqlQueryable`.
-   Аутентифицированные request flows используют Tier 1 request-scoped executors с RLS-контекстом.
-   Admin, bootstrap и background flows используют Tier 2 pool executor-ы из `@universo-react/database`.
-   Raw Knex разрешён только внутри package-local Tier 3 DDL boundary в `src/ddl/index.ts`.
-   Mutation helpers используют `RETURNING id` и fail closed, если затронуто ноль строк.

## Main Responsibilities

-   Управлять applications, connectors, memberships и publication links.
-   Управлять макетами на стороне приложения, включая lineage metahub, application-owned copies, defaults, activation и activity виджетов.
-   Владеть transactional Object commands для `recordBehavior`: атомарная нумерация записей, переходы `post` / `unpost` / `void`, lifecycle hooks и проверки неизменяемости опубликованных записей.
-   Применять declarative `beforePost` module movements через generic Ledger service внутри posting transaction.
-   Экспортировать generic runtime Ledger metadata, fact append/reversal, fact listing и projection query routes для стандартных `ledger` entities, не превращая Регистры в обычные row-CRUD sections.
-   Выполнять опубликованные runtime modules через fail-closed server bridge, который переиспользует runtime row helpers, workspace context и permission maps.
-   Экспортировать `ctx.ledger` для runtime modules только при объявленных capabilities `ledger.read` или `ledger.write`.
-   Экспортировать runtime sync, diff и release-bundle routes для managed application schemas.
-   Выполнять строгие транзакционные команды трактовочной сети для одной системной Структуры, шаблонов, прикрепления Материалов и создания/перемещения ячеек Матрицы. Для сохранения и создания из шаблона нужны права создания и редактирования, для метаданных — редактирования, для удаления — удаления; несовпадение Приложения или рабочего пространства отклоняется. При копировании создаются новые UUID v7 строк, ячеек и Материалов, Связи и файлы не клонируются, а обычные внешние URL сохраняются только как созданные пользователем значения внутри скопированного `Body` Материала.
-   Хранить последнюю базовую конфигурацию виджета метахаба в nullable-поле `_app_widgets.source_config`. Администраторы приложения могут атомарно сбросить эффективную конфигурацию с оптимистической блокировкой, а удалённый исходный виджет не восстанавливает устаревшие настройки.
-   Сохранять schema sync state в `applications.obj_applications` через SQL-first stores.
-   Хранить runtime release metadata в той же центральной sync-state surface.
-   Переиспользовать shared guards, identifier helpers и query helpers из стандартных database packages.

## Рабочие пространства, публичный доступ и лимиты

-   Приложения создаются как `closed` или `public`; владельцы и администраторы могут позже изменить видимость в настройках приложения.
-   Runtime bootstrap поддержка workspace-схем создаёт таблицы поддержки, сеет роли `owner` и `member` и регистрирует личное (`Main`) рабочее пространство владельцу и каждому текущему участнику.
-   В двухуровневой модели каждый активный участник приложения получает базовую роль `member` в каждом активном общем (не личном) рабочем пространстве, а личные пространства остаются изолированными с явными email-приглашениями. Строки владельца всегда побеждают за счёт частичного арбитра уникальности.
-   Владелец может конвертировать своё личное рабочее пространство на месте в общее через `POST /api/v1/applications/:applicationId/runtime/workspaces/:workspaceId/convert` (только владелец). Конвертация необратима: `workspace_type` становится `shared`, `personal_user_id` обнуляется, маркер `converted_from_user_id` предотвращает повторное дублирование личного пространства, записи/связи/настройки/идентификатор и строки участия остаются без изменений (без создания второго пространства), а запись аудита (`personal_to_shared_conversion`) обязательна — сбой зачисления участников или аудита откатывает всю транзакцию.
-   Уходящие участники теряют только базовые строки `member` общих пространств; приглашения внутри чужих личных пространств остаются неактивными. Участник, держащий единственную строку `owner` любого активного общего пространства, не может покинуть приложение (`APPLICATION_MEMBER_WORKSPACE_OWNERSHIP_REQUIRED`, HTTP 409) до передачи владения или удаления пространства.

### Гостевые попытки тестов

`createPublicApplicationsRoutes()` предоставляет анонимную анкету и серверный lifecycle попытки теста. Для старта нужны настроенные поля анкеты, оба согласия и ключ идемпотентности клиента; анонимный участник получает только текущий вопрос без правильных ответов и ключей оценки.

Маршруты `POST /public/a/:applicationId/runtime/attempts/start`, `GET /public/a/:applicationId/runtime/attempts/:attemptId`, `POST /public/a/:applicationId/runtime/attempts/:attemptId/continue`, `PUT /public/a/:applicationId/runtime/attempts/:attemptId/answers` и `POST /public/a/:applicationId/runtime/attempts/:attemptId/finalize` хранят фазу, текущий блок, дедлайн таймера, ответы и результат. Таймер идёт на страницах блоков по умолчанию, а конфигурация теста может его останавливать; нумерация вопросов бывает сквозной или внутри блока. Одношаговый маршрут отправки старого формата удалён: связанное приложение нужно опубликовать с актуальным runtime-шаблоном.

## Economy Runtime

Runtime-маршруты экономики MMOOMM смонтированы под `/applications/:applicationId/runtime/economy` (`createRuntimeEconomyController`):

-   `GET .../economy/summary` — серверная агрегация баланса кошелька, груза, вместимости, рыночных цен, последних операций и близости к станции (`readLimiter`). Первый вызов также создаёт кошелёк и проводит однократный StarterGrant (1000 CR / 10 кг руды) под advisory-локом на (пользователь, валюта).
-   `POST .../economy/sell` и `POST .../economy/buy` — серверно-авторитетные сделки (`writeLimiter`, требуется `editContent`); server-owned поля тела отклоняются с 422 до любой работы с БД.
-   Близость к станции резолвится сервером через read-only room-мост; `Idempotency-Key` (UUID v7) работает через `applications.obj_economy_idempotency` (sha256-хэш ключа, UNIQUE по `(application_id, user_id, key_hash)`, HMAC-fingerprint тела, тот же ключ + то же тело → replay, тот же ключ + другое тело → 409 `ECONOMY_IDEMPOTENCY_CONFLICT`).
-   Контракт постинга: операция создаётся и постится через общий posting core в одной транзакции; движения формирует авторский постинг-модуль, подключённый через `recordBehavior.posting.moduleCodename` с `targetLedgers` на оба регистра.
-   Ошибки используют стабильный набор `ECONOMY_*` кодов со статусами 404/409/422/500; тела ошибок несут только `{ error, code }`.

### Mining Runtime

Mining MVP MMOOMM (TZ DOC-2026-006) добавляет два маршрута в тот же контроллер:

-   `GET .../economy/mining/state` — снимок пояса для клиентского опроса: коды/имена/позиции/масштабы астероидов, остатки, округлённые до 0.1 кг, статусы `Active`/`Depleted` и значения `MiningConstants` (auth-only, `readLimiter`).
-   `POST .../economy/mining/fire` — серверно-авторитетный выстрел (`writeLimiter`, `editContent`): тело несёт только `asteroidCode` (отсутствие/неверность → 400 `MINING_INVALID_TARGET`; server-owned/неизвестные поля → 422 `MINING_INVALID_PAYLOAD`). Поток проверяет летную сессию через read-only room-мост, блокирует строку астероида (`SELECT … FOR UPDATE`) и перепроверяет остаток, валидирует эффективный радиус по TZ §9.2, применяет per-user cooldown (advisory-лок `mining:<appId>:<userId>` + проба последней Mine-операции, включая мягко удалённые строки), считает 1–3 неравномерных куска на сервере и выполняет ОДНУ транзакцию: создание `Mine`-операции → постинг через авторский модуль (группа движений только в `InventoryLedger`, `Cost = 0`, без движения кошелька) → условный UPDATE остатка/статуса/`LastMinedAt` с `RETURNING` и fail-closed.
-   `OperationKind`/`AsteroidCode` — аддитивные server-owned STRING-поля, штампуемые на каждой новой операции (TZ §10.3); постинг-модуль ветвится по kind и сохраняет legacy-эвристику для строк до появления поля. Идемпотентность переиспользует store торговли с kind `mine` в fingerprint — новых таблиц и миграций нет.

## Database Access Rules

-   Чтения в application-домене используют `_upl_deleted = false AND _app_deleted = false`.
-   Динамические identifiers проходят через `qSchema`, `qTable`, `qSchemaTable` или `qColumn`.
-   Доменный SQL остаётся schema-qualified и parameterized через `$1`, `$2` и последующие bind-параметры.
-   Route handlers выбирают executor tier на boundary-уровне вместо прямого импорта Knex.
-   DDL helpers остаются изолированными от route и store кода даже когда runtime sync требует schema generation.

## Runtime Sync Model

-   Publication-driven sync и file-bundle install разделяют один и тот же schema sync engine.
-   Успешный sync записывает `schema_status`, `schema_snapshot` и `installed_release_metadata` в `applications.obj_applications`.
-   Sync макетов сохраняет application-owned layouts, помечает локально изменённые metahub layouts как conflicts вместо перезаписи и сохраняет excluded metahub layouts исключёнными при следующих sync.
-   Активные runtime module codenames уникальны в scope `(attached_to_kind, attached_to_id, module_role, codename)`, а sync чинит scoped index для существующих схем.
-   Advisory locking сериализует sync work для каждого application до начала schema changes.
-   Состояния maintenance и error сохраняются через тот же центральный store contract.

## Package Surface

-   `createApplicationsRoutes(...)` монтирует CRUD, connector, membership и runtime-sync routes.
-   Route surface теперь включает public join/leave flows и settings endpoints для per-workspace object limits.
-   Runtime Ledger endpoints монтируются под `/applications/:applicationId/runtime/ledgers` и держат append/reverse/query behavior отдельно от generic Object row CRUD.
-   Application layout endpoints монтируются под `/applications/:applicationId/layouts` и `/applications/:applicationId/layout-scopes`.
-   `initializeRateLimiters()` подготавливает package-level rate limiting до создания routes.
-   Persistence helpers в `src/services/` и `src/persistence/` образуют SQL-first write/read seams.
-   Platform migration definitions остаются в package migration surface, а не в route handlers.

## Архитектура контроллеров

Route files делегируют domain controllers, которые инкапсулируют логику обработчиков:

-   **`applicationsController.ts`** — CRUD приложений, управление членством, операции с runtime rows.
-   **`connectorsController.ts`** — CRUD коннекторов и управление publication links.
-   **`syncController.ts`** — runtime schema sync, diff и release-bundle операции.
-   **`applicationLayoutsController.ts`** — scopes макетов приложения, layout CRUD/copy и mutations виджетов макета.

### `asyncHandler()`

Express middleware wrapper, перехватывающий rejected promises и передающий ошибки в `next()`:

```ts
import { asyncHandler } from '../shared/asyncHandler'
router.get(
    '/apps',
    asyncHandler(async (req, res) => {
        /* ... */
    })
)
```

### `runtimeHelpers.ts`

Общие helpers для runtime row controllers: валидация запросов, разрешение executor-ов, проверки схем и форматирование ответов — извлечены из inline route logic (~920 строк, 60+ экспортов).

## Development

```bash
pnpm --filter @universo-react/applications-backend lint
pnpm --filter @universo-react/applications-backend test
pnpm --filter @universo-react/applications-backend build
```

## Related References

-   [MIGRATIONS.md](MIGRATIONS.md)
-   [MIGRATIONS-RU.md](MIGRATIONS-RU.md)
-   [Стандарт доступа к базе данных](../../../docs/ru/architecture/database-access-standard.md)
-   [Чеклист ревью кода базы данных](../../../docs/ru/contributing/database-code-review-checklist.md)

## Related Packages

-   `@universo-react/applications-frontend` для UI управления приложениями.
-   `@universo-react/database` для владения Knex runtime и фабрик executor-ов.
-   `@universo-react/utils` для нейтральных executor/query helper контрактов.
-   `@universo-react/schema-ddl` для runtime-генерации схем и выполнения diff.

## License

Omsk Open License

-   Изменения Матрицы выполняются агрегатными командами: общая замена TABLE и изменение подписей осей через универсальные API отклоняются с `INTERPRETATION_NETWORK_MATRIX_AGGREGATE_COMMAND_REQUIRED`, чтобы корректно очищать Материалы и сохранять согласованность подписей.
