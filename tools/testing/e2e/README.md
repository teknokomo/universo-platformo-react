# Browser E2E Testing

This directory contains the browser-testing foundation for agent-driven verification.

## Goals

-   Let the agent validate the real browser state instead of reasoning from JSX alone.
-   Run repeatable user flows with Playwright CLI and keep MCP as a focused debugging tool.
-   Provision a disposable authenticated user for each run and remove it during teardown.
-   Reset the dedicated hosted E2E Supabase to a project-empty state before and after suite runs.
-   Keep secrets out of git by using dedicated e2e env files.

## Files

-   `playwright.config.mjs`: main Playwright test runner configuration.
-   `playwright.mcp.config.json`: MCP runtime configuration for interactive browser debugging.
-   `specs/setup/auth.setup.ts`: provisions a fresh e2e user, logs in through the UI, and stores browser state.
-   `specs/matrix/*`: targeted locale/theme assertions that extend the suite to Russian rendering and dark-theme coverage without duplicating the entire flow inventory across every browser project.
-   `specs/smoke/*`: fast confidence checks for route availability and authenticated shell loading.
-   `specs/smoke/admin-access.spec.ts`: verifies least-privilege redirect-away behavior for `/admin` and positive bootstrap-admin access to the real admin area.
-   `specs/flows/*`: browser flows that click real controls and verify persisted outcomes.
-   `specs/flows/admin-rbac-management.spec.ts`: browser coverage for admin role creation, permission-matrix updates, global-user assignment and revocation, role deletion, and locale creation.
-   `specs/flows/admin-instance-settings.spec.ts`: browser coverage for admin instance editing and platform codename settings using the existing admin UI.
-   `specs/flows/admin-role-users.spec.ts`: browser coverage for the real role-users page in admin and backend-confirmed assigned-user visibility.
-   `specs/flows/application-settings-limits.spec.ts`: browser coverage for application workspace-limit editing and runtime create blocking at the configured limit.
-   `specs/flows/application-workspace-regressions.spec.ts`: browser coverage for pre-schema limits info-state plus multi-user workspace isolation in workspace-enabled applications.
-   `specs/flows/application-connectors.spec.ts`: browser coverage for connector creation, publication-link selection, single-connector guardrails, and edit persistence through the existing application admin UI.
-   `specs/flows/application-connector-board-migrations.spec.ts`: browser coverage for connector board schema state, navigation into application migration history, and rollback-analysis dialog state using real migration data.
-   `specs/flows/application-list.spec.ts`: browser coverage for the shared applications list, direct runtime navigation, and control-panel navigation into application admin.
-   `specs/flows/application-runtime-rows.spec.ts`: browser coverage for runtime row create, edit, copy, and delete through the existing application runtime UI with backend persistence checks.
-   `specs/flows/app-runtime-views.spec.ts`: Dashboard Entity binding rebind, row CRUD/copy isolation, role denial, stale-version recovery, localized theme controls, and desktop/tablet/mobile geometry.
-   `specs/flows/published-dashboard-navigation.spec.ts`: published LMS navigation contains visible Page entries only, groups them through Hub metadata, omits Object registers, and renders each configured semantic icon.
-   `specs/flows/boards-overview.spec.ts`: browser coverage for metahub board, application board, admin board, and instance board counters with backend summary checks.
-   `specs/flows/codename-mode.spec.ts`: browser coverage for codename UI mode switching at platform-default and per-metahub levels while keeping persisted codenames in VLC shape.
-   `specs/flows/metahub-create-options-codename.spec.ts`: browser coverage for codename auto-fill UX, manual override reset behavior, and metahub create-options combinations with mandatory branch/layout defaults.
-   `specs/flows/metahub-branches-migrations.spec.ts`: browser coverage for branch create/copy/default/activate/delete flows plus branch-aware metahub migrations planning through the existing UI.
-   `specs/flows/metahub-domain-entities.spec.ts`: browser coverage for create/copy/delete across hub, object, set, enumeration, component, element, value, and constant routes using the existing metahub UI surfaces.
-   `specs/flows/metahub-entity-dialog-regressions.spec.ts`: browser coverage for constant edit, enumeration-value edit/copy field completeness, and localized component-copy codename generation.
-   `specs/flows/metahub-layouts.spec.ts`: browser coverage for layouts list/detail routes and persisted widget-toggle state through the existing layout UI.
-   `specs/flows/metahub-members-permissions.spec.ts`: browser coverage for metahub member invite flow and negative permission boundaries for non-managing roles.
-   `specs/flows/application-members-access.spec.ts`: browser coverage for application access invite flow, redirect-away behavior, and admin promotion checks.
-   `specs/flows/metahub-settings.spec.ts`: browser coverage for the real metahub settings page, unsaved-change affordance, and persisted settings updates.
-   `specs/flows/publication-application-regression.spec.ts`: combined and split publication-to-application regression coverage.
-   `specs/flows/publication-create-variants.spec.ts`: browser coverage for publication-only and publication-plus-application-without-schema creation variants.
-   `specs/generators/*`: on-demand snapshot generators that create metahub configurations and export persistent fixture files. Excluded from normal test runs; invoked explicitly via `pnpm run test:e2e:generators`.
-   `specs/visual/*`: screenshot assertions for layout regression detection.
-   `restart-safe-check.mjs`: sequential built-app start/stop/start validation for fresh-db restart safety.
-   `dialog-idle-diagnostics.mjs`: bounded diagnostics module that keeps a create dialog open, captures Chromium metrics via CDP, and stores trace/heap artifacts for idle resource investigation.
-   `support/backend/e2eFullReset.mjs`: guarded full reset/inspection helpers for project-owned schemas, `upl_migrations`, and Supabase auth users.
-   `support/backend/e2eDatabase.mjs`: shared direct PostgreSQL connection and advisory-lock helpers for hosted E2E maintenance modules.
-   `support/backend/run-e2e-doctor.mjs`: CLI report for leftover project-owned schemas, auth users, and local E2E artifacts.
-   `support/backend/*`: provisioning, API login, run manifest, and cleanup helpers.
-   `support/browser/preferences.ts`: browser-local helpers for locale/theme preferences used by the targeted matrix assertions.
-   `support/env/*`: env-loading helpers that force the `e2e` configuration boundary.

## Env Strategy

Use dedicated local-only files:

-   `packages/universo-react-core-backend/.env.e2e.local`
-   `packages/universo-react-core-frontend/.env.e2e.local`
-   `packages/universo-react-core-backend/.env.e2e.local-supabase` for optional local Supabase E2E runs
-   `packages/universo-react-core-frontend/.env.e2e.local-supabase` for optional local Supabase E2E runs

Commit only the standard `.example` variants. The `*.local-supabase` files are generated from the selected local Supabase CLI profile and must stay untracked. Never commit real secrets or generated storage state.

Backend e2e env must contain:

-   `SUPABASE_URL`
-   `SUPABASE_PUBLISHABLE_DEFAULT_KEY` or `SUPABASE_ANON_KEY`
-   `SERVICE_ROLE_KEY`
-   `BOOTSTRAP_SUPERUSER_EMAIL`
-   `BOOTSTRAP_SUPERUSER_PASSWORD`

Optional e2e-specific overrides:

-   `SUPABASE_JWT_SECRET`
-   `AUTH_LOGIN_RATE_LIMIT_WINDOW_MS`
-   `AUTH_LOGIN_RATE_LIMIT_MAX`
-   `API_RATE_LIMIT_READ_MAX`
-   `API_RATE_LIMIT_WRITE_MAX`
-   `E2E_TEST_USER_PASSWORD`
-   `E2E_TEST_USER_ROLE_CODENAMES`
-   `E2E_TEST_USER_EMAIL_DOMAIN`
-   `E2E_FULL_RESET_MODE` (`strict` by default, `off` only for manual debugging)

For large suites, raise `AUTH_LOGIN_RATE_LIMIT_MAX`, `API_RATE_LIMIT_READ_MAX`, or `API_RATE_LIMIT_WRITE_MAX` in the dedicated e2e backend env instead of weakening production defaults. The browser suite legitimately performs many auth round-trips and API-assisted assertions across disposable users, bootstrap-admin setup, and generated runtime applications.

All wrapper-based E2E commands now enforce the hosted-Supabase reset contract: drop all application-owned fixed schemas, dynamic `app_*` / `mhb_*` schemas, `upl_migrations`, and Supabase auth users before the suite starts and again after the server stops. Infrastructure schemas such as `public` stay in place so startup migrations can recreate platform state on top of a valid Supabase/Postgres base. Direct `pnpm exec playwright test ...` commands bypass that contract and are therefore debug-only. Use the wrapper commands below for normal validation.

## Unified template/scoped-layout verification

The current worktree registers the target-aware
`/api/v1/applications/:applicationId/runtime/effective-layout` route and a
disposable-database browser flow for the cross-template precedence contract.

The focused support layer and browser flow cover the target-aware runtime
contract:

-   `support/browser/runtimeUx.ts` exports
    `expectTableHorizontalScrollConstrained(surface, label)` for an existing
    `FlowListTable` container locator. It permits component-internal scrolling
    only when the named container owns it and still rejects document overflow.
-   `support/backend/api-session.mjs` exports
    `buildApplicationEffectiveLayoutPath`, `getApplicationEffectiveLayout`,
    layout-scope/layout-creation helpers, and the application widget upsert
    helper. The helper allowlists target, workspace, locale, and theme inputs and
    rejects `recordKey` so content hydration cannot become a layout selector.
-   `support/backend/api-session.contract.test.mjs` checks request-path
    serialization and the rejected ambiguous/content-only inputs without
    starting the application or claiming browser evidence.
-   `specs/flows/cross-template-runtime.spec.ts` creates a fresh marketing
    application, adds the shared `languageSwitcher` to the marketing header,
    creates an independent Dashboard layout for an entity scope, checks global
    and entity precedence through the real API, and verifies both hosted browser
    surfaces without exposing UUIDs.

Run the real disposable-database flow with:

```bash
pnpm test:e2e:cross-template:verify:local-supabase
```

The wrapper owns minimal Supabase startup, environment/doctor checks, the
production build, Playwright execution, artifact preservation, and teardown.
Standalone deployment remains opt-in through the existing standalone flow
because this repository does not configure a separate local deployed shell.

Run the Dashboard entity-backed acceptance gate against a freshly nuked
minimal Supabase database:

```bash
pnpm test:e2e:dashboard-entity-backed:verify:local-supabase
```

This gate runs Dashboard layout and Entity-record lifecycle flows, generated
LMS navigation, cross-template runtime, scoped-layout, and concurrency flows.
It captures responsive Dashboard screenshots plus the Russian theme menu and
dark-theme states for browser inspection.
It owns the full `nuke -> start -> build -> Playwright -> preserve -> stop`
lifecycle; status and browser artifacts are stored under
`tools/testing/e2e/.artifacts/dashboard-entity-backed/`.

Run the dedicated standalone proof when a deployed shell is available:

```bash
E2E_MARKETING_PAGE_STANDALONE_BASE_URL=https://standalone.example.test \
E2E_MARKETING_PAGE_STANDALONE_APPLICATION_ID=<uuid> \
pnpm test:e2e:cross-template:standalone
```

The command returns a non-zero `BLOCKED` result and writes a status artifact
when either variable is missing. This is intentional: a skipped test is not
evidence that the isolated standalone shell was verified. The configured shell
must expose the normal `/api/v1` proxy and accept the E2E authentication
setup.

The authenticated `/runtime` response transports `zoneWidgets` for all five
Dashboard physical zones: `left`, `top`, `right`, `bottom`, and `center`.
Persisted unknown zones fail closed with `LAYOUT_PERSISTED_INVALID`; they are
never filtered or remapped to `left`. This transport contract does not replace
browser evidence.

## Run Modes

Install browser binaries once:

```bash
pnpm run playwright:install
```

Run the fast browser contract:

```bash
pnpm run build:e2e
pnpm run test:e2e:smoke
pnpm run test:e2e:flows
```

Run focused RBAC and high-risk chained regressions:

```bash
pnpm run build:e2e
pnpm run test:e2e:permissions
pnpm run test:e2e:combined
```

Run the full suite including screenshots:

```bash
pnpm run build:e2e
pnpm run test:e2e:full
```

Run the targeted locale/theme matrix checks:

```bash
pnpm run build:e2e
node tools/testing/e2e/run-playwright-suite.mjs specs/matrix/auth-locale-theme.spec.ts
```

Validate restart-safe behavior against the same fresh e2e environment:

```bash
pnpm run build:e2e
pnpm run test:e2e:restart-safe
```

Capture bounded idle-dialog diagnostics with trace and Chromium metrics:

```bash
pnpm run build:e2e
pnpm run test:e2e:diagnostics
```

The e2e runner is intentionally single-run:

-   It acquires a lock under `tools/testing/e2e/.artifacts/run.lock` and fails fast if another suite is already active.
-   It fails fast when `E2E_BASE_URL` already serves a running app, preventing accidental reuse of stale servers.
-   It refuses `--no-deps` because bypassing Playwright dependencies would skip the authenticated setup contract.
-   `E2E_FULL_RESET_MODE=strict` is incompatible with `E2E_ALLOW_REUSE_SERVER=true`; set `E2E_FULL_RESET_MODE=off` only for manual debugging against an already-running instance.

Tag usage:

-   `@smoke`: startup/auth/access boundary checks. This includes both deny-by-default admin access and positive bootstrap-admin entry.
-   `@flow`: primary user and admin workflows.
-   `@permission`: RBAC and access-denied expectations.
-   `@combined`: chained publication/application/connectors regressions.
-   `@visual`: screenshot assertions for layout drift.
-   `@generator`: on-demand snapshot generators (excluded from normal runs).

Current `@flow` inventory: `64` tests across `46` files, historically confirmed via `pnpm exec playwright test -c tools/testing/e2e/playwright.config.mjs --grep @flow --list` on 2026-05-16 under Node.js 22.22.2 and PNPM 10.33.2. The workspace is now pinned to PNPM 12.4.1. Full-suite pass status must be refreshed with an explicit `pnpm run test:e2e:full` run after intentional E2E scope changes.

Refresh reviewed screenshot baselines after an intentional UI change:

```bash
pnpm run build:e2e
pnpm run test:e2e:visual:update
```

Run on-demand snapshot generators (see **Snapshot Generators** below):

```bash
pnpm run build:e2e
pnpm run test:e2e:generators
```

Force teardown if a previous run crashed:

```bash
pnpm run test:e2e:cleanup
```

Inspect the hosted E2E Supabase state without mutating it:

```bash
pnpm run test:e2e:doctor
```

Run the fast smoke slice against local Supabase:

Prerequisite: install Docker Desktop or Docker Engine, start the Docker daemon, and verify `docker ps` works. Supabase CLI uses Docker containers for the local E2E stack.

```bash
pnpm supabase:e2e:start:minimal
pnpm run build:e2e:local-supabase
pnpm run test:e2e:smoke:local-supabase
```

The local commands start a dedicated local E2E Supabase project, generate the local E2E profile, and run `doctor:e2e:local-supabase` before the server starts. The doctor verifies Auth, REST, service-role Admin API access, direct PostgreSQL connectivity, and JWT configuration against `localhost` only. The dedicated E2E local Supabase profile uses separate ports from development: API `55321`, database `55322`, and Studio `55323`. Use `pnpm supabase:e2e:start` or `*:local-supabase:full` only when the test needs Storage, Realtime, Edge Functions, or logging services.

The generated backend profile uses `.env.e2e` when present, then `.env`, then `.env.e2e.example`, then `.env.example`, preserving unrelated settings while replacing local Supabase/PostgreSQL values and E2E-safe defaults.

Preview the full reset plan without dropping schemas or deleting users:

```bash
pnpm run test:e2e:reset:dry
```

Force the full hosted-Supabase reset manually:

```bash
pnpm run test:e2e:reset
```

## Snapshot Generators

Generator specs live in `specs/generators/` and produce persistent fixture files without requiring `pnpm dev`. They use the same E2E infrastructure (built app via `pnpm start`, disposable test user, API helpers) but are **excluded from all normal test runs** (`test:e2e:full`, `test:e2e:flows`, etc.).

### How It Works

1.  The Playwright config defines a dedicated `generators` project that only matches `specs/generators/*.spec.ts`.
2.  The `chromium` project explicitly ignores generator files via `testIgnore`, so they never run during `test:e2e:full` or any `--grep @flow`/`@smoke`/etc. command.
3.  Generator specs write to `tools/testing/e2e/.artifacts/` by default. Only an explicit fixture-output environment variable can choose another repository-local path; the standard generators never overwrite tracked fixtures during an ordinary generator run.
4.  Informational screenshots go to `test-results/self-hosted-app/` (or a similarly named generator-specific folder), which **is** cleaned on the next E2E run — this is expected.

### Running Generators

Run all generators:

```bash
pnpm run build:e2e
pnpm run test:e2e:generators
```

Run a specific generator by name:

```bash
pnpm run build:e2e
node tools/testing/e2e/run-playwright-suite.mjs --project generators --grep "self-hosted app"
```

Validate the committed LMS fixture contract without starting the browser runner:

```bash
pnpm run check:lms-fixture-contract
```

Validate the Interpretation Network fixture on the dedicated minimal local Supabase profile without overwriting the committed fixture:

```bash
pnpm run test:e2e:interpretation-network-fixture-gate:local-supabase
```

The local gate starts the minimal E2E Supabase stack, builds the E2E app with the generated local profile, writes the new snapshot to `tools/testing/e2e/.artifacts/generated-metahubs-interpretation-network-app-snapshot.json`, validates the strict fixture contract, and compares the generated artifact with the committed fixture after normalizing volatile UUID v7 values, timestamps, and snapshot hashes.

Run the canonical full Interpretation Network verification against the dedicated minimal local Supabase profile with:

```bash
pnpm run test:e2e:interpretation-network:verify:local-supabase
```

This gate starts and validates the minimal E2E Supabase stack, builds the app, generates and checks the Interpretation Network fixture, runs the focused runtime and visual flows plus database integration and English/Russian locale acceptance, regenerates the bilingual GitBook screenshots, and runs the documentation, link, asset, and screenshot-drift checks. The gate stops local Supabase when it finishes.

The full gate also runs the `runtime-ux-oracles.spec.ts` contract in the `en-light` project. Each Playwright batch is preserved under `tools/testing/e2e/.artifacts/interpretation-network-verification/<run-id>/<batch>/`; the root `manifest.json` records commands, projects, timestamps, test titles/statuses, report paths, screenshot paths, and the final gate status.

Regenerate the complete six-snapshot set through its canonical producers, then run each snapshot's import/runtime proof on the fresh minimal database:

```bash
pnpm run test:e2e:dashboard-fixtures:regenerate:verify:local-supabase
```

This single gate nukes and starts the disposable minimal E2E database, builds the app, writes generator output under a unique `.artifacts/dashboard-fixtures/` run directory, validates every fixture, checks normalized drift against the pre-run tracked snapshot copies, and only then replaces the six allowlisted tracked snapshots. It then runs the fixture runtime/import specs and confirms both the historical MMOOMM baseline checksum and its Git diff remain unchanged. Playwright reports and test results are preserved under that run directory.

If the server is already running (e.g., from a previous E2E run), reuse it:

```bash
E2E_FULL_RESET_MODE=off E2E_ALLOW_REUSE_SERVER=true pnpm run test:e2e:generators
```

### MMOOMM Economy Journey

The economy journey lives in `specs/flows/snapshot-import-mmoomm-app-economy.spec.ts` (`@flow @slow`). It imports the canonical MMOOMM snapshot with the generator-authored economy model, opens the published runtime, verifies the granted first entry (wallet balance and the once-only StarterGrant), performs sell/buy trades through the UI with database checks via `withE2eDatabaseClient`, verifies reload persistence and second-user wallet isolation, exercises the negative matrix for all nine `ECONOMY_*` error codes, and checks idempotent replay against the database.

Run it under the same local Supabase prelude as the other MMOOMM gates:

```bash
pnpm supabase:e2e:start:minimal
pnpm env:e2e:local-supabase
pnpm doctor:e2e:local-supabase
pnpm run build:e2e
node tools/testing/e2e/run-playwright-suite.mjs --project chromium --grep "imported MMOOMM app snapshot economy"
```

The standard MMOOMM runtime command `test:e2e:mmoomm-app-runtime:local-supabase` runs the authenticated full-window PlayCanvas UI proof. The rollback integration also uses this current runtime proof. The full MMOOMM app gate runs the product-driven suite archive journey, economy, PlayCanvas mining, full-window runtime, and Editor round-trip flows. The suite journey builds the 20+ application set from the product catalog, requests a ZIP export, checks its digest, then performs inspect, preview, and explicitly confirmed whole-suite import into a new target; it stores a success screenshot with the run artifact. This journey is implemented in source, but remains unverified until the gate is run. The other UI acceptance flows use the product-owned shadow plan; regenerate the canonical fixture through `test:e2e:mmoomm-shadow-generator:local-supabase` (promote with `UPDATE_MMOOMM_APP_FIXTURE=1`) and never hand-edit the fixture. Retired MUI runtime and parity proofs are excluded from current acceptance gates.

### Available Generators

| Generator                                    | Canonical fixture                                                  | Description                                                                                                                                                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `metahubs-73rd-meridian-app-export`          | `tools/fixtures/metahubs-73rd-meridian-app-snapshot.json`          | Creates the canonical 73rd Meridian product fixture and exports it for public runtime proof.                                                                                                                         |
| `metahubs-self-hosted-app-export`            | `tools/fixtures/metahubs-self-hosted-app-snapshot.json`            | Creates the localized Metahubs Self-Hosted App fixture, seeds the runtime settings baseline, publishes it, and exports the snapshot used by the self-hosted parity flows.                                            |
| `metahubs-quiz-app-export`                   | `tools/fixtures/metahubs-quiz-app-snapshot.json`                   | Creates the localized quiz application fixture and exports the snapshot used by quiz runtime import flows.                                                                                                           |
| `metahubs-lms-app-export`                    | `tools/fixtures/metahubs-lms-app-snapshot.json`                    | Creates the localized LMS application fixture with Learning Content Projects, standalone resources, CourseItems, TrackStages, seeded library affordances, and exports the snapshot used by LMS runtime import flows. |
| `mmoomm-shadow-generator.spec.ts`            | `tools/fixtures/metahubs-mmoomm-shadow-snapshot.json`              | Creates the canonical MMOOMM fixture by executing the product-owned validated plan through the UI-first metahub, package connection, PlayCanvas Editor authoring, publish, layout binding, and snapshot export path. |
| `metahubs-interpretation-network-app-export` | `tools/fixtures/metahubs-interpretation-network-app-snapshot.json` | Creates the canonical Interpretation Network fixture with the Matrix workspace display defaults and exports the snapshot used by Interpretation Network runtime import flows.                                        |

### Creating New Generators

To add a new generator:

1.  Create a spec file in `specs/generators/`, e.g., `admin-config-export.spec.ts`.
2.  Tag the test with `@generator` (not `@flow`).
3.  Use `createLoggedInApiContext` + API helpers from `support/backend/api-session.mjs` to create resources via API.
4.  Write output fixtures under `.artifacts/` by default; use the shared `resolveFixtureOutputPath` helper for an explicit repository-local destination.
5.  Use `recordCreatedMetahub` / `recordCreatedApplication` so the runner can clean up database resources after the generator finishes.
6.  Set a generous `test.setTimeout()` (generators are long-running by nature, 300s+ is typical).

Generator specs follow the same conventions as flow specs — they depend on the `setup` project for authentication, use the same E2E env, and participate in the same cleanup lifecycle.

## Manual Screenshots and Video

Use direct Playwright artifacts when you need visual evidence before or after a change without running the whole suite.

Manual screenshots against an already-running app:

```bash
pnpm exec playwright screenshot --wait-for-timeout 2500 --viewport-size '1440,900' --full-page http://127.0.0.1:3100 test-results/manual-cli/home-full.png
pnpm exec playwright screenshot --wait-for-timeout 2500 --viewport-size '1440,900' http://127.0.0.1:3100/auth test-results/manual-cli/auth.png
pnpm exec playwright screenshot --wait-for-timeout 2500 --viewport-size '1440,900' --color-scheme dark http://127.0.0.1:3100 test-results/manual-cli/home-dark.png
```

Useful flags:

-   `--full-page` captures the whole document, not only the visible viewport.
-   `--viewport-size '1440,900'` pins the review surface to the suite default desktop size.
-   `--color-scheme dark` is useful for matrix-style UI checks without running the full matrix project.
-   `--wait-for-timeout 2500` or `--wait-for-selector <selector>` helps wait for hydration, dialogs, or async content.

Prefer manual screenshots for:

-   before/after UI comparisons during implementation;
-   targeted evidence for a single route, dialog, or role state;
-   quick visual inspection when a full `@visual` run would be excessive.

Artifacts and failure media:

-   Store ad hoc screenshots under `test-results/manual-cli/` so they stay separate from suite-managed artifacts.
-   Regular Playwright test runs already write failure screenshots, traces, and HTML report data under `test-results/` and `playwright-report/`.
-   The suite config currently keeps `trace: 'retain-on-failure'`, `screenshot: 'only-on-failure'`, and `video: 'retain-on-failure'`.

Manual video capture is also possible, but Playwright does not provide a dedicated `playwright video` CLI subcommand. Use a short inline Node module with the Playwright library when you need a reviewable recording:

```bash
pnpm exec node --input-type=module <<'EOF'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

const outDir = path.resolve('test-results/manual-cli-video')
fs.mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    recordVideo: { dir: outDir, size: { width: 1440, height: 900 } }
})

const page = await context.newPage()
await page.goto('http://127.0.0.1:3100', { waitUntil: 'networkidle' })
await page.waitForTimeout(1500)
await page.goto('http://127.0.0.1:3100/auth', { waitUntil: 'networkidle' })
await page.waitForTimeout(1500)

const video = page.video()
await context.close()
const savedPath = await video.path()
console.log(savedPath)
EOF
```

The saved file will usually be a `.webm` artifact inside `test-results/manual-cli-video/`, which you can review directly in VS Code.

## Agent Workflow

Use this default sequence for agent-driven implementation:

1. `pnpm run build:e2e`
2. `pnpm run test:e2e:smoke`
3. If the change touches permissions, run `pnpm run test:e2e:permissions`
4. If the change touches publication/application chaining, run `pnpm run test:e2e:combined`
5. Run `pnpm run test:e2e:flows` for the broader browser flow slice
6. If the change is layout-sensitive, run `pnpm run test:e2e:visual`
7. Inspect `playwright-report/` and `test-results/` only on failures
8. Use MCP only when interactive inspection is needed and CLI artifacts are insufficient
9. Treat transient `/auth` error alerts as retryable only inside the shared login helper; persistent auth failures must still fail the suite
10. When codename platform defaults change, verify `/api/v1/metahubs/codename-defaults` through browser-driven coverage instead of assuming the admin-settings write alone is authoritative
11. Keep admin-role API-assisted setup compatible with the same VLC codename contract the browser uses; single-locale enforcement must never degrade codenames into legacy flat objects
12. For application runtime CRUD, prefer the shared `apps-template-mui` row-actions and form-dialog contracts; browser coverage should keep asserting persisted row state instead of inventing runtime-specific test surfaces
13. For board pages, prefer backend-backed summary assertions through the existing dashboard cards instead of adding dedicated test widgets or duplicate overview components
14. For connector-board and migration pages, prefer backend-verified migration names, summaries, and rollback-analysis results over DOM-only assumptions or ad-hoc timeout-based waits
15. Keep Playwright deterministic defaults pinned for suite work: fixed locale/timezone/light theme, reduced motion, blocked service workers, and explicit action/navigation timeouts should stay aligned with the runner contract
16. Treat `test-results/` and `playwright-report/` as per-run artifacts; the runner now clears them before each suite so report contents always match the latest execution
17. For `publication -> linked application` setup, wait for the publication to report a ready active version before creating the linked application; if creation still fails, treat it as a real product defect and keep the helper fail-closed instead of masking it with retries
18. Keep the targeted matrix slice focused: verify Russian rendering and dark theme through dedicated matrix specs instead of cloning every CRUD flow into multiple locale/theme projects
19. Use `test:e2e:restart-safe` whenever bootstrap, migrations, or first-run initialization changes so second-start regressions on a fresh database are caught before manual QA
20. Use `test:e2e:diagnostics` when a create/edit dialog appears to idle hot; the module records Chromium performance metrics and a Playwright trace instead of trying to infer CPU churn from DOM assertions alone

## Safety Rules

-   The browser suite must never expose `SERVICE_ROLE_KEY` to frontend code.
-   Disposable users are created through authenticated admin routes and deleted through Supabase admin cleanup.
-   Generated artifacts live only under `tools/testing/e2e/.auth` and `tools/testing/e2e/.artifacts`.
-   Cleanup keeps the run manifest when teardown is incomplete so the next `test:e2e:cleanup` can recover orphaned resources.
-   Do not run multiple e2e commands in parallel against the same workspace; the runner enforces sequential execution for data safety.
-   Screenshot baselines should be reviewed manually before accepting updates.
-   Shared browser login retries are intentionally bounded and only trigger when the page remains on `/auth` with a visible error alert.
-   Restart-safe validation intentionally starts and stops the built app twice; the child `pnpm start` process may log `ELIFECYCLE` on controlled shutdown, but the command itself must exit successfully or the check is considered failed.

## MCP Usage

The repository includes `playwright.mcp.config.json` and `playwright.mcp.client.example.json`.

Start the pinned MCP server from the repository root:

```bash
pnpm run mcp:playwright
```

Then point your local MCP client to the example JSON and run the normal e2e setup once so that `storage-state.json` exists. MCP should be treated as a debugging companion, not as the primary regression runner.
