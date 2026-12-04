# Metahubs Backend (@universo-react/metahubs-backend)

Backend package for metahub design-time resources, publication metadata, template seeding, and controlled runtime schema orchestration.

## Overview

This package owns the design-time side of the platform: metahubs, branches, direct-standard metadata kinds through entity-owned routes, field definitions, fixed values, records, layouts, settings, templates, publications, and migration-control routes.
It combines SQL-first domain services with isolated DDL boundaries, template seeding, publication export flows, and metahub-specific runtime schema coordination.

## MMOOMM Extraction Boundary

This package remains the owner of PlayCanvas scene/script/sourcefile persistence, atomic binding reconciliation, snapshot enveloping and publication. MMOOMM owns product authoring sources, the declarative generator plan, and MMOOMM runtime scene metadata derivation. A verified adapter may project metadata from neutral entity summaries that contain no components or script bindings; without that optional projector, scene metadata remains opaque and unchanged. Scene JSON remains the only script-binding authority.

## Architecture

-   Domain routes and services use `DbExecutor` or `SqlQueryable` instead of raw Knex builders.
-   Branch-schema reads and writes respect the metahub active-row predicate `_upl_deleted = false AND _mhb_deleted = false`.
-   Tier 3 raw Knex stays isolated in the package DDL seams and schema-ddl integration paths.
-   Publication-driven application sync is composed through package boundaries instead of duplicating runtime ownership here.
-   Service-level mutations fail closed and use `RETURNING` when row confirmation matters.

## Direct Standard Kind Contract

-   Standard metadata entity types use direct kind keys: `hub`, `page`, `object`, `set`, `enumeration`, and `ledger`.
-   Standard entity type definitions are stored rows in each metahub schema. Runtime services do not synthesize missing standard definitions from code.
-   Template presets are the only bootstrap source for standard type components, UI config, and resource surface metadata.
-   Standard rows cannot be created or deleted through the generic entity type API. Safe updates are limited to presentation and resource surface localized titles; structural component/config/route changes fail closed.
-   Platform-provided standard metadata requests enter through the entity-owned top-level routes and reuse entity-owned child controllers under `domains/entities/**`.
-   Template presets and default instances stay on direct standard kind keys instead of `custom.*-v2` aliases.
-   Publication, runtime, and schema seams classify standard metadata from stored entity definitions instead of V2-specific compatibility aliases.

## Entity Resource Surface Labels

-   Shared Resources tab labels are owned by entity type metadata: `ui.resourceSurfaces[].title` stores VLC content for EN/RU and other locales.
-   `titleKey` is accepted only as a compatibility fallback. New standard presets store user-visible labels as localized entity metadata.
-   Publication snapshots include `entityTypeDefinitions`, so resource surface labels survive export/import and release bundle creation.
-   Application executable schema generation uses structural `snapshot.entities`; label-only resource surface edits affect metadata hashes but must not create DDL changes.

## LMS Template Contract

-   The built-in `lms` template is entity-first: classes, students, content projects, resources, courses, course sections, course items, learning tracks, track stages, track steps, quizzes, assignments, events, certificates, reports, knowledge spaces, development plans, access links, progress, enrollments, sharing/star/recent/trash projections, supporting enumerations, and Object-backed ledgers are ordinary seeded metadata entities.
-   LMS ledgers are exported as metadata with `config.ledger`; operational ledger facts are not exported as normal Object runtime rows.
-   The default LMS layout uses the shared dashboard shell (`menuWidget`, `appNavbar`, `header`, `detailsTitle`, `detailsTable`) instead of binding global LMS-only module, statistics, or QR widgets.
-   LMS navigation uses the generated `menuWidget` source, which derives destinations from the current layout-capable Entity types. `LearnerHome` remains a Page with its own scoped layout; the menu stores no page IDs, item list, or startup target.
-   Learning Content layouts use generic runtime widgets and datasource contracts, including `records.union` for unified libraries and deleted-row queries for trash views.
-   Guest assessments are entity-backed: `Quizzes` owns ordered `Blocks` and `Questions` tables, quiz-level timer and numbering settings, and the `Questions.BlockKey` sibling selector. Block keys are hidden UUID v7 values validated against their target rows; attempts persist their current phase and server-tracked timer state. Timers run across block introductions by default and can be paused per quiz; question numbering is global by default and can be block-relative. `AccessLinks` owns guest intake and availability. The template defaults first and last name requirements on and CAPTCHA off; `QuizAttempts` and `QuizResponses` hold server-persisted attempts, answers, and outcomes, with `QuizAttemptResults` as the seeded report.
-   Snapshot export/import tests assert that the committed LMS fixture does not reintroduce removed global dashboard widgets, demo dashboard surfaces, or metahub-level widget modules.

## Interpretation Network Template Contract

-   The dedicated Interpretation Network template composes the existing Hub, Object, Page, Set, and Enumeration presets; it does not add a platform entity kind.
-   Its `interpretationNetworkWorkspace` widget carries the canonical Structure mode and peer Matrix views through `structureMode`, `allowedMatrixViews`, and `defaultMatrixView`, validated by `@universo-react/types`.
-   `templatePanel.showInStructureList` and `templatePanel.showInMatrix` are canonical metahub defaults and both start as `true`. Applications may override or reset those materialized widget values; workspaces do not override them. With both `false`, templates remain workspace data without a published template UI.
-   The metahub owns these seeded defaults. A materialized Application may override them for one deployment, while workspace users create Structures, cells, Relations, Materials, and table templates.
-   `Structure.SystemKey`, `TableTemplate.MaterialPolicy`, and `Material.TemplateOwnerId` are hidden server-owned runtime fields used by the single-system Structure and transactional template copy/cleanup commands. Matrix `MaterialRef` is server-owned and may only be changed through the aggregate Material workflow; `uiConfig.runtimeReadable: true` opts this object reference into scoped runtime row reads without making it writable or user-visible.
-   Template and fixture contract tests require a coherent non-empty subset of `table`, `horizontalRows`, and `verticalTree`, with an allowed default, and reject unrelated demo or configuration-specific widgets.
-   Matrix records expose user-authored `RowLabel`, `ColLabel`, `CellValue`, and multiline `CellDescription`; UUID v7 identity, parent/axis keys, and persisted order remain system-owned.
-   The change is configuration-only: the schema version, template version, and minimum structure version are not increased.
-   User-facing setup and authoring documentation is maintained in `docs/en/interpretation-network/` and `docs/ru/interpretation-network/`; localized screenshots must be regenerated from the imported snapshot before accepting template-facing documentation changes.

## MMOOMM Economy Template Contract

-   The canonical MMOOMM application carries its economy model as generator-authored metadata created through the standard metahub surfaces, not as template presets: `Nomenclature`, `Wallet`, and `Operation` objects, the `OperationType` and `Unit` enumerations, the `EconomyConstants` set, and the `WalletLedger`/`InventoryLedger` registers authored as object-kind entities with `config.ledger` (registrar-only, append-only, `day`-period projections).
-   The posting brain is authored data, not platform code: the `mmoomm-economy-posting-module` server module is created through the Modules tab and attached to the `Operation` object, and its `@OnEvent('beforePost')` handler composes the WalletLedger/InventoryLedger movements for the StarterGrant, Sell, and Buy operations. The platform stays kind-agnostic about registers.
-   Snapshot export retains the entities, the module source, and the ledger configurations together with the rest of the MMOOMM model; the fixture contract asserts their presence (posting target ledgers, posting-module attachment, projection codenames) so contract and drift checks fail loudly on regression.

## Layout Zone Settings

-   Layout config carries neutral metadata through the shared `__layout` envelope;
    renderer config parsers never receive that reserved namespace.
-   The layout service resolves registry defaults, global/base values, and sparse
    same-template overlay values independently from widget appearance config.
-   Typed zone-setting update/reset routes reuse the existing `manageMetahub`
    permission, graph lock, positive layout version check, parameterized SQL,
    and `RETURNING` confirmation. Snapshot export retains semantic settings and
    excludes application-only source baselines.

## Messenger App Layout Contract

-   Layout create, update, copy, seed, export, and restore use the shared `messenger-app` template key and the existing neutral `__layout` envelope; the renderer config is strict and currently empty.
-   The canonical physical zones are `top`, `center`, and `bottom`. New global Messenger App layouts seed an active shell `header` in `top` and an active `detailsTabs` widget in `center` with a localized Overview tab. Authors can replace or extend these seeded widgets through the existing layout editor.
-   Widget availability and placement come from `@universo-react/types`' single template/widget registry. `supportsDashboardWidgets` is only a capability hint; a Messenger App placement must also satisfy its template policy and the public runtime's read-only projection contract.
-   Public Messenger rendering is handled by the Applications runtime's template-aware, read-only projector. The shared Dashboard DTO remains a separate contract; it does not grant Messenger widget access or expose raw Entity data.
-   Messenger layout metadata reuses existing layout and widget snapshot collections. This change adds no database migration or parallel template registry.

## Entity-backed Marketing Page widgets

-   The registry declares each Entity-backed Marketing slot, its supported <code>semantic-key</code>, <code>record-set</code>, or <code>relation-set</code> selector, cardinality, compatible Components, registered projection, and source-authoring capabilities. Placement bindings are persisted as reserved Metahub layout metadata, separately from renderer configuration.
-   The binding service validates slot and selector semantics, source scope, compatible Entity/Component records, relation targets, and registered projections under the layout graph lock. It applies optimistic version checks and commits a complete binding change atomically. Endpoint details remain an implementation contract; clients should use the published UI/API contract rather than infer request shapes from this overview.
-   Hero and Image record duplication validates and copies the source Object record, rewrites its registered semantic-key binding, and creates the new placement in one request-scoped transaction. A failed placement (including an optimistic-version conflict) rolls back the copied record. The route requires both `manageMetahub` and `editContent`.
-   SQL-first stores enforce active Entity/Component compatibility, semantic-key and relation integrity, bounded source/record queries, and deletion/schema-mutation protections. Routes use the request-scoped executor and do not issue direct Supabase or Knex calls.
-   Authenticated runtime resolves records within the authorized Metahub scope. Public runtime uses a separate loader for ready published data and returns a validated, bounded allowlist DTO without binding metadata, physical row identity, or arbitrary Entity fields.
-   Snapshot validation checks selected record values, required EN/RU content, safe Marketing JSON formats, and relation-set REF membership before publication, restore, import, activation, or sync. Record create/update also rejects malformed values for the registered Marketing action/media formats.
-   Application source state preserves trusted bindings separately from editable presentation and placement state so synchronization, reset, hashing, and conflict checks cannot silently detach a required source-owned slot.
-   The canonical data model is documented in [Entity-backed widgets](../../docs/en/architecture/entity-backed-widgets.md) and the [Marketing Page Template](../../docs/en/platform/marketing-page-template.md).

## Main Responsibilities

-   Expose authenticated CRUD routes for design-time metahub resources.
-   Keep design-time module source and bundle surfaces behind `manageMetahub` permission instead of broad member-level reads.
-   Expose public read-only routes for published metahub data.
-   Initialize rate limiters and assemble the full metahubs router tree.
-   Seed platform templates through the unified platform migration flow.
-   Provide metahub migration history, dry-run, apply, rollback, and publication-linked sync seams.
-   Keep DDL orchestration behind dedicated package-local boundaries.

## Database Access Rules

-   Request-visible domain work uses request or pool executors, never direct Knex imports.
-   Dynamic schema, table, and column identifiers go through shared quoting helpers.
-   Domain SQL is schema-qualified and parameterized with PostgreSQL-style bindings.
-   Copy, delete, restore, and reorder flows must preserve active-row and fail-closed contracts.
-   Active design-time module codenames are unique only inside the attachment scope tuple `(attached_to_kind, attached_to_id, module_role)`.
-   Package-local DDL helpers are the only valid place for raw Knex and schema-ddl transport wiring.

## DDL And Publication Boundaries

-   Native SQL platform migration definitions live in `src/platform/migrations/`.
-   Runtime schema generation, diffing, and rollback primitives come from `@universo-react/schema-ddl`.
-   The package consumes the shared runtime from `@universo-react/database`; it does not own a private Knex singleton.
-   Publication routes may trigger downstream application sync seams, but application runtime route ownership stays in `@universo-react/applications-backend`.

## Router Composition

-   `createMetahubsServiceRoutes()` mounts metahubs, branches, publications, migrations, entity types, entity instances, entity-owned metadata routes for field definitions, fixed values, and records, plus actions, event bindings, layouts, modules, shared entity overrides, settings, and templates.
-   `createPublicMetahubsServiceRoutes()` exposes public published-metahub reads without authentication.
-   Package services and persistence helpers stay reusable outside the top-level router composition.
-   Tests prove service-level contracts directly where route tests use mocks.

## Controller–Service–Store Pattern

Each domain follows a three-layer split:

1. **Routes** (`domains/<domain>/routes/<domain>Routes.ts`) — thin Express route definitions (parameter extraction, response codes, delegation to controller).
2. **Controller** (`domains/<domain>/controllers/<domain>Controller.ts`) — handler functions that validate input, call services/stores, and return responses.
3. **Store** (`persistence/<domain>Store.ts`) — raw SQL queries via `DbExecutor.query()` with parameterized bindings.

### `createMetahubHandler()`

Factory-generated handler that wraps every metahub-scoped controller action:

-   Resolves `userId` from the request.
-   Obtains a request-scoped `DbExecutor` (with RLS context).
-   Runs `ensureMetahubAccess()` permission check.
-   Provides a `MetahubHandlerContext` (`req`, `res`, `userId`, `metahubId`, `exec`, `schemaService`) to the handler.

```ts
const handle = createMetahubHandler(getDbExecutor)
router.post('/metahub/:metahubId/entities', handle(entityInstancesController.create, { permission: 'editor' }))
```

### Domain Error Hierarchy

`MetahubDomainError` is the base class with `statusCode`, `code`, and optional `details`:

| Subclass                                | Status | Code                           |
| --------------------------------------- | ------ | ------------------------------ |
| `MetahubMigrationRequiredError`         | 428    | `MIGRATION_REQUIRED`           |
| `MetahubPoolExhaustedError`             | 503    | `CONNECTION_POOL_EXHAUSTED`    |
| `MetahubSchemaLockTimeoutError`         | 503    | `SCHEMA_LOCK_TIMEOUT`          |
| `MetahubMigrationApplyLockTimeoutError` | 409    | `MIGRATION_APPLY_LOCK_TIMEOUT` |

### Query Pagination

`paginateItems(items, { limit, offset })` provides in-memory pagination with `{ items, pagination: { limit, offset, total, hasMore } }`. Input validation uses `validateListQuery()` with Zod schema.

### Snapshot Export/Import

| Method | Path                                                            | Description                                   |
| ------ | --------------------------------------------------------------- | --------------------------------------------- |
| `GET`  | `/api/v1/metahub/:id/export`                                    | Export full metahub as JSON snapshot envelope |
| `POST` | `/api/v1/metahubs/import`                                       | Import snapshot envelope as a new metahub     |
| `GET`  | `/api/v1/metahub/:id/publication/:pubId/versions/:verId/export` | Export a publication version snapshot         |
| `POST` | `/api/v1/metahub/:id/publication/:pubId/versions/import`        | Import snapshot as a new publication version  |

Import endpoints validate envelope integrity (SHA-256 hash), nesting depth, prototype pollution, and entity count limits. See [Snapshot Export & Import guide](../../../docs/en/guides/snapshot-export-import.md) for details.

The Interpretation Network product snapshot is generated through the Playwright generator on the minimal local Supabase profile. After generation, run the dedicated fixture contract and the repository snapshot-fixture contract; deterministic drift checks must compare normalized generated output with the committed fixture rather than accepting an arbitrary hand-edited JSON file. Documentation screenshots are generated separately from the same imported-snapshot contract and checked with `pnpm docs:interpretation-network:check`.

## Package Registry Identity

-   Registry rows identify workspace wrappers by their own registry version (for example `@universo-react/colyseus-server@0.1.0`). The registry version is independent of the wrapped upstream library version (for example `@colyseus/core@0.17.50`) and must not be bumped to mirror upstream releases.
-   Built-in packages seed through platform bootstrap migrations on a fresh database; a seed-content change bumps the per-row `_upl_version` instead of rewriting package identity.
-   Snapshot restore resolves each snapshot package by exact `(packageName, version)` match against active registry rows and fails closed when the identity is not registered.

## Development

```bash
pnpm --filter @universo-react/metahubs-backend lint
pnpm --filter @universo-react/metahubs-backend test
pnpm --filter @universo-react/metahubs-backend build
```

## Related References

-   [Database access standard](../../../docs/en/architecture/database-access-standard.md)
-   [Database review checklist](../../../docs/en/contributing/database-code-review-checklist.md)
-   [Creating packages](../../../docs/en/contributing/creating-packages.md)
-   [MIGRATIONS.md](MIGRATIONS.md)

## Integration Tests

Record-integrity integration tests (reference guard, semantic-key uniqueness) run against a real PostgreSQL when `DATABASE_TEST_URL` is set:

```bash
DATABASE_TEST_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres pnpm test:records-integration
```

Without the variable the suite is skipped, matching the other `.integration.test.ts` files in this package.

The Marketing widget binding integration gate also starts the minimal local Supabase database and runs the binding SQL-store suite through a real `DbExecutor` before its browser concurrency flow:

```bash
pnpm test:marketing-widget-binding-integration:local-supabase
```

## Related Packages

-   `@universo-react/database` for Knex runtime ownership and executor factories.
-   `@universo-react/migrations-core` and `@universo-react/migrations-catalog` for migration planning and lifecycle tracking.
-   `@universo-react/schema-ddl` for runtime schema generation and DDL execution.
-   `@universo-react/applications-backend` for downstream application runtime sync ownership.

## License

Omsk Open License
