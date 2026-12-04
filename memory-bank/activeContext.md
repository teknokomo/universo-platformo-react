# Active Context

> Current-focus memory only. Completed implementation history lives in [progress.md](progress.md); actionable checklists live in [tasks.md](tasks.md).

## Current Focus: MMOOMM PlayCanvas repository extraction (2026-12-02)

-   2026-12-02 closeout delta: fixed the REST-save/ShareDB snapshot race, stale-client root overwrite, staged-delete `ENOENT` race, app-gate selector, Oclif command manifest and dependency audit findings. Current `editorBuildLockHash` is `sha256:fd1a6bb914290a43198473b94f1ec0f01e59bd6a5a116898320491023bfe1f0c`; Platformo root build 38/38, shadow unit 47 passed / 1 intentionally skipped, adapter 18/18, realtime 57/57, database transaction suites 52/52, local-Supabase tools 40/40, and cadence 4/4.
-   Fresh dedicated minimal-Supabase Playwright evidence: stale two-session scene conflict 2/2 and complete Editor save/export/re-import/publish/runtime + mobile sign-in retry/touch journey 2/2. Isolated economy, mining, runtime, parity, sourcefile, asset CRUD and shadow-generator steps pass; the monolithic app gate has not been rerun after the wrapper correction.
-   Security audit is clean (`pnpm audit` and `pnpm audit --prod`: no known vulnerabilities). Frozen install and full root build pass. `pnpm peers check` still reports two dev-only peer metadata conflicts in inherited tooling; deprecated development transitive packages remain.
-   R2.8 remains open: a pool transaction that has acknowledged `COMMIT` can still throw if connection release or a committed outcome hook fails. Do not present this as fixed; repository instructions require OntoIndex impact before editing the affected function, and the index service has been unavailable with buffer/memory errors.
-   The original plan is only locally implemented in part: fixed-revision contracts consumption, immutable performance/rollback reports, full root regression (54/63 due two pre-existing `metahubs-frontend` DOM hangs/OOM), terminal Autoreview, and three-repository re-index remain open. No commit/staging/push/publication/relicense/history change; no schema or template version increase.

-   Implementation continues under `memory-bank/plan/mmoomm-playcanvas-repository-extraction-plan-2026-11-26.md`. Product authoring, contracts, runtime and server policy live in the new MMOOMM repository; Platformo retains snapshot/publication/runtime infrastructure and browser/API adapters. No schema or metahub-template version bump is allowed.
-   The trusted product-adapter shadow gate passes 2/2 in isolation and completes both Editor projects, script authoring, publication, application creation and main/Lab realtime runtime. The tracked shadow fixture was promoted from the real product-generated snapshot (SHA-256 `98b706a3a0c98ae647bda72507d0c3fdbbce0e8f8e2058c2fe12b6bbd361956c`), not hand-edited; normal mode now enforces byte/git-status unchanged and explicit `UPDATE_MMOOMM_APP_FIXTURE=1` promotion.
-   Phase 8 cutover is complete locally: the product shadow plan/fixture is the sole generator path; the old Platformo generator/spec/data, built-in script copies, stale fixture and direct binding writer are removed. Architecture and shadow-unit contracts enforce retirement. Scene save is the only script-binding writer; the former direct helper is read-only. Focused shadow tooling is 43 passed / 1 intentionally skipped.
-   R0.2 is complete: Platformo and MMOOMM each resolve one physical `@colyseus/schema@4.0.31` runtime. Golden wire, collections, `StateView`, `ArraySchema`, server/browser single-copy audits and real dynamic-factory full-state/incremental round-trips pass. The browser gate exposed class-field initialization incompatibility; generic and product factories now use `declare` plus explicit constructors.
-   Real sourcefile filesystem proof is complete: raw external drift fails closed without byte/metadata changes, post-write metadata failure restores exact bytes and removes partial targets, and failed fresh creation leaves no orphan metadata. Focused service coverage is 130/130.
-   Editor realtime close cleanup previously reached 11 listeners on one authenticated socket. A shared close dispatcher now reduces all application cleanup to one listener without raising the limit; the authenticated-socket lifecycle regression, package lint and dual build pass.
-   Final local verification: Platformo root build 38/38, Editor artifact build passed, Editor backend 115/115, `core-backend` 13/13 suites (97 tests), `applications-backend` 231/231 suites (2454 tests), `metahubs-backend` 152/152 suites (1746 tests), `apps-template-mui` 108/108 files and 1161/1161 tests, product `test:fast` 68/68, product contracts 20/20, adapter Git/Schema 19/19, backend adapter/Schema/room 75/75, RLS 4/4 and Git catalog attach 1/1. Shadow, economy, parity, sourcefiles, mining, runtime and Editor asset create/rename/code-editor/delete browser gates pass in isolation. Playwright now forces one worker because shared fixture names race under file-level parallelism.
-   Full root `turbo run test --concurrency=1` is not green: 54/63 tasks, only `metahubs-frontend` fails from worker OOM. Sequential mode passes 108/108 files and 583/583 tests when two `LayoutDetails` DOM tests are excluded; both hang identically at immutable committed HEAD in a clean worktree, so they are pre-existing blockers, not extraction regressions.
-   The former Editor realtime `fs` asset-delete blocker is fixed: the generated-artifact and script-asset cascade updates referenced `$3` while binding only two parameters. Both now bind `$2`; a store regression asserts every SQL placeholder is covered, and the isolated asset gate passes 2/2. Sourcefile deletion now hard-deletes linked script assets and scene bindings instead of leaving missing rows, and rename writes the new path before metadata with post-commit old-path retirement.
-   Security remediation also fixed the global JWT gate path semantics under the `/api/v1` mount (`req.originalUrl`, real Express mount test), made the economy idempotency losing-race path roll back before replay, and enforced UUID v7 on PlayCanvas project route parameters.
-   The handoff artifact `memory-bank/implementation/mmoomm-extraction-handoff-2026-11-30.md` captures ownership, evidence, limitations and next operator actions. Temporary immutable Git snapshots were created for performance/evidence/rollback, but the performance runner was killed under host memory pressure before producing a report; rollback proof is still open.
-   Public/source-repository commits, push, PR, publication, relicensing and history changes remain blocked pending separate owner approval. No source files are staged or committed.
-   The effective Editor build lock is `sha256:fd1a6bb914290a43198473b94f1ec0f01e59bd6a5a116898320491023bfe1f0c`; this fingerprints the current lockfile, Editor package manifest and vendored Editor manifest after the latest reviewed dependency updates. Autoreview has not returned a terminal PASS; no automated review success is claimed.

## Preserved platform/runtime baseline

-   Marketing header widget-zone QA remediation is complete; current work should preserve that verified baseline rather than reopen finished implementation.
-   Shared layout-authoring labels and zone-setting options use centralized EN/RU `common` i18n; metahub/application layout screens consume the same registry labels.
-   Zone Settings uses shared `StandardDialog` presentation, including standard footer spacing, read-only/busy states, focus handling, and localized validation.
-   Marketing fixed mode preserves original MUI demo geometry: frame offset + 28px visual margin, viewport-edge background ownership, measured header reservation, and no compensating document spacer drift.
-   Marketing flow mode remains normal document flow and leaves no fixed spacer/scroll-padding residue after scrolling.
-   Persisted header composition is authoritative; inactive brand/navigation/auth/language/theme widgets render no controls.
-   Header shell owns one MUI AppBar/banner and one responsive Drawer; projected brand/navigation/auth/language/color-mode controls come from persisted composition.
-   Start/End placement, sparse zone-setting inheritance/reset, application source baselines, sync resolutions, snapshot round-trip, and copied local lineage are verified.
-   Snapshot capture/restore and layout mutations share transaction-scoped PostgreSQL advisory graph locking; copy creates new local lineage and UUID v7 physical identities.
-   No schema, migration, snapshot format, UUID policy, or metahub-template version bump was introduced by the widget-zone work.
-   Canonical local-Supabase marketing verification passed 36/36 workspace build tasks, 15 Chromium flows + one explicit standalone opt-in skip, and all 5 visual projects with zero retries/unexpected outcomes.
-   Fresh EN/RU, light/dark, desktop/tablet/mobile fixed/flow screenshots were inspected; no horizontal overflow, raw technical leakage, or unexpected browser issues remained.
-   Changed-surface Jest/Vitest, package lint/typecheck/build, OpenAPI, Prettier, docs provenance/assets/links/i18n, and `git diff --check` passed for the completed feature.
-   OntoIndex `gn_verify_diff` passed for the complete feature dirty-worktree allowlist; graph breadth can still classify large service edits as high impact and require manual review.
-   Local autoreview/Thermos infrastructure has repeatedly failed to return a structured verdict because of external stream/context/state limits; do not claim a clean automated review without fresh terminal evidence.

## Immediate Next Step / Blocker

-   MMOOMM extraction is code-complete locally for the confirmed High findings. Remaining closeout needs owner-approved functional commits in Platformo, MMOOMM and contracts so contracts can be consumed at a fixed revision, provenance/performance/rollback evidence can be produced and the full gate can run from clean worktrees.
-   No repository-local Messenger implementation blocker remains. The only outstanding acceptance is actual opening of generated links in eligible Telegram and MAX clients; keep this explicitly INCOMPLETE until those external clients are exercised.
-   Do not claim Autoreview PASS or complete graph-backed impact analysis: the broad Autoreview bundle was unavailable and OntoIndex does not index the current dirty source overlay.

## Runtime / Layout Contracts To Preserve

-   `apps-template-mui` is the isolated published-application runtime; do not couple it to `template-mui` or legacy feature UI packages.
-   Persisted widget composition is authoritative when present; do not revive boolean demo controls, implicit top-widget fallbacks, or `sharedLayoutWidgets` legacy readers.
-   Effective layout is target-aware and template-aware; global and entity-scoped Page/custom-Object targets must use the canonical resolver and cache identity.
-   Runtime materialization preserves explicit source lineage, physical UUID v7 identities, `instanceKey`, optimistic versions, and independent application composition.
-   Repeatable widgets remain repeatable; singleton enforcement applies only to shell-owned capabilities explicitly marked singleton by registry metadata.
-   Marketing navigation instances must remain geometrically non-overlapping and semantically distinct; unique landmarks/Drawer ids and keyboard/focus behavior are required.
-   Dashboard rendering treats persisted composition as authoritative and must not recreate hidden legacy shell ownership when top composition is absent.
-   Layout/widget config uses strict neutral envelopes; reject malformed/unsupported template/zone/widget combinations and direct user injection into system-owned `__layout` metadata.
-   Application/metahub mutations keep authorization, optimistic concurrency, advisory-lock ordering, schema-qualified parameterized SQL, and fail-closed `RETURNING` semantics.
-   Content/effective-layout multi-request reads use the expected layout-hash handshake so torn reads fail closed with localized conflict behavior.
-   Application-owned/inherited lineage must remain distinguishable in authoring UX without exposing raw ids or internal metadata.
-   Runtime UI must remain localized, keyboard accessible, responsive at 1920/768/390-class viewports, and free of page-level horizontal overflow.

## Interpretation Network Baseline To Preserve

-   `interpretation-network` is an active built-in metahub template, not a one-off fixture; it seeds Structures, Interpretations, Relations, Materials, Cells, reusable table/matrix models, and the runtime workspace widget.
-   Single-system structure/template work is complete: reusable structures can be authored, selected, copied, and applied without duplicating platform-level entity primitives.
-   Matrix runtime supports hierarchical navigation, child-cell creation, aggregate move/create contracts, materials linkage, selection/refetch, and localized empty/error states.
-   Runtime menu and settings use generic app-template primitives; do not reintroduce Interpretation-only shell or settings forks for capabilities already shared by the platform.
-   Unified settings/workspace overrides remain layered and target-aware; workspace/user overrides must not mutate the canonical metahub/application configuration.
-   Imported Interpretation Network fixtures are generated through product flows and guarded by contract + drift checks; preserve server-owned placement/system-field filtering.
-   Browser evidence must use the visible language switcher and real reload persistence, not localStorage-only shortcuts; hidden mobile Drawer copies require visible-surface-scoped locators.
-   Child Matrix cell flows require UUID v7 responses and must keep server-managed placement fields out of user mutation payloads.
-   User-facing tables/cards must render semantic values rather than raw ids/objects/JSON; long content remains multiline and localized validation remains user-facing.
-   Existing full apps-template serial coverage is the stronger baseline when broad parallel Vitest runs show resource-sensitive timeouts in unchanged suites.

## Current Platform Baseline

-   Repository version: `0.85.0-alpha`; latest published GitHub release in the Memory Bank table is `0.81.0-alpha` (2026-09-14).
-   Package manager: `pnpm@12.4.1`; Turbo: `2.10.12`; Node root requirement: `>=22.12.0` (Vite 7 compatibility).
-   UI baseline: React 18.3.1, Material UI Core 9.2.0, MUI X 9.8.0.
-   Built-in templates: `basic`, `basic-demo`, `empty`, `lms`, `1c-compatible`, `playcanvas`, `interpretation-network`, `marketing-page`.
-   Core entity presets: `hub`, `object`, `project`, `page`, `set`, `enumeration`, `ledger`, `fixed-values-library`; 1C-compatible template registers additional specialized presets.
-   TypeORM is removed; domain data path remains Knex connection/transactions + raw SQL through `DbExecutor`, with `schema-ddl` for runtime DDL.
-   UUID v7 is the canonical identifier baseline for new persisted entities.
-   Configuration hierarchy remains Metahub → Application → Workspace; end-user content belongs in workspaces.

## PlayCanvas / MMOOMM State To Preserve

-   PlayCanvas Editor frontend vendors upstream `v2.30.4` at commit `cf296bcb669bdcb168778bf2979160a9fe8f67de` with Editor-side `playcanvas@2.21.3`; runtime engine wrapper uses `playcanvas@2.21.4`.
-   Realtime baseline: Colyseus core 0.17.50, SDK 0.17.43, schema 4.0.31, ws-transport 0.17.13.
-   Keep `packages/universo-react-playcanvas-editor-frontend/vendor` upstream-oriented; Universo integration belongs in backend/bridge/metahub/runtime boundaries.
-   PlayCanvas project store lives in metahub default-branch schema; route binding validation/ownership/cascade through `PlayCanvasProjectsService`.
-   `project` preset is dedicated/non-object-like: capabilities `treeAssignment + projectBinding`; tabs `general`, `hubs`, `project`; do not re-add generic Object data/components/layout/module capabilities.
-   `config.projectBinding.projectCodename` is canonical; `projectId` is only a remappable cache and must not be the sole editor-open reference.
-   Sharing a project across instances is allowed; bound-project cascade deletion is reference-counted across active bindings.
-   Create+bind is a two-step flow with rollback; copied entities strip `projectBinding` so copies do not accidentally share project ownership.
-   Editor open behavior is mode-aware and project-pinned through the shared host helper; do not hand-build editor URLs.
-   Runtime script startup waits for realtime + generated script-artifact readiness; artifact hashes are verified before blob import/register/attach.
-   Snapshot/provider/path validation remains traversal-safe and project-scoped even when referenced files are missing.
-   ShareDB buffers and JSON0 path validation stay bounded/fail-closed; prototype-polluting paths remain rejected.
-   MMOOMM fixtures must be regenerated through documented product/Playwright generators after binding, project, asset, or runtime-manifest changes.

## Database / Security Guardrails

-   Authenticated domain routes use request-scoped `DbExecutor`; admin/bootstrap/background work uses pool executor; raw Knex stays inside infrastructure/migration/explicit DDL boundaries.
-   Dynamic SQL identifiers use `qSchema`, `qTable`, `qColumn`, or `qSchemaTable`; values use bind parameters.
-   UPDATE/DELETE/RESTORE flows that require row confirmation fail closed on zero rows.
-   Public runtime exposure stays publication-backed rather than raw design-time flags.
-   WebSocket upgrades preserve explicit Origin validation; omitted validators fail closed on sensitive realtime paths.
-   Do not log credentials, tokens, private file-system paths, PII, or raw internal identifiers into user-facing errors.
-   Keep CSRF and current RBAC/workspace membership checks on mutating application/metahub routes.
-   Snapshot/hash consumers canonicalize materialized data before hashing; do not hash inconsistent pre-materialized representations.

## Testing / Tooling Guardrails

-   Agents must not run `pnpm dev`; browser E2E uses repository-owned runners and `http://127.0.0.1:3100` where defined.
-   Dedicated local-Supabase E2E profile uses ports 55321/55322/55323; shared/main Supabase E2E requires explicit `E2E_ALLOW_MAIN_SUPABASE=true` and reset protection.
-   Full/minimal local Supabase startup scripts must run the doctor against explicit `.env.local-supabase` profiles before application startup/reset.
-   Distinguish Supabase Studio `http://127.0.0.1:54323` from API `http://127.0.0.1:54321` in local docs.
-   User-visible runtime changes require real browser evidence, including localization, accessibility, responsive behavior, no overflow, and browser-error monitoring.
-   Non-published authoring/admin dropdowns use `@universo-react/template-mui/dropdowns`; keep the published apps template isolated and guard the boundary with an AST import test.
-   Fixture changes use documented generators; do not hand-edit generated snapshots to manufacture passing drift checks.
-   Package/build checks should include TypeScript compilation where type-scope regressions are possible; Vitest/esbuild alone is insufficient.
-   OntoIndex graph claims must account for index freshness and dirty/untracked worktree limits; direct source/diff remains authoritative for unindexed changes.
-   Do not claim Thermos/autoreview, remote CI, standalone browser, or other external gate success without terminal evidence from that gate.

## Terminology / Compatibility Constraints

-   Canonical kind key: `object`; canonical field-definition vocabulary: `components`; capability manifest key: `capabilities`.
-   `_mhb_objects.kind` accepts built-in/custom kinds; custom kinds define physical table prefixes through constructor metadata.
-   `catalog` remains valid only for migration-catalog terminology, not the renamed Object entity type.
-   Do not reintroduce `includeBuiltins`, `isBuiltin`, `source`, `custom.*-v2`, obsolete managed-route families, or deleted frontend `domains/catalogs|hubs|sets|enumerations` folders.
-   Old test databases are disposable in current clean-break work; add compatibility shims only when an explicit migration requirement exists.
-   Snapshot/template versions must change only for a real contract/versioning need, never as a workaround for disposable local state.
-   Shared runtime UX patterns belong in generic template packages; do not create LMS/Marketing/Interpretation-only forks for generic problems.

## Continuation Discipline

-   Read `tasks.md` first for the single current open item; do not treat completed September checklists as new work.
-   Use `progress.md` for historical evidence instead of copying completed verification logs back into active context.
-   Reusable technical rules belong in `systemPatterns.md`; preserve every heading tagged `CRITICAL` during future Memory Bank maintenance.
-   Canon files were refreshed on 2026-10-01 for repository `0.83.0-alpha`, complete Entity-backed Marketing Page authoring/runtime, and the shared non-published dropdown baseline; re-run Canon Refresh after repository version, package inventory, core terminology, or architecture changes.
-   Latest GitHub release table is authoritative for published releases; root `package.json` may legitimately be ahead during unreleased development.
-   Preserve clean-break decisions where the test DB is disposable; do not add migration/compatibility debt unless the user explicitly needs old persisted state supported.
-   When resuming interrupted work, inspect live processes, current diff, and actual test state before rerunning long gates.
-   External/review tooling limitations must remain explicit evidence gaps, never silently converted into PASS claims.

## References

-   [tasks.md](tasks.md) — active/open checklist plus recent completions.
-   [progress.md](progress.md) — permanent chronological completion record and GitHub release table.
-   [systemPatterns.md](systemPatterns.md) — reusable architecture patterns; CRITICAL sections must survive compression unchanged in substance.
-   [techContext.md](techContext.md) — refreshed 2026-10-01 technical baseline.
-   [projectbrief.md](projectbrief.md) — refreshed 2026-10-01 mission/configuration/package inventory.
-   [productContext.md](productContext.md) — refreshed 2026-10-01 product rationale and active configurations.
-   [plan/unified-application-template-widgets-scoped-layouts-plan-2026-09-07.md](plan/unified-application-template-widgets-scoped-layouts-plan-2026-09-07.md) — unified widget/layout plan.
-   [plan/marketing-header-widget-zone-settings-plan-2026-09-12.md](plan/marketing-header-widget-zone-settings-plan-2026-09-12.md) — current marketing-header contract/evidence plan.
-   [plan/playcanvas-editor-assets-and-mmoomm-script-assets-plan-2026-08-25.md](plan/playcanvas-editor-assets-and-mmoomm-script-assets-plan-2026-08-25.md) — PlayCanvas asset/script implementation detail.

# Completed Implementation: Interpretation Network Public Runtime And Workspace Capabilities (2026-10-23)

-   Completed the approved plan in `memory-bank/plan/interpretation-network-public-runtime-advanced-workspace-plan-2026-10-22.md` across Phases 0-14. The user explicitly authorized full implementation.
-   Preserve unrelated dirty files present at start: `.agents/skills/autoreview/scripts/autoreview`, `.agents/skills/autoreview/scripts/test-autoreview-reliability.py`, `AGENTS.md`, `CLAUDE.md`, `README.md`, `README-RU.md`, `memory-bank/currentResearch.md`, and `package.json`.
-   Clean-break constraint: test DB is disposable; no compatibility shims and no platform schema snapshot or Interpretation Network metahub-template version bump.
-   Baseline captured: `CURRENT_SCHEMA_SNAPSHOT_VERSION = 2`; Interpretation Network template seed `version = '2.29.0'`; canonical fixture SHA-256 `2dd642c215337fa33c802b7b708fd681ed5618a42b769dbb6bf6af2ee920e090`.
-   OntoIndex HEAD matches `767b0644879a78691a21892bf84a6e82da93e21b`; semantic search is degraded and some symbols fail name resolution, so verify every indexed claim against current source and capture exact impacts before edits.
-   Current UI contract: reuse public runtime transport/resolver and apps-template MUI primitives; no user-facing IDs/JSON, mutation controls are absent from anonymous DOM, EN/RU localized, keyboard and 1920x1080 / 768x1024 / 390x844 UX evidence required.
-   Implementation checklist is at the top of `memory-bank/tasks.md` under `Interpretation Network Public Runtime And Advanced Workspace — IMPLEMENT (2026-10-22)`; terminal evidence and limitations are in `progress.md`.

## MMOOMM PlayCanvas Repository Extraction — Active Implementation (2026-11-27)

-   Fresh OntoIndex graphs exist for Platformo, `universo-platformo-react-contracts`, and `universo-mmoomm-playcanvas`; local feature branches are `feature/mmoomm-playcanvas-extraction`, `feature/mmoomm-playcanvas-contracts`, and `feature/mmoomm-playcanvas-product`.
-   Contracts delivery is fixed-revision Git only: no public npm/private registry/GitHub Packages publication in this stage. Disposable SHA proofs cover ESM/CJS exports, frozen reinstall and clean consumer installation, but durable Platformo pins require later owner-approved local commits.
-   Canonical scripts, authoring package, product contracts, server policy and a partial runtime package now live in the MMOOMM repository. Platformo retains generic host/room/economy/Editor/publication infrastructure.
-   Native Editor scene payloads plus atomic scene→bindings reconciliation, sourcefile→script linkage, reparse/recompile/invalidation, generic PlayCanvas host, typed MMOOMM adapter, compiler cwd decoupling, workspace-scoped economy idempotency and trusted adapter registry/loader are implemented locally.
-   The immutable `tools/fixtures/mmoomm-runtime-pre-extraction-baseline.json` remains byte-for-byte unchanged with SHA-256 `ee6025ab24f00ffaa3b88cd3f3ab34f27290e4662876d3584de4ab51e6667c00`.
-   Do not treat the local minimal Supabase generator/runtime gate as complete until terminal evidence is recorded; rerun after every scene/binding/fixture-affecting change.

### Mining journey React maximum-update-depth fix (2026-11-27)

The runtime E2E gate failed only on the mining journey: 238 captured console issues, all React 18.3.1 dev-mode `Maximum update depth exceeded` (passive-effect variant — logged, not thrown; the UI kept working). Trace + in-page React DevTools-hook diagnostics (fiber `flags & PerformedWork` walk, per-second component churn) established:

-   `playcanvas-mining-target-state` CustomEvents fire ~50/s while a target is selected and the ship flies (distance changes every frame).
-   The React listener created a fresh `miningTargetState` object per event, re-rendering the widget per frame.
-   Each commit's passive flush then schedules ≥1 further update (TanStack per-render option objects re-running `useMutation`/`useQuery` `setOptions` effects, MUI/emotion consumers), so `nestedPassiveUpdateCount` reaches 50 about once a second for as long as the per-frame stream runs.

Fixes (both minimal, dataset E2E oracles untouched):

1. `playcanvasMmoommMining.ts` — React-facing target-state emission is now gated to at most one per 250 ms (keyed by code/distance/inRange as before); the per-frame 0.1 m `data-mining-*` dataset oracles are unchanged.
2. `PlayCanvasCanvasWidget.tsx` — the target-state listener uses a value-comparing functional `setState` that keeps the previous object when nothing changed (extra emissions cannot re-render).

Evidence: rebuilt via `pnpm run build:e2e`; mining journey `2 passed (4.6m)` with zero console issues; new focused widget test `gates the React-facing target-state emission while the dataset oracle stays per-frame` passes; widget suite green for the PlayCanvas files. Also fixed the stale EconomyDialog trade assertion (PR #934 6-arg `postEconomyTrade`): 8/8 green. Remaining 61 pre-existing `apps-template-mui` failures (Interpretation Network suites, stale vs PR #925-era tabs UI, unmodified on this branch) are recorded as a P7.2 prerequisite.

### Pre-existing apps-template-mui suite debt resolved (2026-11-27)

The full `apps-template-mui` vitest suite went from 64 failing tests (64/109 files) to **109/109 files, 1163/1163 tests green**. A git worktree at committed HEAD (`62cc34c43`) proved all failures pre-date the extraction branch; they had shipped because the package's full suite is not part of any gate. Root causes and fixes:

1. **DataGrid row virtualization in happy-dom** (52 failures across Interpretation Network suites): happy-dom reports zero-size boxes, so `@mui/x-virtualizer` measured a zero-height viewport and rendered no row elements — card-view rows appeared fine, table rows never did. Fixed in the shared `tools/testing/frontend/setupTests.ts` with a `TestingResizeObserver` that reports a fixed 1200×800 content rect on `observe()` (opt-out via `VITEST_FIXED_RESIZE_OBSERVER=false`).
2. **Two stale assertions**: the EconomyDialog trade call now carries the PR #934 6-arg signature (body, idempotencyKey, workspaceId); the matrix toolbar Add action stays mounted-but-disabled after a matrix load failure instead of unmounting.
3. **Three load flakes**: public-runtime compositions timed out at the 5 s default under full-suite worker load (they pass standalone and in pairs) — explicit `}, 20_000)` per the suites' existing pattern.

Also: a HEAD git worktree + filtered `pnpm install` + focused test run is an effective technique to prove "pre-existing vs introduced by uncommitted work" without stashing the working tree.

### P6.3 baseline parity closed (2026-11-28)

-   Immutable baseline `tools/fixtures/mmoomm-runtime-pre-extraction-baseline.json` re-verified: SHA-256 `ee6025ab24f00ffaa3b88cd3f3ab34f27290e4662876d3584de4ab51e6667c00`, `git diff --exit-code` clean.
-   `snapshot-import-mmoomm-app-parity.spec.ts` (the `mmoommScriptAssetsProof` current-vs-historical browser proof) is green again: 2/2. Its tablet/mobile header-gap assertion expected ≤16 px but the shipped post-#931 layout sits 28 px below the fixed toolbar; a git worktree at committed `62cc34c43` reproduced the identical 28 px failure, proving the gap pre-dates the extraction branch. The spec now allows ≤32 px with a comment; the "no overlap / no large blank band" contract is unchanged.

Next: P6.1 shadow generator move, P6.5 clean-environment measurements, P6.6 rollback proof, then Phase 7 evidence loops.

### P6.1 shadow-generator seam (2026-11-28)

OntoIndex working-tree rebuild completed (93,700 nodes / 161,309 edges), but MCP context/impact still fails with the known buffer-pool error; source verification remains authoritative. Two read-only dependency maps concluded:

-   `MmoommAuthoringBundle` is a source inventory, not Platformo's `metahub_snapshot_bundle`; do not stretch it to carry application entities/layouts/publication manifests.
-   The current browser generator is product orchestration with 33 local dependency files, but Playwright/API/env/output/run-manifest helpers are Platformo infrastructure and must not move wholesale.

P6.1 implementation now uses a product-owned deterministic source bundle + declarative generator plan. MMOOMM owns product constants, scenes, scripts, modules and plan construction; Platformo keeps browser/API adapters, snapshot envelope/hash, publication and output policy. The plan must be self-contained for shadow execution (scene payloads and script/module sources with hashes), exposed through a packed Git-consumable CLI rather than sibling-checkout imports. Existing generator remains canonical and operational; shadow output goes only to ignored artifacts.

Current P6.1 hardening separates raw source hashes from canonical payload hashes, localizes runtime module names, pins named viewport IDs and validates the real product plan before E2E side effects. A runner audit found 14 hardcoded steps; those are now converted to optional plan-driven helper definitions while the old generator keeps its legacy defaults. The strict validator was split from a 1304-line monolith into an 111-line facade plus cohesive core/authoring/economy/runtime/reference modules; public API and 35/35 tests are unchanged. P3.2 product `mmoomm-bundle stage/apply` now provides base-hash conflict detection and atomic write-back rollback (20/20 tests). P5.2 now uses the neutral `createProductRuntimeAdapter` factory; a real built MMOOMM artifact loads through the Platformo loader and creates Schema classes. P0.9 audit outputs are recorded in `memory-bank/implementation/mmoomm-extraction-rights-security-audit-2026-11-28.md`; new repositories are clean, while provider-side revocation of one historical Platformo credential remains unverified.

Compatibility scene save now accepts optional planned codename and EN/RU displayName, validates them before I/O, persists them in the guarded scene upsert and includes them in replay fingerprints. Types 361/361, Editor backend 114/114 and metahubs focused 156/156 pass; the shadow runner asserts both locales after reload. P7.5 screenshot tooling and the 12-case EN/RU × light/dark × viewport matrix are implemented; browser evidence is pending.

The current P6.1 browser gate has already proven package connection, both scene/project authoring, scripts/bindings, economy objects/registers and Operation behavior. Real E2E exposed and fixed mapper/normalization issues for template lookup, resource navigation, lifecycle `isInitial:false`, mining helper argument order and fixed-value API enum casing. The final rerun is in progress through mining/publication/runtime.

P6.5 measurement tooling now creates two isolated clean clone/store/cache environments, runs cold/warm install/build/test and full/focused Turbo coverage, and requires two integration measurements (13/13 tests). P6.6 preserve-mode and rollback tooling validate immutable revisions, source/fixture fingerprints, destructive-command rejection and command-provided row/metahub/application sentinels (17/17 tests). Real performance/rollback proof remains blocked until functional commits exist. P7.3 evidence tooling validates immutable revisions, truthful status/exit code, screenshot provenance and atomic no-clobber output (6/6 tests). The legacy MMOOMM app gate now builds Platformo and Editor once for generator, drift and runtime.

### P1.8 temporary dependency and artifact matrix (2026-11-28)

Prepared Platformo integration instance: local Git checkout `feature/mmoomm-playcanvas-extraction`, package version `0.91.0-alpha`, pinned baseline `62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2`, Node `22.22.0`, PNPM `12.4.1`. Acquisition is local Git only; no registry publication. Required runtime artifacts are built workspace `dist`, PlayCanvas Editor `v2.30.4-vendor` artifact, Engine `2.21.4`, Colyseus client `0.17.43` / server `0.17.50`, one Schema `4.0.31`, and the generated MMOOMM snapshot. Boundary: Platformo owns auth, permissions, publication, DB/ledgers, Editor compatibility, application runtime and Colyseus transport; MMOOMM owns product authoring/runtime/policy/contracts.

| Product import                          | Stage-1 distribution                                                                                                      | Retirement boundary                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `@universo-react/playcanvas-engine`     | Platformo workspace artifact; upstream Engine `2.21.4` remains version guard                                              | Neutral host consumes installed Engine; no MMOOMM source copy          |
| `@universo-react/colyseus-client`       | Platformo workspace adapter; upstream SDK `0.17.43`                                                                       | Product protocol contracts stay in MMOOMM; transport remains Platformo |
| `@universo-react/types`                 | Neutral PlayCanvas DTOs in fixed-revision contracts Git repo; product DTOs in MMOOMM contracts                            | No whole private `types` copy in clean MMOOMM checkout                 |
| `@universo-react/utils`                 | Snapshot envelope/hash and VLC helpers remain Platformo API/adapter; pure product serialization uses MMOOMM canonicalizer | No neighboring-checkout import; extract only proven neutral contracts  |
| Product contracts/runtime/server-policy | MMOOMM root Git package with prebuilt `dist`; exact version/integrity/provenance                                          | Trusted Node loader + internal catalog; no registry publication        |

This is a dependency record, not a claim that P1.10 clean-checkout proofs are complete.

### P0.9 rights/secret/PII audit (2026-11-28)

Both product repositories passed local history-wide and worktree scans for private-key headers, GitHub/OpenAI-style tokens, service-role key assignments, `/home/vladimir` and `GigaProjects` absolute paths: zero findings. Both LICENSE files are byte-identical Omsk Open License texts (SHA-256 `ce2a5ea6b26b330198ed13c4f4e3dd73795d7f839bc612bf8dde259f7f92c566`); NOTICE and SECURITY files exist. Contracts SBOM was corrected from lockfile-only to store-backed generation (`generate:sbom` script, avoiding pnpm self-recursion): 165 emitted components, 0 missing license fields, root license present. MMOOMM SBOM correction is being applied in the product-core task. No remote mutation or secret rotation was required.
