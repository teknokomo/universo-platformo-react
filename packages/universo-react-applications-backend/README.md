# @universo-react/applications-backend

Backend package for applications, connectors, memberships, runtime sync, and release-bundle orchestration in Universo Platformo.

## Overview

This package owns the application-side metadata and runtime coordination layer.
It exposes authenticated CRUD routes, application membership guards, connector flows, runtime schema sync routes, and release-bundle export/apply endpoints.

## MMOOMM Extraction Boundary

Platformo owns realtime authentication, matchmaking, transport, database/ledger adapters and runtime hosting. Product Schema classes, room policy and the optional generic Editor scene metadata projector are loaded through the trusted versioned Node-side adapter boundary; MMOOMM product sources are not compiled into this package. Adapter startup verifies exact origin/revision or local path, artifact SHA-256, product/version, policy/protocol versions and Schema fingerprint before registration.

MMOOMM logistics uses the server-only `MMOOMM_LOGISTICS_TRANSIT_DURATION_MS` setting (default `60000`, valid range `1000`–`604800000`). Runtime command payloads cannot set the duration or command time; Platformo supplies server time and snapshots the configured delivery time when dispatching.

## Architecture

-   Domain routes and persistence helpers are SQL-first and use `DbExecutor` or `SqlQueryable`.
-   Authenticated request flows use Tier 1 request-scoped executors with RLS context.
-   Admin, bootstrap, and background flows use Tier 2 pool executors from `@universo-react/database`.
-   Raw Knex is allowed only inside the package-local Tier 3 DDL boundary at `src/ddl/index.ts`.
-   Mutation helpers use `RETURNING id` and fail closed when zero rows are affected.

## Main Responsibilities

-   Manage applications, connectors, memberships, and publication links.
-   Allow owner/admin visibility changes after creation while keeping workspace mode structural.
-   Expose runtime sync, diff, and release-bundle routes for managed application schemas.
-   Manage application-side layouts, including metahub lineage, application-owned copies, defaults, activation, and widget activity.
-   Manage application-side layout zone settings through typed, owner/admin-only mutations with sparse source inheritance, targeted reset, and optimistic-concurrency checks.
-   Widget placements are registry-owned instances with server-generated UUID v7 identities. Template support, repeatability, shell ownership, container capabilities, parent slots, and graph integrity are validated before mutations; source-managed Entity bindings cannot be forged or rebound as application-owned state.
-   Scoped layouts inherit source-managed Entity bindings from their resolved base placements. Layout synchronization and copy preserve lineage, while removals and resets fail closed when they would detach dependent placements or leave an invalid effective graph.
-   An allowed widget-placement delete soft-deletes only the current layout subtree, never its bound Entity records, and retains source lineage so synchronization preserves local overlay exclusions without duplicating placement identities.
-   Materialize curated runtime menu contracts from `menuWidget` config, including explicit section items, hub/object codename resolution, overflow items, start-page selection, and workspace entry placement.
-   Build generated Dashboard navigation from visible Pages and Hub memberships; an Object appears as a link only when its template metadata explicitly sets `config.runtime.menuVisibility` to `primary`.
-   Own transactional Object commands for `recordBehavior`: atomic record numbering, `post` / `unpost` / `void` transitions, lifecycle hooks, and posted-row immutability checks.
-   Apply declarative `beforePost` module movements through the generic Ledger service inside the posting transaction.
-   Expose generic runtime Ledger metadata, fact append/reversal, fact listing, and projection query routes for standard `ledger` entities without making Ledgers normal row-CRUD sections.
-   Provide a generic runtime report runner for Object-backed report definitions. The runner validates shared report contracts, resolves table and column identifiers from published metadata, parameterizes SQL values, and fails closed for unavailable fields.
-   Execute published runtime modules through a fail-closed server bridge that only exposes non-lifecycle server methods from `rpc.client` modules and reuses runtime row helpers, workspace context, and permission maps.
-   Own strict transactional Interpretation Network commands for single-system bootstrap, template aggregates, Material attachment, and Matrix cell creation/movement while keeping Matrix identifiers and placement fields server-owned.
-   Route Matrix mutations through aggregate commands: generic TABLE replacement and generic axis-label updates fail with `INTERPRETATION_NETWORK_MATRIX_AGGREGATE_COMMAND_REQUIRED` to preserve Material cleanup and axis-label consistency.
-   Enforce Interpretation Network authorization and isolation at the command boundary: template save/instantiate require create+edit, metadata updates require edit, deletion requires delete, and application/workspace mismatches fail closed. Template copies regenerate UUID v7 row/cell/material identities, exclude Relations and file cloning, and only retain ordinary external URLs as authored values inside copied Material `Body`.
-   Keep Interpretation Network documentation evidence tied to the real runtime contract: `pnpm docs:interpretation-network:check` validates localized GitBook pages, generated screenshots, provenance, and no user-facing raw IDs/JSON after backend command or settings changes.
-   Execute authenticated MMOOMM runtime commands through request-scoped generic Object persistence, optimistic row versions, idempotency receipts, and the durable outbox; deliver committed control-lease and gate-transfer events only to the exact authorized realtime room.
-   Expose `ctx.ledger` to runtime modules only when `ledger.read` or `ledger.write` capabilities are declared.
-   Persist schema sync state in `applications.obj_applications` through SQL-first stores.
-   Keep runtime release metadata in the same central sync-state surface.
-   Resolve anonymous published Application runtimes, including Marketing Page and supported Interpretation Network widgets, through the dedicated `/public/applications/:applicationRef/runtime` boundary. The boundary accepts a UUID v7 or validated application alias, never trusts a client workspace id, and returns only bounded renderer allowlists after public/readiness checks.
-   Own deployment-wide application aliases in `applications.obj_application_aliases`, including direct/canonical routing policy, UUID v7 alias identities, reserved-name lifecycle, and transactional primary-alias invariants.
-   Reuse shared guards, identifier helpers, and query helpers from the database standard packages.

## Catalog Visibility and Messenger Bot Bindings

-   `show_in_app_list` controls public Application catalog discovery independently of `is_public`. A public Application with this flag disabled stays directly reachable through its public runtime routes; membership visibility and privileged `showAll` results remain available. The fresh Applications schema defaults the flag to `true`.
-   Catalog visibility changes require the current positive `expectedVersion`. Creation, copying, and successful visibility changes write immutable control-audit rows in the same transaction as the Application mutation.
-   Owner/admins manage manual MAX and Telegram bindings at `/applications/:applicationId/bot-bindings`. The API supports list, create, optimistic-version PATCH, and irreversible DELETE-as-release.
-   A binding has a server-generated UUID v7 and an opaque `short_id` made from 16 cryptographically random bytes encoded as 22-character unpadded base64url. The short id is immutable and globally reserved across released rows; canonical bot usernames are unique per Application and platform across retained rows.
-   `draft`, `active`, and `disabled` are binding states. `disabled` can be changed again before release; release tombstones the binding and permanently reserves its bot identity and short id. Application deletion releases retained bindings and writes their audits in the Application deletion transaction.
-   Binding create, update, status change, release, and Application-deletion release write immutable control-audit records transactionally. Audit values contain event names, changed field names, actor/version metadata, and no bot credentials.
-   Optional `displayName` is a short operator label of at most 120 Unicode code points. The shared API contract and PostgreSQL boundary reject common contact/credential patterns, including phone-like strings written with non-ASCII decimal digits; the field is not a contact directory or a secret store.
-   Bot tokens, Telegram/MAX `initData`, messenger-user identifiers, phone numbers, and email addresses are not accepted or stored. `short_id` is attribution only, never authorization. Anonymous attribution at `/public/applications/:applicationRef/attribution/:shortId` is scoped to that Application and returns only the platform or `null` for unknown, disabled, released, deleted, or non-public bindings.
-   Anonymous Messenger data projectors require `ui_config.publicMessengerSafe: true` on every projected Component. The allowlist is opt-in, remains subject to the existing hidden/private/technical checks, and does not replace review of the values written to an approved field.

## Workspaces, Public Access, and Limits

-   Applications can be created as `closed` or `public`, and owners/admins can later change visibility from Application Settings.
-   Switching a public application back to closed blocks new direct joins and public runtime link resolution while preserving existing members.
-   Applications are created as shells without a workspace toggle. Workspace mode is resolved during connector schema sync from the selected publication-version policy and the connector schema options.
-   Once a successful schema sync enables workspaces for an application, later syncs cannot turn off workspace mode.
-   Runtime schema bootstrap creates workspace support tables, seeds `owner` and `member` workspace roles, and provisions a personal `Main` workspace for the owner and every current member.
-   Workspace mode carries the two-tier access model: every active application member holds a baseline `member` row in every active shared (`non-personal`) workspace, while `personal` workspaces stay owner-isolated with explicit email invitations. Owner rows always win because the partial membership arbiter keeps them.
-   Workspace owners can convert their own personal workspace in place to shared via `POST /api/v1/applications/:applicationId/runtime/workspaces/:workspaceId/convert` (owner-only). The conversion is one-way: `workspace_type` becomes `shared`, `personal_user_id` becomes `NULL`, a `converted_from_user_id` marker prevents later duplicate personal re-provisioning, all business rows/records/links/settings stay untouched (same id, no second workspace), and the workspace id, membership rows, and `is_default_workspace` state are preserved. An audit row (`personal_to_shared_conversion`) is written and failing the enrollment or the audit write aborts the whole transaction.
-   Departing members lose only baseline `member` rows of shared workspaces; invited memberships inside other users' personal workspaces stay inert. A user who holds the only `owner` row of any active shared workspace cannot leave the application (`APPLICATION_MEMBER_WORKSPACE_OWNERSHIP_REQUIRED`, HTTP 409) until ownership is transferred or the workspace is removed.
-   Public workspace-enabled applications do not receive an automatic shared workspace. Public runtime access-link reads resolve only through the non-personal shared workspace that owns the explicit access link or guest session; personal `Main` workspaces are excluded from public link discovery.
-   Adding a new member to an application with initialized workspace runtime support provisions a personal workspace automatically.
-   Leaving an application or removing a member archives the personal workspace instead of hard-deleting business rows.
-   Published runtime workspace endpoints expose paginated workspace/member lists, email-based shared-workspace member invitation for active application members, default workspace switching, and owner-only member removal.
-   Object tables and TABLE child tables become workspace-scoped in runtime schemas, and backend routes enforce per-workspace row limits before inserts and copies.

## Economy Runtime

The MMOOMM economy MVP exposes three runtime routes mounted under `/applications/:applicationId/runtime/economy` (`createRuntimeEconomyController`):

-   `GET .../economy/summary` — server-side aggregation of wallet balance, cargo, capacity, market prices, recent operations, and station proximity (`readLimiter`). It follows the runtime read convention (no content permission) because the payload is server-scoped to `ctx.userId` through ownerOnly projection filters. The StarterGrant operation (1000 CR / 10 kg ORE) is posted once, under the per-(user, currency) advisory transaction lock, only after a complete owner-scoped start selection has been persisted. Summary and first-trade requests before that selection cannot issue the grant.
-   `POST .../economy/sell` and `POST .../economy/buy` — server-authoritative trades (`writeLimiter`) requiring `editContent`. The body is a strict `{ nomenclatureCode, quantity }` schema; server-owned fields (`ownerKey`, `walletId`, `balance`, `price`, `status`) are rejected with 422 before any database work.
-   Station proximity is resolved server-side through the read-only realtime room bridge (`describeFlightContext` → `FixedTickSceneRoom.describeShipForUser`): the ship position is never client-supplied, a missing flight session or a distance beyond `MarketRadiusMeters` fails with `ECONOMY_NOT_AT_STATION`, and a station with `MarketEnabled = false` fails with `ECONOMY_MARKET_DISABLED`.
-   `Idempotency-Key` (UUID v7) gates trades through `applications.obj_economy_idempotency` (platform applications schema, platform migration `1800000000370-CreateEconomyIdempotency.sql.ts`): keys are sha256-hashed and scoped by `UNIQUE (application_id, user_id, key_hash)`, the fingerprint is an HMAC over the validated body, same key + same body replays the stored response, same key + different body returns 409 `ECONOMY_IDEMPOTENCY_CONFLICT`. Rows live 24 hours and are purged on request before the gate and by the 15-minute `economyIdempotencyMaintenance` interval; the response row is written inside the trade transaction.
-   Posting contract: the trade creates the `Operation` row and posts it through the shared posting core in one transaction; ledger movements come from the application-authored posting module wired via `recordBehavior.posting.moduleCodename` with `targetLedgers` covering both registers. Without the module, posting produces zero movements.
-   Failures use the stable `ECONOMY_*` code set mapped to 404/409/422/500 statuses; error bodies carry `{ error, code }` only, with no SQL or internal identifier leakage.

### Mining Runtime

The MMOOMM mining MVP (TZ DOC-2026-006) adds two routes under the same controller:

-   `GET .../economy/mining/state` — the belt snapshot for the client poll: asteroid codes/names/positions/scales, remainders rounded to 0.1 kg, `Active`/`Depleted` statuses, and the `MiningConstants` values (auth-only, `readLimiter`).
-   `POST .../economy/mining/fire` — a server-authoritative fire (`writeLimiter`, `editContent`): the body carries only `asteroidCode` (missing/invalid → 400 `MINING_INVALID_TARGET`; server-owned/unknown fields → 422 `MINING_INVALID_PAYLOAD`). The flow checks the flight session through the read-only room bridge, locks the asteroid row (`SELECT … FOR UPDATE`) and re-checks the remainder, validates the TZ §9.2 effective radius, enforces the per-user cooldown (advisory lock `mining:<appId>:<userId>` + latest-Mine probe, soft-deleted rows included so deletes cannot bypass it), computes 1–3 uneven chunks server-side, then runs ONE transaction: create the `Mine`-stamped `Operation` → post through the authored module (an `InventoryLedger`-only movement group, `Cost = 0`, no wallet movement) → conditional remainder/status/`LastMinedAt` update with `RETURNING` fail-closed.
-   `OperationKind`/`AsteroidCode` are server-owned STRING fields stamped on every new operation (TZ §10.3). The posting module branches on the explicit `OperationKind` and fails closed for missing or unsupported kinds; it does not infer a grant or market side from amounts for older rows. Idempotency reuses the trade store with the `mine` kind bound into the fingerprint — no new tables or migrations.

## Realtime Product Adapter Boundary

`src/realtime/applicationsRealtimeRuntime.ts` is a thin Colyseus mount facade. Cohesive modules own room option loading, signed auth/access, Schema/movement/simulation, matchmaking and the authoritative room lifecycle; product adapters supply only Schema classes and scoped room policy. Platformo retains identity, permissions, database/ledger access, origin filtering and WebSocket transport.

The trusted Node loader accepts only an owner-approved `git` or `file` source entry from `PRODUCT_RUNTIME_ADAPTER_ALLOWLIST`. Git sources require the exact full commit SHA, exact HTTPS origin and no modified tracked files. Both source kinds require a SHA-256 digest over `package.json`, root adapter files and every declared package file. On Linux, files are read through component-anchored descriptors with `O_NOFOLLOW`, copied into a private snapshot, rehashed and only then imported. The snapshot is removed in `finally`; unsupported platforms or unavailable anchored reads fail closed. No package registry lookup or installation is performed.

Configured adapter startup validates exact product/version/policy/protocol/Schema compatibility before server registration. Product room identity includes a bounded hash of the same descriptor, and signed room options carry the descriptor before `onJoin`. Room policy is invoked for create/join/ship-created/drop/reconnect/leave/message/dispose while Platformo keeps the 30-second reconnect reservation, one ship per user-room, single-process `LocalPresence`, auth and transport ownership.

## Database Access Rules

-   Application-domain reads use `_upl_deleted = false AND _app_deleted = false`.
-   Dynamic identifiers go through `qSchema`, `qTable`, `qSchemaTable`, or `qColumn`.
-   Domain SQL stays schema-qualified and parameterized with `$1`, `$2`, and later bindings.
-   Route handlers choose the executor tier at the boundary instead of importing Knex directly.
-   DDL helpers remain isolated from route and store code even when runtime sync needs schema generation.

## Runtime Sync Model

-   Publication-driven sync and file-bundle install share the same schema sync engine.
-   Successful sync writes `schema_status`, `schema_snapshot`, and `installed_release_metadata` into `applications.obj_applications`.
-   Workspace-enabled applications also persist a workspace contract marker inside the canonical runtime snapshot lineage so incremental sync keeps workspace DDL intact.
-   Layout sync preserves application-owned layouts, marks locally modified metahub layouts as conflicts instead of overwriting them, and keeps excluded metahub layouts excluded on later syncs.
-   Active runtime module codenames are unique per `(attached_to_kind, attached_to_id, module_role, codename)` scope, and sync repairs the scoped index for existing schemas.
-   Advisory locking serializes sync work per application before schema changes begin.
-   Maintenance and error states are persisted through the same central store contract.

## Package Surface

-   `createApplicationsRoutes(...)` mounts CRUD, connector, membership, and runtime-sync routes.
-   `createPublicApplicationsRoutes()` mounts anonymous access-link, guest-session, guest-runtime, and assessment-attempt routes. Quiz sessions require configured intake fields, both legal consents, and a client idempotency key. The earlier `displayName` request remains supported for non-quiz content links only. `createRuntimeGuestController()` resolves access links and starts, resumes, saves, and finalizes guest attempts; the server persists the attempt deadline, answers, and result.
-   Guest assessment submission uses the explicit attempt lifecycle: `POST /public/a/:applicationId/runtime/attempts/start`, `GET /public/a/:applicationId/runtime/attempts/:attemptId`, `POST /public/a/:applicationId/runtime/attempts/:attemptId/continue` for block introductions, `PUT /public/a/:applicationId/runtime/attempts/:attemptId/answers`, and `POST /public/a/:applicationId/runtime/attempts/:attemptId/finalize`. Attempt snapshots carry the current phase and block, server-owned timer state, numbering mode, and one current question. The timer continues across introductions by default; a quiz can freeze its remaining time there, and question DTOs never include answer keys. This clean cutover intentionally removes the former one-shot `/runtime/guest-submit` route; applications that called it must be republished with the current runtime template.
-   `createGlobalShortLinksRoutes()` mounts the public `GET /public/l/:slug` resolver and authenticated short-link list/create/release routes. Management requires the target application's `manageApplication` membership role (`owner` or `admin`) or the root `Superuser` bypass. List queries are scoped to their required `applicationId`; release resolves and authorizes the link's target application. Public destinations are typed application entry/sections, published page/object layouts resolved by codename, or validated public LMS access links.
-   `GET /global-short-links/applications/:applicationId/quiz-access-options?locale=en|ru` and `GET /global-short-links/applications/:applicationId/application-resource-options?locale=en|ru` require `manageApplication` for that requested application. They return only currently available, application-scoped destinations with localized labels.
-   The route surface now includes public join/leave flows, settings endpoints for per-workspace object limits, and runtime workspace settings endpoints under `/applications/:applicationId/runtime/workspaces/:workspaceId/settings`.
-   Alias administration is mounted separately from application CRUD: `GET /application-aliases`, `POST /application-aliases`, `PATCH /application-aliases/:id`, primary/release mutations, and per-application `/applications/:applicationId/aliases` policy routes require the `applicationAliases` capability or the existing root `Superuser` bypass.
-   Anonymous published Application runtime is exposed at `GET /public/applications/:applicationRef/runtime?locale=en|ru`; private, unavailable, and malformed references share a non-enumerating not-found response.
-   Public Marketing widgets resolve registered Entity-backed content through semantic bindings and serialize allowlisted records inside `data.records`. The public Interpretation Network projector returns bounded Structure, Interpretation, Matrix, and Material views through scoped opaque read handles. Neither public DTO exposes storage row IDs or accepts anonymous mutations.
-   Authenticated Dashboard layouts resolve registered Entity and bounded-data bindings into typed `runtimeData` projections. Source access is actor/workspace-scoped, result limits are server-owned, and runtime rendering does not receive persisted binding envelopes or table/query locators.
-   Runtime Ledger endpoints are mounted under `/applications/:applicationId/runtime/ledgers` and keep append/reverse/query behavior separate from generic Object row CRUD.
-   Application layout endpoints are mounted under `/applications/:applicationId/layouts` and `/applications/:applicationId/layout-scopes`.
-   Application layout mutations, including `POST /applications/:applicationId/layouts/:layoutId/copy`, require the current positive `expectedVersion`; copy reads the layout and widget composition under one optimistic snapshot and returns `409` for stale callers.
-   Workspace setting overrides are filtered by the current application workspace override policy during update and copy flows, and application administrators can manage them without being workspace members. Widget settings use a shared allowlist of Interpretation Network style subkeys, require an active semantic widget target, and expose only delegated settings in the runtime snapshot.
-   Materialized layout widgets retain the latest metahub baseline in nullable `_app_widgets.source_config`; application admins can atomically reset effective widget configuration with optimistic concurrency, and removed source widgets cannot restore stale settings.
-   Materialized layout rows retain source zone-setting baselines separately from local sparse overrides. Sync resolves registry default -> source/base -> local overlay, preserves `keep_local`, and does not include bookkeeping-only baselines in the semantic runtime hash.
-   `initializeRateLimiters()` prepares package-level rate limiting before route creation.
-   Persistence helpers in `src/services/` and `src/persistence/` form the SQL-first write/read seams.
-   Platform migration definitions stay in the package migration surface instead of route handlers.

## Controller Architecture

Route files delegate to domain controllers that encapsulate handler logic:

-   **`applicationsController.ts`** — application CRUD, membership management, runtime row operations.
-   **`connectorsController.ts`** — connector CRUD and publication link management.
-   **`syncController.ts`** — runtime schema sync, diff, and release-bundle operations.
-   **`applicationLayoutsController.ts`** — application layout scopes, layout CRUD/copy, and layout widget mutations.

### `asyncHandler()`

Express middleware wrapper that catches rejected promises and forwards errors to `next()`:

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

Shared helpers for runtime row controllers: query validation, executor resolution, schema assertions, and response formatting — extracted from inline route logic (~920 lines, 60+ exports).

## Ringo Provider History

-   Provider links authorize a consumer Application for the fixed `messaging.conversations` capability and contract version, optionally scoped to a workspace. The standalone provider uses its own Application membership and does not need a self-link.
-   Conversations are stored once under the provider Application and provider workspace. A provider link maps a consumer workspace to one provider workspace, so separate consumer workspace UUIDs can read the same provider history without weakening the consumer workspace check. Each history operation checks the current Application, actor, consumer workspace, active provider mapping (or first-party provider access), and explicit participant membership. Revoking one consumer link denies that consumer without duplicating or deleting provider history.
-   The authenticated route base is `/api/v1`. The Ringo router is mounted under that base and all endpoints below require the platform's existing `ensureAuth` session or bearer authentication. Clients do not send `actorId` or `userId`; the server derives the actor from the authenticated request. `applicationId` is taken from the route and checked against active Application membership. Optional `workspaceId` is a selector only: the server resolves and validates it against the actor's accessible workspaces, and requires an accessible workspace when workspace mode is enabled. Requests use the request-scoped `DbExecutor` so platform RLS context and the explicit SQL authorization predicates apply together.
-   Provider link activation/revocation is an administrative operation and requires `owner` or `admin` membership in both the current consumer and target provider Applications. Every request requires active membership in its current Application and an active conversation participant row. Consumer-side access is granted by the active provider capability link and its workspace mapping; linked consumer users do not also need provider-Application membership. Standalone provider access uses provider-Application membership. A workspace member is not added to a conversation automatically.
-   Provider lists and conversation pages return a localized `providerName`; conversation records include the provider workspace's authorized `workspaceName`, and participant pages include a safe profile `displayName` with a localized fallback. The server uses `senderId` only to resolve `sender: 'self' | 'other'`; message DTOs never return sender IDs or profile names, and message queries do not load profile nicknames. UI must display the supplied names and treat IDs as opaque routing values.
-   Conversation, message, and participant pages use opaque cursors bound to the authenticated app/user/workspace and, for message/participant pages, the conversation. Pass a cursor back only to the same list scope. Pages accept `limit` from 1 to 100 (default 50). Conversations are ordered newest first; messages are ordered by descending sequence; participants are ordered by user UUID. Sends lock the authorized conversation, replay a matching idempotency key without advancing sequence, reject a changed payload for the same key, and persist the next sequence and message in one request-scoped transaction.

### HTTP routes and DTOs

All paths use the `/api/v1` prefix. Query parameters accepted by workspace-scoped endpoints are `workspaceId` (optional UUID v7) and `locale` (`en` or `ru`). List endpoints also accept `cursor` and `limit`.

| Method and path                                                                                           | Request                                                                                                                                                           | Success response                             |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `GET /applications/:applicationId/ringo/providers`                                                        | Query: `workspaceId`, `locale`                                                                                                                                    | `RingoProvider[]`                            |
| `POST /applications/:applicationId/ringo/providers`                                                       | Query: consumer `workspaceId`, `locale`; JSON `{ "providerApplicationId": "<uuid-v7>", "providerWorkspaceId": "<uuid-v7>" }` when provider workspaces are enabled | `201 RingoProvider`                          |
| `DELETE /applications/:applicationId/ringo/providers/:providerApplicationId`                              | Query: `workspaceId`, `locale`                                                                                                                                    | `204`                                        |
| `GET /applications/:applicationId/ringo/conversations`                                                    | Query: `workspaceId`, `locale`, `cursor`, `limit`                                                                                                                 | `Page<RingoConversation>`                    |
| `POST /applications/:applicationId/ringo/providers/:providerApplicationId/conversations`                  | Query: `workspaceId`, `locale`; no body                                                                                                                           | `201 RingoConversation`                      |
| `GET /applications/:applicationId/ringo/conversations/:conversationId/participants`                       | Query: `workspaceId`, `locale`, `cursor`, `limit`                                                                                                                 | `Page<RingoParticipant>`                     |
| `PUT /applications/:applicationId/ringo/conversations/:conversationId/participants/:participantUserId`    | Query: `workspaceId`, `locale`; no body                                                                                                                           | `200 RingoParticipant`                       |
| `DELETE /applications/:applicationId/ringo/conversations/:conversationId/participants/:participantUserId` | Query: `workspaceId`, `locale`                                                                                                                                    | `204`                                        |
| `GET /applications/:applicationId/ringo/conversations/:conversationId/messages`                           | Query: `workspaceId`, `locale`, `cursor`, `limit`                                                                                                                 | `Page<RingoMessage>`                         |
| `POST /applications/:applicationId/ringo/conversations/:conversationId/messages`                          | Query: `workspaceId`, `locale`; JSON `{ "content": "...", "idempotencyKey": "<uuid-v7>" }`                                                                        | `201 RingoSendMessageResult` or `200` replay |

```ts
type Page<T> = { items: T[]; nextCursor: string | null }

type RingoProvider = {
    id: string // UUID v7 provider-link routing ID
    providerApplicationId: string // UUID v7 opaque application routing ID
    providerName: string // localized UI label; display this, never the IDs
    capability: 'messaging.conversations'
    contractVersion: '1'
}

type RingoConversation = {
    id: string // UUID v7 conversation routing ID
    providerApplicationId: string // UUID v7 opaque routing ID
    providerName: string // localized UI label
    workspaceName: string | null // authorized workspace display name
    lastSequence: string // decimal BIGINT
    createdAt: string // ISO timestamp
}

type RingoParticipant = {
    userId: string // UUID v7 opaque routing ID
    displayName: string // profile nickname or localized generic label
    joinedAt: string
}

type RingoMessage = {
    id: string // UUID v7 message routing ID
    conversationId: string // UUID v7 conversation routing ID
    sequence: string // decimal BIGINT
    sender: 'self' | 'other' // resolved by the server for the authenticated actor
    content: string
    createdAt: string
}

type RingoSendMessageResult = RingoMessage & { idempotentReplay: boolean }
```

Provider, conversation and message DTOs are strict and match `@teknokomo/platformo-react-contracts/playcanvas/ringo`; the participant DTO is a host-side extension. The host's `PlayCanvasRingoClient` exposes `listProviders({ locale })`, `listConversations({ cursor, limit, locale })`, `createConversation({ providerApplicationId, locale })`, `listMessages({ conversationId, cursor, limit, locale })`, and `sendMessage({ conversationId, content, idempotencyKey, locale })`. The host injects credentials, current `applicationId`, and the validated workspace scope, then maps those calls to the HTTP paths above. Provider/conversation IDs are UUID v7 routing values paired with safe display names; the browser extension receives no workspace IDs, sender IDs, or profile nicknames. Participant management endpoints are host-side operations and are not part of `PlayCanvasRingoClient`.

Creating a conversation explicitly adds only its creator. `PUT .../participants/:participantUserId` is the explicit invite/add action: the caller must already participate; the target must be an active member of the current Application and selected workspace, the provider Application and canonical provider workspace, or another consumer Application/workspace with an active link to that same provider workspace. Repeating the PUT is idempotent; it leaves an active participant unchanged and reactivates a previously revoked participant. The creator may revoke another participant; any active participant may leave by deleting their own participant route. Repeated DELETE is idempotent and returns `204`. Revoked participants immediately lose access to participant lists, history, and sends. No workspace-wide implicit enrollment or separate invitation notification transport is implemented.

The host client sends `idempotencyKey` as a UUID v7 in its request DTO. The HTTP adapter puts it in the JSON body as `{ "content": "...", "idempotencyKey": "<uuid-v7>" }`; no key header is used. Content must contain 1–20,000 characters and cannot be whitespace-only. The same actor, conversation, key, and body replays the original message with its original sequence; reusing the key with different content returns `409 RINGO_IDEMPOTENCY_CONFLICT`.

Validation failures return `400 RINGO_INVALID_REQUEST`; a workspace-enabled Application without a resolved accessible workspace returns `403 RINGO_WORKSPACE_REQUIRED`; unavailable provider access during creation returns `403 RINGO_PROVIDER_ACCESS_DENIED`. Message and participant list routes return an empty page when the conversation is not visible in the current authorized scope; invite, revoke, and send mutations return `404 RINGO_NOT_FOUND` for unavailable or unauthorized resources to avoid resource enumeration. Error DTOs are `{ error, code }`, with `details` additionally present for request-schema validation failures.

## Development

```bash
pnpm --filter @universo-react/applications-backend lint
pnpm --filter @universo-react/applications-backend test
pnpm --filter @universo-react/applications-backend build
```

## Related References

-   [MIGRATIONS.md](MIGRATIONS.md)
-   [MIGRATIONS-RU.md](MIGRATIONS-RU.md)
-   [Database access standard](../../../docs/en/architecture/database-access-standard.md)
-   [Database review checklist](../../../docs/en/contributing/database-code-review-checklist.md)

## Related Packages

-   `@universo-react/applications-frontend` for application management UI.
-   `@universo-react/database` for Knex runtime ownership and executor factories.
-   `@universo-react/utils` for neutral executor/query helper contracts.
-   `@universo-react/schema-ddl` for runtime schema generation and diff execution.

## License

Omsk Open License
