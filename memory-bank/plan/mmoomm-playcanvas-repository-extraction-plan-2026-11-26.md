# Implementation Plan: Universo MMOOMM PlayCanvas Repository Extraction and Independent Development Loop

> Created: 2026-11-26
> Status: Implementation in progress — local code delivered; immutable delivery, performance/rollback evidence and contracts consumption remain blocked on owner commit authorization
> QA review: 2026-11-27 — independent requirements, research-coverage and architecture/reuse reviews applied
> Remediation review: 2026-11-30 — Editor delete path, isolation gate, JWT path semantics, economy idempotency rollback and sourcefile rename crash consistency fixed locally; full immutable evidence still open
> Complexity: Level 4 / cross-repository architectural refactor
> Research: [MMOOMM PlayCanvas Repository Extraction Research](../research/mmoomm-playcanvas-repository-extraction-research-2026-11-26.md)
> Inputs: QA-refined extraction brief and source TZ dated 2026-11-26 (local handoff inputs)
> Target repository: https://github.com/teknokomo/universo-mmoomm-playcanvas

## Delivery Status — 2026-11-30

| Area                                                                  | Local status                                                           |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Product authoring/scenes/scripts/runtime/server policy                | Delivered in the MMOOMM worktree                                       |
| Platformo host, Editor compatibility, publication, ledger, RLS        | Delivered and tested                                                   |
| Canonical fixture/generator cutover and legacy retirement             | Delivered                                                              |
| Editor asset create/rename/open/delete                                | Verified 2/2 on local minimal Supabase                                 |
| Shadow, economy, mining, runtime, sourcefile, parity browser journeys | Green individually after adapter detection and auth-abort filter fixes |
| Sourcefile rename crash consistency                                   | Fixed: write new path before metadata, retire old path after commit    |
| Economy idempotency race                                              | Fixed: losing race rolls back before replay                            |
| Global JWT route gate                                                 | Fixed for the `/api/v1` mount and covered by a real Express test       |
| Contracts repository consumption                                      | Blocked: no functional immutable commit exists                         |
| Provenance manifest                                                   | Blocked: generated only with the functional import commit              |
| Performance/rollback evidence                                         | Blocked: requires immutable revisions                                  |
| Full root regression                                                  | Pre-existing `metahubs-frontend` DOM hangs/OOM remain                  |
| Commits/push/PR/publication/relicense                                 | Awaiting explicit owner authorization                                  |

## Owner Decisions Recorded — 2026-11-27

-   **License:** use the same Omsk Open License as Platformo for MMOOMM and `teknokomo/universo-platformo-react-contracts`; complete contributor-rights, NOTICE and SBOM audit before public source import.
-   **History:** new MMOOMM product history plus a provenance manifest. Do not import filtered Platformo history by default.
-   **Contract delivery:** do not publish packages to public npm, a private registry or GitHub Packages in this stage. Reuse `teknokomo/universo-platformo-react-contracts` and consume approved packages from Git at a fixed revision with a frozen lockfile.
-   **Contracts repository state:** read-only verification confirmed public `main`, initial commit `b0cbe1dec852481d4184efb77692d13489ffe465`, local `origin` matching the canonical URL, and only a root README. No license metadata or package sources exist yet; preserve the repository and add only analyzed/justified content later.
-   **Dependency extraction:** before moving code, build the actual direct/transitive MMOOMM→Platformo dependency graph. Classify each edge as shared React/Express/TypeScript contract/component, Platformo-internal implementation behind an API/adapter, or MMOOMM-specific code. Do not move whole `types`/`utils` packages merely to fix installation.
-   **Package composition:** exact package names and internal structure of the contracts repository are determined from that graph. Do not place the entire Platformo runtime there without evidence; propose another approach if a component does not belong.
-   **Git dependency safety:** pin an immutable commit/revision, commit the consumer lockfile, prove PNPM `12.4.1` installation/build with Git dependencies, and ensure no unresolved `workspace:`/`catalog:` protocol leaks into the consumed package. Do not weaken package-manager protections.
-   **External actions:** implementation and verification are local-first. Push, PR creation, publication, relicensing and history changes require later explicit permission.
-   **Editor:** repository sources are canonical; Editor storage is a working editing area. Require repository → import → edit → save → write-back → publish/run, with version-conflict detection and no silent overwrite. ZIP is allowed transport, not the only exchange mechanism.
-   **Stage-1 Editor profile:** scene + ESM parse/bind/publish + sourcefile save/revert/conflict. Full Asset CRUD, Code Editor autosave, Launch, broad binary import and arbitrary upstream ZIP round-trip are not mandatory, but existing working capabilities and minimum asset-metadata operations must not be removed or broken.
-   **Script cardinality:** one exported `Script` subclass per artifact and one enabled binding per script asset/scene is a temporary stage-1 profile only after proving all existing MMOOMM scenes/scripts comply. Architecture must allow extension; unsupported cases fail with a clear error and no data loss.
-   **Colyseus:** preserve the current baseline: 30-second reconnect window, one stable ship per user per room, single-process `LocalPresence`, Platformo-owned platform auth/permissions/transport, MMOOMM-owned product Schema/policy. Preserve reconnect re-authorization, revocation, application/workspace isolation and existing integration scenarios. No separate Colyseus process or full server-logic migration is required.
-   **Compatibility:** first integration targets Platformo `62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2`. Re-check current `main` before implementation and report drift; do not declare another revision compatible without tests. Colyseus `0.18`/Schema `5` is excluded.
-   **Acceptance:** show current support, additions/changes, compatibility proof, temporary limitations and actual round-trip/conflict/publication/run/reconnect results. A contract-only or future-plan artifact does not replace moving real MMOOMM sources.

## Owner Override — 2026-12-02

-   The owner explicitly directed a clean replacement: retain no legacy implementation, assume the test database will be deleted and recreated with new metahubs/applications, do not increase schema or metahub-template versions, and allow substantial architecture changes.
-   This supersedes plan steps that required the old generator/source copies to remain operational until a later acceptance or separate deletion approval. The canonical product generator/fixture is the only supported path; removed legacy code must not be restored as compatibility scaffolding.
-   This override applies to local implementation and disposable test data. It does not change the recorded boundary for commits, pushes, pull requests, publication, relicensing or public-history changes.
-   The current operator fixture is `tools/fixtures/metahubs-mmoomm-shadow-snapshot.json`; after importing it, create a publication-linked application and sync its schema before opening MMOOMM. The former `metahubs-mmoomm-app-snapshot.json` is retired.

## Overview

Extract Universo MMOOMM into a real standalone PlayCanvas product repository with an independent fast development loop, while Platformo remains the backend, publication, identity, data, ledger, Editor-compatibility, and application-runtime host. The implementation introduces a versioned cross-repository contract package, a canonical repository-owned authoring bundle, deterministic Editor write-back, neutral Platformo host/compiler/package seams, and a server-authoritative Colyseus protocol contract.

The plan avoids a platform-wide repository split, a separate Colyseus process, a separate game database, a new entity kind, and a schema/template version bump. Under the 2026-12-02 owner override, the product-source cutover is a clean replacement: no legacy generator, product-source copy or parallel binding writer is retained.

## Non-Negotiable Constraints

-   No legacy product implementation is retained alongside the replacement. Temporary coexistence is limited to the cutover window and must not become a second authoring canon.
-   The test database is disposable. Create fresh metahubs/applications through supported product flows; do not migrate or preserve old test data.
-   Do not increase the metahub schema version or `playcanvas` template version. Do not add DDL/migrations unless a previously unknown hard requirement is proven; in that case stop and obtain owner approval.
-   Preserve the seven existing platform presets and the `playcanvas` template. Do not add a built-in MMOOMM entity kind.
-   New persisted Platformo identifiers use time-ordered UUID v7. Bundle semantic identity uses stable codenames; physical IDs are remappable.
-   Backend changes use three-tier `DbExecutor`, schema-qualified SQL with `$1`/`$2` bind parameters and `qSchema`/`qTable`/`qSchemaTable`/`qColumn` for dynamic identifiers, registered migration/DDL boundaries where applicable, `RETURNING`/fail-closed mutations, request-scoped RLS context, and existing workspace/owner checks.
-   `apps-template-mui` remains isolated from legacy template and feature packages. Product runtime code must not import Platformo backend, Editor, PCUI, Observer, or authoring internals.
-   All user-facing strings are localized in `en` and `ru`. Shared labels go to `@universo-react/i18n`; product-specific strings stay with the product/runtime package.
-   No `pnpm dev`. Playwright CLI/repository wrappers own application startup, server lifecycle, screenshots and cleanup; browser E2E uses the dedicated local Supabase minimal profile.
-   S3 backups are not a working disk. Binary asset storage remains deferred; no Git LFS or backup bucket becomes the authoring/runtime source.
-   Credentials are never copied between profiles, servers or environments. Use the dedicated test environment and only the rights provided for it.
-   Do not push, publish, relicense, rewrite public history, delete source packages, change releases/tags, or perform mass deletion without explicit owner approval.
-   Do not publish contracts/shared packages to public npm, private registry or GitHub Packages in this stage. Build-time delivery uses the approved contracts Git repository at a fixed revision; runtime product delivery uses a separately verified pinned Git/adapter path.

## Architecture Record

### Entity And Layer Mapping

| Domain concept                             | Platform representation                                       | Layer                                             |
| ------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------- |
| PlayCanvas authoring project               | `project` preset with `config.projectBinding.projectCodename` | Metahub configuration                             |
| Ship, station, asteroid, wallet, operation | `object` preset                                               | Metahub configuration / workspace runtime records |
| Wallet and inventory registers             | `object` with ledger capabilities and `config.ledger`         | Metahub configuration                             |
| Mining/market/flight constants             | `set`                                                         | Metahub configuration                             |
| Command, asteroid status, operation kind   | `enumeration`                                                 | Metahub configuration                             |
| Structured authoring/help content          | `page` where needed                                           | Metahub configuration                             |
| Visual-only scene helpers                  | PlayCanvas entities only                                      | Editor project / runtime manifest                 |
| Global deployed-instance tuning            | Application control panel                                     | Application                                       |
| Player-created runtime data                | Existing workspace-scoped records                             | Workspace                                         |

No custom Entity Type Constructor preset is required. The existing `project`, `hub`, `page`, `object`, `set`, and `enumeration` presets cover the product.

### Reuse Rules

-   Published UI continues to render through `packages/universo-react-apps-template-mui`; no parallel MMOOMM shell.
-   Existing dashboard, toolbar, dialog, list, table, card, and form primitives are reused. New primitives require a documented visual/interaction reason.
-   TanStack Query owns slow Platformo metadata and economy/mining REST state. Colyseus owns realtime room state. React state never owns per-frame transforms or authoritative world state.
-   The generic PlayCanvas host is extracted into a platform-owned package with a narrow versioned facade; MMOOMM-specific behavior remains in the product repository.
-   The Colyseus room host, auth, DB/ledger adapters, and transport remain Platformo-owned for the first stage. Product room policy and Schema subclasses move to MMOOMM.

### Contract Ownership And Dependency Direction

-   Platformo-neutral React/Express/TypeScript contracts and justified shared components live in `teknokomo/universo-platformo-react-contracts`, consumed from Git at a fixed revision. They are shared for the current Universo React stack, not automatically universal across other Platformo implementations.
-   Platformo-internal implementation remains in Platformo behind APIs/adapters; `@universo-react/types` may re-export approved neutral contracts but is not copied wholesale into the contracts repository.
-   MMOOMM-owned contracts: authoring-bundle schema, product DTOs, `FixedTickSceneState` subclasses, protocol version/schema fingerprint, economy/mining policy interfaces and the product runtime adapter.
-   Dependency direction is one-way: `MMOOMM product → Platformo-neutral contracts/host adapter → Platformo infrastructure`. Platformo must not import MMOOMM contracts to provide generic Editor, host or room functionality.
-   Platformo may load a versioned product adapter dynamically at the product boundary, but generic packages retain no compile-time MMOOMM dependency.

## Required Delivery Artifacts

The implementation is not complete without these versioned artifacts; they are deliverables, not optional notes:

| Artifact                              | Required content                                                                                                                                                                                                              | Canonical location                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Component inventory                   | Source path/revision, purpose, consumers, owner, `move/shared/temporary/generated` status, test, target path, format, source of truth, generator, sync direction and writer                                                   | Platformo planning area; sanitized ownership map in product docs |
| MMOOMM dependency graph               | Every direct/transitive Platformo import classified as shared React-stack contract/component, Platformo-internal API/adapter dependency, or MMOOMM-specific source; include version, consumer, reason and target repository   | Platformo planning area and contracts-repository design record   |
| Git dependency preparation record     | Fixed revision, package composition, build/prepare behavior, lockfile result, `workspace:`/`catalog:` handling, transitive dependency closure and clean-install proof                                                         | Contracts repository and MMOOMM compatibility docs               |
| Remaining Platformo gameplay register | File/symbol, reason retained, consumed contract, owner and future migration boundary/status `undecided`                                                                                                                       | Platformo planning area and handoff                              |
| Platformo integration contract        | Identity/workspace scope, publication, data/ledger operations, runtime manifest/lifecycle, Colyseus auth/state/messages, compatibility errors, version and delivery mechanism                                                 | Neutral contract package/specification                           |
| Artifact distribution matrix          | Every product import mapped to the contracts Git repository at a fixed revision, a justified upstream replacement, or a Platformo API/adapter; include current private/E404 status and acquisition method                     | MMOOMM docs and compatibility manifest                           |
| Editor capability matrix              | Stage-1 scene/ESM/sourcefile/asset CRUD/Code Editor/Launch support, autosave semantics, unsupported resource fail-closed list and owner approval                                                                              | MMOOMM authoring docs and contract package                       |
| Colyseus responsibility matrix        | Schema/policy/token/message/reconnect/presence ownership, audience, lifetime, seat TTL and scaling limits                                                                                                                     | Product contracts and Platformo host docs                        |
| Compatibility decision record         | Platformo/MMOOMM/Editor/Engine/Colyseus/Schema/Zod/wrapper versions, Git-delivery/private status, release cadence, patch matrix and upgrade exclusions                                                                        | Both repositories' compatibility docs                            |
| Shared capability specification       | Canonical location, versioning and cross-repository compatibility reference                                                                                                                                                   | Platformo-neutral contract package                               |
| Handoff manifest                      | URL/parameters or blocker, commits/branches/PRs, ownership/sync map, residual gameplay/future proposals, commands/results/CI links, measurements, verified versions/Editor proof, preserved checks and unverified limitations | Versioned handoff evidence                                       |

## Target Repository Layout

Create the following layout in the existing MMOOMM repository after owner approval:

```text
universo-mmoomm-playcanvas/
├── AGENTS.md
├── README.md
├── LICENSE.md / NOTICE.md / SBOM artifact policy
├── package.json
├── pnpm-workspace.yaml
├── turbo.json
├── packages/
│   ├── contracts/                 # MMOOMM bundle/product DTO/Schema/protocol/policy contracts
│   ├── authoring/                 # metahub/app config, scenes, scripts, assets metadata
│   ├── runtime/                   # PlayCanvas game runtime and Colyseus client adapter
│   ├── server-policy/             # authoritative room/economy/mining policy modules
│   └── testing/                   # fixtures, semantic-diff and browser oracles
├── apps/
│   └── preview/                   # optional stubbed visual preview; never integration proof
├── tools/
│   ├── bundle/                    # deterministic import/export/stage/apply CLI
│   └── scripts/                   # build, compatibility and evidence scripts
├── tests/
│   ├── integration/
│   └── e2e/
└── docs/
```

Package names and internal structure are technical outputs of the Phase 0 dependency graph, not assumed owner choices. Until that analysis is complete, use `TBD_CONTRACT_PACKAGE` in configuration and documentation. Do not assume the `@universo-react` scope for product or contracts packages.

### Repository And Clean-Checkout Policy

-   Pin Node `>=22.12.0` and the locally validated Node `22.22.0` toolchain; commit `pnpm@12.4.1` via `packageManager`.
-   Commit a frozen lockfile and a version catalog in `pnpm-workspace.yaml`; product dependency versions follow the Platformo catalog until an owner-approved divergence is documented.
-   Frontend TSX packages use dual CJS/ESM builds with format-appropriate `.d.mts`/`.d.cts` declarations and `dist/` entry points; a top-level `.d.ts` is added only for legacy/tooling consumers.
-   Cross-package imports use declared package names. Relative imports may stay only inside one package; absolute Platformo paths and neighboring-checkout paths are forbidden in committed code/tests.
-   Acceptance runs in two empty directories with only the MMOOMM clone, fixed-revision Git dependencies and approved upstream packages available. A neighboring Platformo source checkout must not be needed for `test:fast`.
-   Evidence for each clean run includes both revisions, Git dependency revision/lockfile, install/build/focused-test logs, dependency tree, built/stubbed artifacts and a byte/semantic comparison of results.

## Platformo Affected Areas

| Area                                                                                                                         | Expected change                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/universo-react-types`                                                                                              | Keep only neutral PlayCanvas project/snapshot/manifest contracts; move MMOOMM economy/visual-lab/runtime-metadata contracts to product contracts; add additive verified Git/local-artifact source kinds in `src/common/packages.ts`           |
| `packages/universo-react-utils`                                                                                              | Own neutral canonical bundle/manifest serialization, semantic diff, checksum and validation helpers                                                                                                                                           |
| New `packages/universo-react-playcanvas-host`                                                                                | Own generic `PlayCanvasHostBridge`, application lifecycle, script loading, host facade, resize/input/cleanup contract                                                                                                                         |
| `packages/universo-react-playcanvas-editor-backend`                                                                          | Own protocol DTO/validation and route surface only; no bundle storage, DB/file orchestration or scene persistence                                                                                                                             |
| `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/`                                                  | Own bundle/project/scene/binding/sourcefile storage and orchestration; replace hardcoded MMOOMM scene derivation with a neutral extension hook; remove only the PlayCanvas checksum dependency edge; support external product package sources |
| `packages/universo-react-metahubs-backend/src/domains/packages/`                                                             | Resolve verified Git-sourced product artifacts without hardcoded monorepo paths; add internal catalog ingestion/bootstrap without external registry publication                                                                               |
| `packages/universo-react-apps-template-mui`                                                                                  | Reduce `PlayCanvasCanvasWidget` to a thin canonical MUI shell using the host package and typed product widget adapter; retain `StandardDialog`/`EconomyDialog`, tables/cards/forms and no reverse product dependency                          |
| `packages/universo-react-applications-backend/src/realtime/`                                                                 | Generalize room host, add trusted Node-side product adapter loader and Schema/policy factory registration; keep auth/matchmaking/transport and temporary economy/bridge routes Platformo-owned in stage 1                                     |
| `packages/universo-react-applications-backend/src/services/runtimeEconomy*` and `src/persistence/economyIdempotencyStore.ts` | Keep controller/service/support/idempotency, flight-room bridge and ledger infrastructure; scope idempotency by workspace; delegate only pure MMOOMM policy/codenames during extraction                                                       |
| `packages/universo-react-modules-engine`                                                                                     | Remove `process.cwd()` coupling; add deterministic compilation API and version-aware package allowlist                                                                                                                                        |
| `packages/universo-react-colyseus-client` / `colyseus-server`                                                                | Preserve 0.17 wrappers; enforce one Schema runtime and expose protocol compatibility checks                                                                                                                                                   |
| `packages/universo-react-core-frontend`                                                                                      | Keep import-map delivery deterministic; move host-specific concerns behind the host package where practical                                                                                                                                   |
| `tools/testing/e2e/`                                                                                                         | Add extraction contract, Editor write-back, multi-user runtime, visual and rollback suites; build once per gate                                                                                                                               |
| `.github/workflows/`                                                                                                         | Add always-run classifier, focused jobs, integration job and preserved full regression gate                                                                                                                                                   |
| `docs/`, package READMEs, agent instructions                                                                                 | Document the new ownership, workflow, compatibility, security and recovery model                                                                                                                                                              |

## Source Of Truth Matrix

| Data class                            | Format                                     | Canonical source                                                                 | Owner                                    | Generator / writer                                             | Synchronization / version                                                       |
| ------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Metahub/app configuration             | Versioned TS/JSON authoring sources        | MMOOMM `authoring` package                                                       | MMOOMM                                   | Product generator → Platformo import                           | Exact bundle/product version                                                    |
| Scene hierarchy and script components | PlayCanvas scene JSON                      | Versioned scene JSON in authoring bundle                                         | MMOOMM                                   | Editor exports patch; bundle CLI stages/applies                | Base-hash conflict check; semantic normalization                                |
| ESM script source                     | `.mjs` plus JSDoc attribute contract       | Repository source                                                                | MMOOMM                                   | Product build → script asset pipeline                          | Hash-verified artifact; one `Script` subclass                                   |
| Script artifact cardinality           | Runtime registry contract                  | Exactly one exported PlayCanvas `Script` subclass per `.mjs`/artifact in stage 1 | MMOOMM + Platformo loader                | Publication and browser loader enforce the same exact-set rule | Contract version + artifact hash                                                |
| Scene script bindings                 | Derived relational projection              | Canonical scene JSON                                                             | Platformo storage / MMOOMM semantics     | Atomic reconciliation on scene save/import                     | Same transaction; no independent writer after cutover                           |
| Script order                          | `components.script.order`                  | Canonical scene JSON                                                             | MMOOMM                                   | Deterministic runtime projection                               | Contract version; no `sortOrder` authority                                      |
| Code Editor sourcefiles               | Sourcefile REST records + repository files | Repository source files                                                          | MMOOMM                                   | Editor REST write-back → bundle export                         | Stable sourcefile identity; parse/recompile/invalidate for script-bearing files |
| Asset metadata                        | Bundle manifest + Editor asset records     | Bundle manifest                                                                  | MMOOMM                                   | Product import/export                                          | Compatibility matrix; unsupported types fail closed                             |
| Binary models/textures/audio          | Deferred external storage references       | Separate future decision; no Git LFS                                             | Undecided                                | None in stage 1                                                | S3 backups are not a working disk                                               |
| Runtime manifest                      | Published JSON manifest                    | Published project state                                                          | Platformo                                | Platformo publication                                          | `snapshotHash`/drift contract                                                   |
| Snapshot fixture                      | Generated JSON                             | Authoring sources                                                                | MMOOMM generator                         | Generator only; never hand-edited                              | Fixture contract + drift + immutable baseline                                   |
| Colyseus Schema classes               | Versioned Schema subclasses                | MMOOMM `contracts` package                                                       | MMOOMM                                   | Trusted Node loader / browser bundle                           | Protocol version + schema fingerprint; one Schema runtime                       |
| Economy/mining/room policy            | Typed product modules/SDK adapters         | MMOOMM `server-policy` package                                                   | MMOOMM policy / Platformo infrastructure | Platformo host invokes scoped adapter                          | Exact package version + compatibility record                                    |
| Durable domain data                   | PostgreSQL/metahub records                 | Platformo stores                                                                 | Platformo                                | Existing stores only                                           | Workspace/RLS/ledger invariants                                                 |

## Phase 0 — Owner Decisions, Baseline, And Safety Gates

-   [ ] Verify the owner decisions recorded on 2026-11-27 and re-check current Platformo `main` against `62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2`; report drift before implementation and do not declare a newer revision compatible without tests.
-   [ ] Verify the observed target URL and local clone. Read-only remote check on 2026-11-26 confirmed `teknokomo/universo-mmoomm-playcanvas`, default branch `main`, public visibility, non-empty repository and no license metadata. License/history remain blockers; do not normalize local remotes or rewrite the README before approval.
-   [ ] Produce the file/symbol component inventory and remaining Platformo gameplay register with every field listed in Required Delivery Artifacts; verify coverage against the current source revision.
-   [ ] Build the factual direct/transitive MMOOMM→Platformo dependency graph before moving code. Classify every edge as shared React/Express/TypeScript contract/component, Platformo-internal implementation behind an API/adapter, or MMOOMM-specific source; record target repository and reason. Do not move whole packages merely to satisfy installation.
-   [ ] If remote rights are insufficient, prepare a local versioned delivery and an exact missing-permission request. Do not mark remote creation/update complete without remote/API read or write evidence.
-   [ ] Apply the recorded history decision: new MMOOMM product history plus provenance manifest containing source commit, path, hash, author/license metadata and import command. Do not perform filtered historical import unless the owner later changes this decision.
-   [ ] Verify the temporary stage-1 cardinality profile against every existing MMOOMM scene/script before enforcing it: one exported `Script` subclass per artifact and one enabled binding per script asset per scene. If any existing case violates it, stop and propose a compatible design; architecture must allow later extension and unsupported cases must fail without data loss.
-   [ ] Apply the recorded Editor source-of-truth decision: repository scene/source files are canonical; Editor storage is a working editing area; ZIP is allowed transport, not the only exchange mechanism.
-   [ ] Apply the recorded stage-1 Editor capability matrix: scene + ESM parse/bind/publish + sourcefile save/revert/conflict are mandatory. Full Asset CRUD, Code Editor autosave, Launch, broad binary import and arbitrary upstream ZIP round-trip are excluded unless proven necessary. Preserve existing working capabilities and the minimum asset-metadata operations required by current MMOOMM import/publication/run; document the profile boundaries.
-   [ ] Freeze the extraction compatibility matrix and effective Editor build lock:

```text
Platformo             0.91.0-alpha @ 62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2
pnpm                   12.4.1
Node                    >=22.12.0 (Editor build/CI uses exact 22.22.0)
Turbo                  2.10.12
PlayCanvas Editor      v2.30.4 @ cf296bcb669bdcb168778bf2979160a9fe8f67de
Editor Engine          2.21.3
Runtime Engine         2.21.4
Effective Editor lock  attribute-parser 1.10.1; esbuild 0.27.4; markdown-it 14.1.1
                       vite 7.3.2; postcss 8.5.23; typescript 5.9.3
editorBuildLockHash    SHA-256 of canonical JSON path+hash list for lockfile, local Editor manifest and vendored upstream manifest
Colyseus Core          0.17.50
Colyseus SDK           0.17.43
Colyseus Schema        4.0.31 (single runtime target; lockfile currently also contains 4.0.25)
WS transport           0.17.13
```

The local effective Editor lock intentionally differs from the tagged upstream manifest; semantic tests must run against this recorded combination, not merely the `v2.30.4` label.

-   [ ] Complete the compatibility decision record: wrapper versions (`playcanvas-engine`, `colyseus-client`, `colyseus-server`, `types`, `utils`), their current private/E404 status and fixed-revision Git-delivery mapping, Zod version/override/peer policy, `playcanvas` release-age exception, supported Platformo patch window and release cadence. Colyseus `0.18`/Schema `5` remains an explicitly unsupported upgrade line.
-   [ ] Choose and lock the single-Schema resolution before Phase 1 exit: an SDK version compatible with Schema `4.0.31`, or a reviewed PNPM override with golden wire proof. A peer pin alone is not acceptance.
-   [ ] Audit generated product-table RLS policies. Record the current uncertainty explicitly; service-layer workspace/owner isolation is proven, while external RLS coverage must not be claimed without evidence.

-   [ ] Record current CI/test baseline: cold/warm install, full build, Editor build, MMOOMM generator, drift, runtime E2E, package/task coverage, retries and environment. Do not claim acceleration yet.
-   [ ] Apply the recorded Colyseus responsibility matrix: Platformo owns platform authentication, permissions and existing transport; MMOOMM owns product Schema/policy. Preserve the 30-second reconnect window, one stable ship per user per room, single-process `LocalPresence`, reconnect re-authorization, rights revocation, application/workspace isolation and existing integration scenarios. No separate process or full server-logic migration is required.
-   [ ] Run rights/license/NOTICE/SBOM audit for Platformo, vendored Editor, Colyseus, PlayCanvas Engine and all transitive runtime dependencies.
-   [ ] Run history-wide secret/PII/internal-path scan. Revoke/rotate any discovered secret before rewriting history.
-   [ ] Create coordinated feature branches in both repositories. Record the compatible revision of the other repository in each PR.
-   [ ] Exit gate: inventory and owner decisions are recorded and baseline is captured. Rights, license, provenance, secret/PII and security blockers must be resolved before any push, publish or public source import; only non-blocking limitations may be explicitly accepted.

## Phase 1 — Git-Delivered Contracts And Repository Skeleton

-   [ ] Create the MMOOMM workspace skeleton, `package.json`, lockfile, Turbo configuration, ESLint/Prettier, TypeScript dual-build configuration and CI workflows.
-   [ ] Normalize the existing scaffold only after Phase 0 approval: canonical `origin`, README heading, `.gitignore`, license/NOTICE and CI files.
-   [ ] **Phase 1A — neutral contract surface:** reuse `teknokomo/universo-platformo-react-contracts` and create only the minimal analyzed package set needed by MMOOMM. Keep generic PlayCanvas project/snapshot/runtime-manifest contracts neutral; Platformo may re-export them from internal `types`, but no whole package is copied without dependency-graph justification.
-   [ ] If the graph identifies shared runtime code that is not a contract or stable React-stack component, keep it behind a Platformo API/adapter or propose a separate justified repository/approach; do not move it into the contracts repository merely for convenience.
-   [ ] Produce the artifact distribution matrix for every product import: `@universo-react/playcanvas-engine`, `@universo-react/colyseus-client`, `@universo-react/types`, `@universo-react/utils` and product contracts. Map each to the contracts Git repository at a fixed revision, a justified upstream replacement, or a Platformo API/adapter; do not rely on private workspace source imports in a clean checkout.
-   [ ] **Phase 1B — MMOOMM contracts:** implement `packages/contracts` only after Phase 1A is consumable, with:
    -   authoring-bundle schema and product HTTP DTO/Zod validators;
    -   product `FixedTickSceneState` Schema subclasses, `protocolVersion`, schema fingerprint and message schemas;
    -   `MmoommRuntimeAdapter` extending the Platformo-neutral `PlayCanvasHostBridge`, not replacing it;
    -   economy/mining/room policy interfaces and compatibility matrix types.
-   [ ] Do not bundle `@colyseus/schema`. Declare a compatible peer/dependency policy and enforce one resolved runtime copy using the Phase 0 SDK/override decision.
-   [ ] Version the Platformo integration contract in the contracts Git repository, covering identity/workspace scope, publication, data/ledger operations, runtime manifest/lifecycle, Colyseus auth/state/messages and compatibility errors. Record package/spec version, fixed Git revision, export format and clean-checkout consumption.
-   [ ] Keep shared capability specifications in the Platformo-neutral contract package, version them with that package and reference the exact version from MMOOMM documentation/tests.
-   [ ] Generate supplemental OpenAPI/JSON Schema artifacts from the canonical contract and add generator-drift tests. Document semver/breaking-change behavior; `0.x` is not promised as a stable API.
-   [ ] Create the temporary dependency record for the prepared Platformo instance: exact version/revision, acquisition method, dependency closure, required artifacts and explicit boundaries.
-   [ ] Prove Git-based delivery on PNPM `12.4.1`: consume a fixed contracts-repository commit, run any required package prepare/build, resolve the full transitive closure, and commit the MMOOMM lockfile. Do not depend on changing `main`.
-   [ ] Ensure consumed manifests contain standard semver/runtime dependencies and no unresolved `workspace:`/`catalog:` protocols. Keep the contracts repository's own workspace/catalog internal; prepare consumer-safe package output without weakening `.npmrc`, `onlyBuiltDependencies`, trust or supply-chain protections.
-   [ ] Test clean install/build/focused tests from an empty MMOOMM checkout with no neighboring Platformo monorepo. Separately test integration against the pinned real Platformo instance; Git delivery does not replace application publication/run.
-   [ ] If direct Git delivery is impossible or unjustifiably complex, stop at a decision gate with the exact cause and propose the smallest verifiable transitional artifact. Do not enable a registry or publish packages automatically.
-   [ ] Add package export/provenance tests and consumer smoke tests from both repositories.
-   [ ] Introduce the minimum always-run classifier, `RQ-*`/test IDs and JSON evidence manifest in Phase 1; Phase 7 expands and finalizes them rather than creating them after cutover.

Example package shape:

```json
{
    "name": "TBD_CONTRACT_PACKAGE",
    "version": "0.1.0",
    "type": "module",
    "main": "./dist/index.cjs",
    "module": "./dist/index.js",
    "types": "./dist/index.d.ts",
    "exports": {
        ".": {
            "import": { "types": "./dist/index.d.mts", "default": "./dist/index.js" },
            "require": { "types": "./dist/index.d.cts", "default": "./dist/index.cjs" }
        },
        "./bundle": {
            "import": { "types": "./dist/bundle.d.mts", "default": "./dist/bundle.js" },
            "require": { "types": "./dist/bundle.d.cts", "default": "./dist/bundle.cjs" }
        },
        "./colyseus": {
            "import": { "types": "./dist/colyseus.d.mts", "default": "./dist/colyseus.js" },
            "require": { "types": "./dist/colyseus.d.cts", "default": "./dist/colyseus.cjs" }
        },
        "./host": {
            "import": { "types": "./dist/host.d.mts", "default": "./dist/host.js" },
            "require": { "types": "./dist/host.d.cts", "default": "./dist/host.cjs" }
        }
    },
    "peerDependencies": {
        "@colyseus/schema": "4.0.31"
    }
}
```

Example protocol contract:

```ts
export const MMOOMM_PROTOCOL_VERSION = 1 as const

export interface RoomHandshake {
    protocolVersion: typeof MMOOMM_PROTOCOL_VERSION
    schemaFingerprint: string
    applicationId: string
    workspaceId: string
    productVersion: string
}

export function assertCompatibleHandshake(
    input: unknown,
    expected: Pick<RoomHandshake, 'protocolVersion' | 'schemaFingerprint'>
): asserts input is RoomHandshake {
    const parsed = roomHandshakeSchema.parse(input)
    if (parsed.protocolVersion !== expected.protocolVersion) {
        throw new ProductCompatibilityError('MMOOMM_PROTOCOL_MISMATCH')
    }
    if (parsed.schemaFingerprint !== expected.schemaFingerprint) {
        throw new ProductCompatibilityError('MMOOMM_SCHEMA_MISMATCH')
    }
}
```

The host runs this check before `onJoin`; application/workspace identity is then bound to the authenticated Platformo token, never trusted from the client alone.

-   [ ] Tests: Vitest schema/type tests, package export tests, `pnpm why @colyseus/schema`, browser/server bundle audit, golden encode/decode tests, provenance verification.
-   [ ] Exit gate: a clean MMOOMM checkout installs and tests the contract package without a Platformo source checkout.

## Phase 2 — Canonical Authoring Bundle And Synchronization CLI

-   [ ] Establish the minimal Platformo-neutral serialization/checksum and `PlayCanvasHostBridge` interfaces before implementing the product bundle; full host/compiler/registry seams are completed in Phase 4.
-   [ ] Move product authoring sources out of `tools/testing/e2e/support/mmoommAppGeneratorData.ts` and `mmoomm-app-export/` into `packages/authoring` without changing behavior.
-   [ ] Move built-in PlayCanvas scripts from `metahubs-backend/.../builtin-script-assets/` into `packages/authoring` and retain only a platform-owned import mechanism.
-   [ ] Move existing product-specific contracts/behavior out of neutral Platformo layers: `economyRuntime` DTO/error vocabulary, `MMOOMM_*`/`MmoommVisualLabScene`/`mmoommRuntimeMetadata` schemas and `deriveMmoommMetadataFromEditorEntities`. Replace hardcoded scene derivation with a neutral extension hook/product adapter; add an architecture test forbidding `mmoomm`/`MMOOMM` in neutral `types` and generic `playcanvas-projects`.
-   [ ] Enforce one exported PlayCanvas `Script` subclass per `.mjs`/artifact in stage 1, matching the current browser exact-set contract. Reject zero, two-or-more, duplicate or missing `scriptName`; multi-class artifacts are a separate future design.
-   [ ] Define the ESM contract explicitly: `.mjs`, `export class ... extends Script`, static `scriptName`, JSDoc attribute types/defaults, static imports/import-map rewrite before the SPA main module, `scriptsLoaded` gating and hot-reload state/listener transfer. Scope the legacy `ScriptType` warning to `.js` only and update the stale scripting skill/docs.
-   [ ] Replace virtual `@shared/*` imports with declared package imports, or define a deterministic alias/import-map as part of the published runtime contract. Add a clean-checkout module-resolution test.
-   [ ] Define deterministic bundle format:

```json
{
    "schemaVersion": 1,
    "product": "universo-mmoomm",
    "productVersion": "0.1.0",
    "platformCompatibility": {
        "platformRevision": "62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2",
        "editor": "v2.30.4",
        "editorBuildLockHash": "sha256:...",
        "runtimeEngine": "2.21.4",
        "colyseusProtocol": 1
    },
    "projects": [
        {
            "codename": "mmoomm_authoring",
            "name": { "en": "MMOOMM Authoring", "ru": "MMOOMM Authoring" },
            "settingsFile": "projects/mmoomm-authoring/settings.json",
            "scenes": [
                {
                    "codename": "space",
                    "file": "projects/mmoomm-authoring/scenes/space.json",
                    "sha256": "..."
                }
            ],
            "scripts": [
                {
                    "assetId": "stable-semantic-id",
                    "file": "projects/mmoomm-authoring/scripts/flight-control.mjs",
                    "scriptName": "FlightControl",
                    "sha256": "..."
                }
            ],
            "sourcefiles": [],
            "assets": []
        }
    ],
    "modules": [],
    "provenance": {
        "generator": "mmoomm-authoring-bundle",
        "sourceRevision": "...",
        "normalization": ["sorted-keys", "volatile-ids-removed", "timestamps-excluded"]
    }
}
```

-   [ ] Include both MMOOMM Editor projects and the Visual Linkup Lab in bundle acceptance. Prove project selection by `projectCodename`, project-aware publication/runtime selection, and parity between Editor-uploaded scripts and the built-in script catalog.
-   [ ] Implement deterministic serializer, semantic diff, base-hash conflict detection, loss detection and recovery. Byte equality is required only for immutable files.
-   [ ] Implement CLI commands: `bundle validate`, `bundle export`, `bundle import`, `bundle stage`, `bundle apply`, `bundle status`.
-   [ ] Editor changes are exported as a patch with base hash. The CLI stages changes and requires explicit apply/PR; it never silently overwrites repository files.
-   [ ] Platformo `metahubs-backend/playcanvas-projects` owns bundle storage, checksum conflicts, sourcefile persistence and scene/binding orchestration. `playcanvas-editor-backend` exposes only protocol DTO/validation/routes.
-   [ ] Convert the generator to the scene-canonical model in shadow mode. Keep the existing direct `sceneScriptBindings` writer and old path operational until Phase 3 reconciliation passes acceptance; switch the generator to the reconciled writer atomically or behind a tested flag, and remove the old writer only in Phase 8.
-   [ ] Tests: round-trip, ID/timestamp/order normalization, missing-link detection, duplicate IDs, path traversal, symlink/archive limits, conflict/recovery and two clean-environment reproducibility.
-   [ ] Exit gate: repository sources can create/import a project, export it again, and prove semantic equivalence plus deliberate-loss detection.

## Phase 3 — Editor Scene, Binding, And Sourcefile Write-Back

-   [ ] Make scene JSON canonical for `components.script.scripts`, `components.script.order`, enabled state and attribute values.
-   [ ] On scene save/import, atomically reconcile the derived `_mhb_playcanvas_scene_script_bindings` projection in the same transaction.
-   [ ] Preserve the current one-binding-per-script-asset-per-scene constraint for the first stage and document it. Any future multi-instance expansion requires a separate schema decision.
-   [ ] Derive runtime script order from `components.script.order`; do not depend on ambiguous `binding.sortOrder`.
-   [ ] Integrate Code Editor sourcefiles REST persistence into bundle export/import and repository write-back. Keep the existing checksum/replay/rollback behavior.
-   [ ] Define sourcefile identity and its relationship to script assets. Script-bearing sourcefile edits must reparse, recompile and invalidate generated artifacts. Rename is either an atomic move with reference repair or explicit delete/create with stable mapping; add edit/rename → export → publish → runtime proof.
-   [ ] Define autosave versus explicit save/revert/conflict semantics for the approved Editor capability matrix; do not claim autosave or Launch support without browser evidence.
-   [ ] Preserve and test bounded persistence: 5 MiB limit, optimistic checksum, path locks, symlink protection, atomic rename, bounded JSON depth/node/string/array/object sizes and the exact MIME allowlist. Keep documentation and drift checks synchronized with the allowlist.
-   [ ] Add conflict responses with localized user-facing states and stable error codes. Do not expose raw storage paths, IDs, tokens or protocol payloads.
-   [ ] Preserve iframe origin/sandbox, `window.config` sanitization, CSRF, compatibility-token expiry and exact-origin WebSocket checks.
-   [ ] Normalize volatile IDs/timestamps/order only through explicit rules. Byte equality applies only to immutable source/assets with justified hashes; ZIP is transport, not round-trip proof.
-   [ ] Detect meaningful loss of script link, asset reference, attribute, order or parenting; require user-visible resolution/recovery instead of overwrite.
-   [ ] Stop the extraction phase if the pinned Editor API cannot preserve these semantics or if write-back requires a schema/template version bump; return to owner review rather than hiding the gap.

Example reconciliation boundary:

```ts
await executor.transaction(async (tx) => {
    const scene = await loadScene(tx, sceneId)
    assertExpectedChecksum(scene.checksum, input.baseChecksum)

    const bindings = parseSceneScriptComponents(scene.payload)
    validateUniqueScriptAssets(bindings)
    const affectedScriptAssetIds = collectAffectedScriptAssetIds(bindings)

    await writeScenePayload(tx, sceneId, input.payload)
    await replaceDerivedSceneScriptBindings(tx, sceneId, bindings)
    await invalidateGeneratedScriptArtifacts(tx, { projectId, scriptAssetIds: affectedScriptAssetIds })
})
```

-   [ ] Preserve filesystem rollback/compensation for generated artifacts; the DB transaction alone is not atomic with file writes.

-   [ ] Tests:
    -   Jest service tests for atomic reconciliation, rollback, stale artifact invalidation and conflict behavior.
    -   PostgreSQL integration tests for transaction isolation and concurrent saves.
    -   Playwright Editor tests for script attach/order/attribute edit, sourcefile save/revert, close/reopen, publish and runtime manifestation.
-   [ ] Exit gate: a real Editor scene/script change reaches versioned repository sources and the published runtime without stale bindings.

## Phase 4 — Neutral Platformo Host, Compiler, Registry, And Checksum Seams

-   [ ] Move the runtime-manifest checksum helper to `@universo-react/utils` and remove only the PlayCanvas checksum import edge from `metahubs-backend`; do not claim removal of unrelated legitimate applications-backend dependencies. `@universo-react/utils` is the sole owner of canonical bundle/manifest serialization.
-   [ ] Create `@universo-react/playcanvas-host` with:
    -   platform-neutral `PlayCanvasHostBridge`;
    -   one application per canvas;
    -   bounded resize and input ownership;
    -   deterministic script artifact loading and hash verification;
    -   narrow `__universoHost` facade;
    -   cleanup/disposal and error states.
-   [ ] Register `MmoommRuntimeAdapter` through an explicit versioned widget/adapter interface; it extends `PlayCanvasHostBridge` and contains no generic Platformo host contract.
-   [ ] Define one widget adapter seam with lifecycle plus typed HUD/toolbar view models and actions. `apps-template-mui` retains `StandardDialog`, canonical tables/cards/widgets, layout, theme and authorization context; the product adapter supplies data/controllers only and never creates a parallel shell. Move/re-export the existing `PlayCanvasHostBridge` rather than duplicating it.
-   [ ] Reduce `PlayCanvasCanvasWidget` to a MUI shell that selects the product adapter and renders existing controls/dialogs.
-   [ ] Remove the relative cross-root E2E helper import from `apps-template-mui`; move shared proof utilities to a declared package or test harness.
-   [ ] Replace hardcoded Editor artifact path resolution with a package artifact resolver.
-   [ ] Refactor module compilation to accept explicit `resolveDir`/`nodePaths` or a virtual resolver while preserving the existing source-in/code-out API. Remove `process.cwd()` dependence without adding file-I/O lifecycle parameters; prove identical output from different working directories.
-   [ ] Replace the simplified `stepFixedTickMovement` sandbox shim with the real host capability or forbid product-policy imports until parity is proven; add golden parity tests for occupied/oriented collision behavior.
-   [ ] Extend `@universo-react/types/src/common/packages.ts` additively with verified Git/local-artifact source descriptors. Existing workspace snapshots remain valid without compatibility branches, backfill or a template/schema bump.
-   [ ] Make package import allowlists data-driven and version-aware; do not add legacy resolution branches.
-   [ ] Support the product runtime/server-policy package from the MMOOMM Git repository at a fixed revision through the trusted Node-side loader, with integrity/provenance and compatibility checks. Do not use a public/private package registry.
-   [ ] Add an owner-approved internal catalog ingestion/bootstrap path using the existing `upsertPackageRegistryItem`: admin CLI/service or deployment configuration consumes the verified Git-sourced build artifact with exact-version, integrity, provenance and compatibility validation. Prove on a fresh database that the approved product version appears in the catalog and can be attached; do not add a migration solely to seed a product package.
-   [ ] Tests: package-boundary architecture tests, compiler determinism, artifact resolver, version mismatch, no-cycles checks, host lifecycle/cleanup and script-loading parity.
-   [ ] Exit gate: the product runtime can be built and hosted without importing Platformo internals or relying on monorepo-relative paths.

## Phase 5 — Product Runtime And Colyseus Authoritative Contract

-   [ ] Move `FlightControl`, `FollowCamera`, `RemoteShips`, flight math, product scene logic and HUD adapters into `packages/runtime`.
-   [ ] Move MMOOMM pure room/economy/mining policy into `packages/server-policy`. Product code receives a scoped SDK/context and never imports `DbExecutor`, Knex, Supabase, ledgers or Platformo stores directly.
-   [ ] Keep temporary Platformo dependencies for the first extraction stage: economy controller/service/support/idempotency, `runtimeFlightRoomBridge`, generic room host/auth/matchmaking, ledger/runtime-row infrastructure and current route registration. These are platform infrastructure, not retained legacy product copies; move route ownership only in a later stabilized adapter phase.
-   [ ] Keep the generic room host, matchmaking, auth, origin filtering, DB/ledger adapters and transport in Platformo.
-   [ ] Add a Platformo registration API for product Schema/policy factories. Include `protocolVersion` and `schemaFingerprint` in signed room options, scope validation and room identity before `onJoin`.
-   [ ] Add a trusted Node-side product adapter installation/loader and bootstrap registration seam: exact version, integrity/provenance allowlist, neutral factory interface and fail-closed startup. Do not reuse the Editor artifact resolver or isolated-vm shims as a Schema/policy loader; prove deployment and rollback.
-   [ ] Preserve reconnect semantics: non-awaited `onDrop` seat reservation, final cleanup in `onLeave`, 30-second seat TTL, `Deferred` behavior, one ship per user and exactly-once cleanup. Document single-process `LocalPresence` and the absence of guaranteed automatic presence cleanup.
-   [ ] Load product room policy and Schema classes by exact package version and protocol fingerprint.
-   [ ] Enforce one Schema runtime copy on server and browser. Add `pnpm why`/bundle audit to CI.
-   [ ] Define room lifecycle explicitly: `onCreate`, static `onAuth`, `onJoin`, `onMessage`, fixed tick, `onDrop`, `onReconnect`, `onLeave`, `onDispose`.
-   [ ] Define auth payload: Platformo-issued scoped token, application/workspace/product version, nonce/expiry, principal and role. No client-provided authority.
-   [ ] Accept validated intents only. Keep position, inventory, physics results, cooldowns, quantities and progression server-owned.
-   [ ] Scope economy idempotency by application, workspace, user and key/fingerprint so the same principal cannot replay a key from workspace A into workspace B. Prefer a no-DDL hash/lookup fix; if a unique-scope migration is required, obtain explicit owner approval and register it through the platform migration process.
-   [ ] Preserve client prediction/interpolation/reconciliation and localized reconnect states.
-   [ ] Tests:
    -   Vitest pure movement/mining/economy policy and Schema golden tests.
    -   Jest room auth/message/rate-limit/reconnect tests.
    -   Real Core/SDK/Schema/transport integration tests.
    -   Two-browser Playwright tests for join, movement, mining, economy, reconnect, leave, isolation and version mismatch.
-   [ ] Exit gate: real two-user behavior matches the current flight/economy/mining baseline with server authority intact.

## Phase 6 — Shadow Generator, Publication, Integration, Performance, And Rollback

-   [ ] Move the canonical MMOOMM generator into the product repository. Platformo receives a bundle and publishes it through existing APIs.
-   [ ] Keep the existing Platformo generator operational until the new generator passes semantic parity and integration acceptance.
-   [ ] Regenerate only affected application/metahub snapshot fixtures through the product flow. Never hand-edit generated JSON.
-   [ ] Preserve `tools/fixtures/mmoomm-runtime-pre-extraction-baseline.json` byte-for-byte:

```text
SHA-256 ee6025ab24f00ffaa3b88cd3f3ab34f27290e4662876d3584de4ab51e6667c00
```

-   [ ] Regenerate only the six application/metahub snapshots through the generator; update fixture contracts, `snapshotHash` and drift checks coherently. Run `snapshot-import-mmoomm-app-parity.spec.ts` and a negative test proving any baseline change fails.
-   [ ] Before and after regeneration, verify `git diff --exit-code` for the immutable baseline and its SHA-256; changed generated snapshots require semantic-diff evidence.
-   [ ] Rerun `mmoommScriptAssetsProof` current-versus-historical parity after extraction.
-   [ ] Assert schema and template versions are unchanged in tests.
-   [ ] Run the new generator/publication path in shadow mode alongside the still-working Platformo path; no canonical CI/docs switch and no old-source deletion occurs in this phase.
-   [ ] Prove rollback on a test environment by restoring the previous compatible Platformo/MMOOMM revisions and recreating the application from the previous generated fixture. Do not destructively reset an existing database.
-   [ ] Exit gate: old and new paths each work independently, semantic/integration evidence is attached, and rollback preserves sources/data; full regression is delegated to Phase 7.

## Phase 7 — CI, Full Test System, Performance, And Evidence

### Three Validation Loops

| Loop                  | Environment                                                         | Commands / dependencies                                                                          | Pass criteria                                                                                            | Forbidden suites                                     | Evidence                                              |
| --------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------- |
| Fast MMOOMM           | Clean MMOOMM checkout; no Platformo source checkout                 | `test:fast`, `test:build`, bundle/fixture contract; fixed-revision Git artifact matrix           | Lint/type/unit/build pass; no undeclared neighboring imports; one Schema copy                            | Full Platformo build, unrelated application E2E      | U-01–U-04, U-10–U-11, U-14, U-17, clean-run logs      |
| Platformo integration | MMOOMM checkout + pinned Platformo checkout; local Supabase minimal | Extraction integration wrappers, Editor build, generator/drift/runtime, real PostgreSQL/Colyseus | Import/export/write-back/publish/run pass; two-user isolation/denial/version cases pass; rollback proven | Stub-only integration claims; `pnpm dev`             | I-01–I-05, P-01–P-11, R-02                            |
| Full regression       | Platformo full existing gate plus affected consumers                | Existing full gate and preserved branch-required checks                                          | No material regression coverage removed; old/new paths pass before cutover                               | Selective skip for root/lockfile/CI/workflow/unknown | U-12, old/new CI evidence, branch protection evidence |

### Change-Category Contract

| Category                          | Example changed paths                                                 | Required checks                                   | Must not run by default   |
| --------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------- | ------------------------- |
| Configuration                     | product config, template data, constants                              | product unit, bundle/fixture contract             | unrelated application E2E |
| Editor scene/script               | scenes, `.mjs`, script metadata/bindings                              | Editor unit, semantic round-trip, focused browser | unrelated platform suites |
| Gameplay                          | flight, economy, mining modules                                       | product unit, runtime proof                       | unrelated app generators  |
| Shared contract/package           | types, Schema, public exports                                         | changed packages plus `...dependents` integration | no dependent omission     |
| Root/lockfile/CI/workflow/unknown | root manifests, workspace/Turbo config, workflows, unrecognized paths | full gate or explicit expanded plan               | selective skip            |

Classifier acceptance includes positive and negative cases for every category, dependent selection for shared contracts, and safe fallback for root/unknown/shallow-history/no-match/untracked changes. Untracked files are not silently ignored; dirty-worktree acceptance fails closed or records them explicitly.

### CI Safety Policy

-   [ ] Add an always-required classifier job. Do not use workflow-level `paths` as the only required gate.
-   [ ] Use explicit base/head and `fetch-depth: 0` for affected selection.
-   [ ] Do not assume PNPM affected selection uses a merge base; verify direct `git diff` base/head semantics and test large-history behavior.
-   [ ] Do not enable `affectedUsingTaskInputs` implicitly; Turbo `2.10.12` supports it but the repository currently has it disabled.
-   [ ] Keep an always-run classifier: when a diff exceeds 3,000 files, a path-filtered workflow is skipped only if none of the first 3,000 files match; pushes over 1,000 commits and diff timeouts always run. Add a classifier case where a matching file appears after the first 3,000 and prove full fallback. A skipped required check remains Pending.
-   [ ] Select changed packages plus dependents with `...package`; use `--fail-if-no-match`.
-   [ ] Root manifest, lockfile, workspace config, Turbo config, CI/workflow, shared contracts and unknown paths trigger full or explicitly expanded checks.
-   [ ] Test positive and negative classifier cases. A skipped required check remains Pending and cannot be treated as success.
-   [ ] Build Platformo/Editor once per integration gate and reuse the artifact for generator, drift and runtime suites.
-   [ ] Keep the existing full gate until an equivalent replacement is proven and separately approved.

Example classifier logic:

```ts
const changed = await gitDiffNames(base, head)
const decision = classifyChanges(changed)

if (decision.kind === 'full') return runFullGate()
if (decision.kind === 'unknown') return runFullGate()

await turboRun(['build', 'test', 'lint'], {
    filter: decision.packages.map((name) => `...${name}`),
    failIfNoMatch: true
})
```

### Requirement Traceability

| Requirement                                             | Phases   | Primary tests                            |
| ------------------------------------------------------- | -------- | ---------------------------------------- |
| RQ-01 Independent clean-checkout repository             | 0–1, 6   | U-11, U-17, R-01, clean-run comparison   |
| RQ-02 Canonical authoring bundle and deterministic sync | 2        | U-06, U-10, P-01, P-02, P-05             |
| RQ-03 Editor scene/binding/sourcefile write-back        | 3        | U-05, U-16, I-02, P-02–P-05              |
| RQ-04 Neutral host/compiler/registry/checksum seams     | 4        | U-03, U-04, U-11, U-13, U-14, U-16, U-18 |
| RQ-05 Authoritative Colyseus product runtime            | 5        | U-07–U-09, I-01, P-06–P-09, P-11         |
| RQ-06 Complete CI/test/evidence system                  | 7        | U-12, U-17, all required checks          |
| RQ-07 Localized runtime UX and visual proof             | 3–5, 7–8 | U-04, U-18, P-10, P-12, D-01             |
| RQ-08 Security, licensing and provenance                | 0–1, 7–8 | S-01–S-04, R-01                          |
| RQ-09 Cutover and rollback                              | 6, 8     | U-15, R-02, old/new path regression      |
| RQ-10 README/GitBook/agent documentation                | 8        | D-01, D-02                               |

Evidence manifests use these `RQ-*` IDs in `requirementIds`.

### Test Matrix

Coverage thresholds: contracts/bundle/Schema/pure policy ≥90% statements, branches, functions and lines; changed product/runtime/UI ≥80%; security, conflict, idempotency and mutation branches 100% targeted. These thresholds apply to new/changed code, not an unrelated legacy backlog.

#### Unit, Contract And Static Tests

| ID   | Layer                             | Minimum cases                                                                                                                                                                                                                            |
| ---- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U-01 | Vitest `types` / `contracts`      | Manifest/schema validation, one Schema copy, field order/fingerprint, actual Core duplicate-Schema guard path, Zod peer/override policy, protocol/fingerprint mismatch before `onJoin`                                                   |
| U-02 | Vitest Editor protocol backend    | Protocol parsing, token/origin/CSRF negatives, route shape and validation; no storage ownership                                                                                                                                          |
| U-03 | Vitest `apps-template-mui` / host | Script hash mismatch, wrong MIME, zero/two-plus exported `Script` classes, missing `scriptName`, JSDoc attributes/defaults, import-map before SPA main, hot-reload transfer, registration, entity attachment, cleanup                    |
| U-04 | Vitest widget/host                | Theme/auth/lifecycle/resize/focus/cleanup, no duplicate application, localized incompatible-version state                                                                                                                                |
| U-05 | Jest `metahubs-backend`           | Scene save ↔ `sceneScriptBindings` atomic reconciliation, rollback, checksum conflict, semantic no-op                                                                                                                                    |
| U-06 | Jest `metahubs-backend`           | Snapshot export/import/copy ID/root remap, checksum, missing/loss detection, generated manifest provenance                                                                                                                               |
| U-07 | Jest `applications-backend`       | Trusted Node loader integrity/provenance/exact-version/fail-closed startup plus Colyseus golden encode/decode: collections, `StateView` growth, array reindex, append-only field order                                                   |
| U-08 | Jest `applications-backend`       | Real-server reconnect: non-awaited `onDrop` reservation, same ship/session, 30-second seat TTL, `Deferred`, timeout/revocation, exactly-once leave, no negative concurrent-user count                                                    |
| U-09 | Jest `applications-backend`       | Economy/mining invariants: owner scope, idempotency, cooldown, `FOR UPDATE`, capacity, `RETURNING`, rollback                                                                                                                             |
| U-10 | Node contract                     | Fixture contract/drift/`snapshotHash`, injected discrepancy fails, generated snapshot is not hand-edited, baseline SHA negative check                                                                                                    |
| U-11 | Node static / clean install       | Fixed-revision Git dependency build, frozen lockfile, no `workspace:`/`catalog:` leakage, no relative cross-package or neighboring-checkout imports, no second Schema runtime, no cycles                                                 |
| U-12 | Node classifier                   | Every positive/negative category, dependents, root/lockfile/workflow/unknown/shallow/no-match fallback, PNPM `12.4.1` include-before-exclude ordering                                                                                    |
| U-13 | Vitest/Jest module runtime        | Real movement helper versus sandbox shim golden parity; occupied/oriented collision; forbidden product import until fixed                                                                                                                |
| U-14 | Vitest/Jest package registry      | Fixed-revision Git artifact integrity/provenance, exact-version resolution, incompatible artifact fail-closed, archive limits, fresh-database internal catalog ingestion and attach                                                      |
| U-15 | Node static                       | Phase 7 proves no parallel writer inside the new scene-canonical path while the old path remains isolated; after Phase 8, no duplicate product-source copies, generators or direct binding writers and one canonical serializer          |
| U-16 | Jest `metahubs-backend`           | Asset/file/script persistence, sourcefile→script parse/recompile/invalidation, rename/reference repair, replay, filesystem rollback/compensation, 5 MiB/JSON/MIME/symlink/path-lock bounds, checksum conflict and snapshot orchestration |
| U-17 | Vitest/Node compatibility         | Wrapper versions/private status and Git-delivery mapping, Zod policy, release-age exception, Platformo patch window/cadence, Schema resolution and unsupported upgrade line                                                              |
| U-18 | Node architecture/UI contract     | No MMOOMM product symbols in neutral packages; one widget adapter seam; `apps-template-mui` owns canonical MUI shell/dialogs/tables/cards and has no reverse product dependency                                                          |

#### Real PostgreSQL / Supabase Integration Tests

| ID   | Required cases                                                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| I-01 | `runtimeEconomy.integration.test.ts`: two-user isolation, same-principal cross-workspace idempotency replay rejection, concurrent fires/trades, replay/conflict, committed cooldown, persistence |
| I-02 | Editor scene/binding transaction against real PostgreSQL: atomic commit, rollback on binding failure, optimistic conflict                                                                        |
| I-03 | Snapshot import → publish → application sync → runtime-manifest persistence                                                                                                                      |
| I-04 | Workspace-enabled RLS/context: pinned connection, `set_config`, fail-closed without workspace context, service-layer owner/workspace isolation and explicit external-RLS uncertainty evidence    |
| I-05 | Legacy snapshot and incompatible-version rejection before any data mutation                                                                                                                      |

#### Playwright / Browser Tests

| ID   | Required cases                                                                                                                                                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-01 | Clean import MMOOMM sources → create/load metahub and Editor project                                                                                                                                                                               |
| P-02 | Real Editor scene edit for both MMOOMM projects and Visual Linkup Lab → save/reload → versioned write-back → project-aware re-import/publish → Platformo run                                                                                       |
| P-03 | Real ESM script edit/parse/bind/publish; exactly one exported `Script` subclass; JSDoc attributes/defaults; import-map before SPA main; hot-reload transfer; `scriptsLoaded=true`; zero/multi-class rejection; sourcefile edit/rename invalidation |
| P-04 | Two-version conflict: second save does not overwrite; resolution and recovery proven                                                                                                                                                               |
| P-05 | Meaningful-loss injection: script link, asset reference, attribute, order or parenting loss is detected                                                                                                                                            |
| P-06 | Two authenticated users: same room, movement sync, economy/mining persistence, isolation, same-principal cross-workspace idempotency replay rejection                                                                                              |
| P-07 | Negative auth: unauthenticated, non-member, cross-workspace and owner-only denial                                                                                                                                                                  |
| P-08 | Incompatible protocol/schema fingerprint in signed room options and room identity, plus duplicate Schema: localized error, no import/run/data change                                                                                               |
| P-09 | Reconnect: same ship, continued patches, no duplicate ship/leave                                                                                                                                                                                   |
| P-10 | Runtime UX: EN/RU, desktop/tablet/mobile, keyboard/focus, no raw technical leakage, no horizontal overflow                                                                                                                                         |
| P-11 | Immutable baseline parity: current runtime trace versus historical baseline                                                                                                                                                                        |
| P-12 | Visual docs shots: Editor, publish, runtime, economy, mining, error/conflict states                                                                                                                                                                |

#### Docs, Security And Release Tests

| ID   | Required cases                                                                                                                                                                                                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-01 | EN/RU docs parity, `SUMMARY.md`, links, GitBook assets and screenshot provenance                                                                                                                                                                                                                      |
| D-02 | README required sections and links                                                                                                                                                                                                                                                                    |
| S-01 | Secret/PII/internal-path scans across history, worktree, fixtures, tests, reports and logs                                                                                                                                                                                                            |
| S-02 | License/NOTICE/SBOM completeness                                                                                                                                                                                                                                                                      |
| S-03 | Archive traversal/symlink/type/size/entry-count validation                                                                                                                                                                                                                                            |
| S-04 | Least-privilege `pull_request` Actions pinned to full commit SHA, action-source audit, no self-hosted runners/fork secrets, no credential copying, CodeQL/dependency review/secret scanning with push protection/attestations; Dependabot alerts alone are insufficient for pinned-action SHA updates |
| R-01 | Remote URL, visibility, branch, files, license and CI verification                                                                                                                                                                                                                                    |
| R-02 | Rollback to prior compatible versions with sources and data preserved                                                                                                                                                                                                                                 |

### Local Supabase Minimal E2E Flow

Use the repository-owned Playwright wrapper; never `pnpm dev`. Use a dedicated E2E profile and stop/nuke only the dedicated environment. `supabase:e2e:nuke` is allowed only after explicit destructive intent.

```bash
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use --silent 22.22.0
node -v
pnpm --version

cleanup() {
  node tools/testing/e2e/support/stopLocalSupabaseWithRunLock.mjs
}
trap cleanup EXIT

pnpm supabase:e2e:start:minimal
pnpm env:e2e:local-supabase
pnpm doctor:e2e:local-supabase

cross-env UNIVERSO_ENV_FILE=.env.e2e.local-supabase \
  UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.e2e.local-supabase \
  pnpm run build:e2e
pnpm --filter @universo-react/playcanvas-editor-frontend editor:build
pnpm --filter @universo-react/playcanvas-editor-frontend editor:smoke

pnpm --filter @universo-react/types test -- src/__tests__/playcanvasEditorBridge.test.ts
pnpm --filter @universo-react/playcanvas-editor-backend test
pnpm --filter @universo-react/metahubs-backend test -- \
  playCanvasEditorCompatibilityRoutes.test.ts \
  PlayCanvasProjectsService.test.ts \
  PlayCanvasProjectSnapshotService.test.ts --runInBand
pnpm --filter @universo-react/apps-template-mui test -- \
  playcanvasScriptAssets.test.ts PlayCanvasCanvasWidget.test.tsx
pnpm run check:mmoomm-app-fixture-contract

pnpm --filter @universo-react/applications-backend exec node \
  ../../tools/testing/backend/run-jest.cjs --config ./jest.config.js --runInBand \
  src/tests/realtime/realServerReconnect.integration.test.ts
pnpm run test:applications-integration:local-supabase

pnpm run test:e2e:mmoomm-app-gate:local-supabase

cross-env UNIVERSO_ENV_FILE=.env.e2e.local-supabase \
  UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.e2e.local-supabase \
  node tools/testing/e2e/run-playwright-suite.mjs \
  tools/testing/e2e/specs/flows/snapshot-import-mmoomm-app-parity.spec.ts \
  --project chromium

pnpm run docs:mmoomm-economy:screenshots:local-supabase
pnpm run docs:mmoomm-mining:screenshots:local-supabase
pnpm docs:i18n:check
pnpm docs:gitbook-screenshot-assets:check
node tools/docs/check-gitbook-links.mjs

# EXIT trap performs lock-aware cleanup on success or failure.
# CI uses the same cleanup helper in an `if: always()` step.
# `pnpm supabase:e2e:nuke` is never part of normal cleanup.
```

Record the current `test:e2e:mmoomm-app-gate:local-supabase` duplicate-build behavior as the before measurement. After proving equivalence, replace generator/runtime subcommands with wrappers that build once and reuse artifacts. Remove the compatibility entry point only after the new gate is proven.

Add these scripts during implementation:

-   MMOOMM: `test:fast`, `test:build`, `test:integration`, `test:fixture:contract`, `test:fixture:drift`, `test:editor:roundtrip`, `test:runtime:parity`, `docs:screenshots`, `docs:check`, `security:audit`.
-   Platformo cross-repository acceptance: `test:mmoomm-extraction:integration:local-supabase`, `test:e2e:mmoomm-extraction-roundtrip:local-supabase`, `test:e2e:mmoomm-extraction-two-user:local-supabase`, `test:e2e:mmoomm-extraction-parity:local-supabase`, `test:mmoomm-extraction:classifier`, `test:mmoomm-extraction:rollback`, `docs:mmoomm-extraction:screenshots:local-supabase`, `security:mmoomm-extraction:audit`.

### Browser Evidence And Screenshot Review

-   [ ] Capture Editor host, project/scene/script/sourcefile flow, conflict dialog, published runtime, HUD/dialogs, reconnect/error states and mobile layouts.
-   [ ] Save EN/RU and light/dark screenshots under the GitBook asset folders and CI artifact directory.
-   [ ] Open the generated PNGs with the image-reading tool and inspect actual pixels; record visual defects and fixes. Screenshots alone are not acceptance.
-   [ ] Assert canvas is visible, bounded and nonblank; primary objects are framed; no page-level horizontal overflow; keyboard focus enters/exits; no raw IDs/JSON/protocol errors.
-   [ ] Use two browser contexts for multi-user and isolation proof.
-   [ ] Record command, revisions, environment, exit code, CI/evidence link and skips for every test.

### Acceptance Evidence Contract

Every test result is serialized into a versioned JSON manifest and uploaded as a CI artifact. The manifest is not prose-only:

```text
testId
requirementIds
command
platformoRevision
mmoommRevision
environment
node
pnpm
supabaseMode
cacheState
startedAt
finishedAt
exitCode
status
ciRunUrl
artifactPaths
skipReason
limitations
```

-   `status` is one of `passed`, `failed`, `skipped`, or `blocked`; a skip is not a pass.
-   Store summary manifests in Platformo `tools/testing/evidence/mmoomm-extraction/` and MMOOMM `tools/evidence/`; store bulky logs/screenshots in CI artifacts with retention defined by repository policy.
-   Each screenshot entry records test ID, command, revisions, locale, theme, viewport, artifact path and SHA-256.
-   Required branch checks must inspect the manifest, not just process exit code. Missing evidence for a claimed test fails closed.

### Screenshot And Visual Review Inventory

| Shot group                   | Required states                                      | Locale/theme/viewports              |
| ---------------------------- | ---------------------------------------------------- | ----------------------------------- |
| Editor boot/load             | empty, loaded, incompatible version                  | EN/RU, light/dark, desktop + tablet |
| Scene/script/sourcefile edit | dirty, saving, saved, conflict/recovery              | EN/RU, light/dark, desktop          |
| Publish                      | validation, publishing, success, failure             | EN/RU, light/dark, desktop          |
| Published runtime            | loading, HUD, flight, mining, economy dialog         | EN/RU, light/dark, all viewports    |
| Multiplayer/error            | reconnect, unauthorized, room full, version mismatch | EN/RU, light/dark, desktop + mobile |

The reviewer opens every generated PNG with an image-reading tool, checks actual pixels, and records findings. Assertions must additionally prove a visible bounded canvas, framed primary objects, no page-level horizontal overflow, keyboard focus behavior, and absence of raw IDs/JSON/protocol details.

## UI Contract

### Widget Adapter Contract

-   `apps-template-mui` owns the canonical widget shell, MUI layout/theme, authorization context, toolbar/HUD presentation, `StandardDialog`/`EconomyDialog`, tables, cards and forms.
-   The versioned product adapter supplies lifecycle plus typed HUD/toolbar view models and actions/controllers; it does not ship a second React shell or product-specific MUI component fork.
-   The existing script-facing `PlayCanvasHostBridge` is moved/re-exported unchanged; the widget adapter composes it rather than duplicating it.
-   New UI primitives require a documented interaction/visual gap and reuse review. Configuration-specific labels/data stay in metadata/i18n, not shared widgets.
-   Normal users never need raw IDs, JSON, protocol details or hidden authoring knowledge; all validation/errors are localized.

### Editor Host And Authoring

-   Existing iframe host and `apps-template-mui`/MUI primitives are reused.
-   Loading, ready, saving, conflict, incompatible-version and failure states are localized.
-   No raw project/asset/sourcefile IDs, filesystem paths, tokens, nonces, JSON payloads or server stack traces are shown.
-   Scene/script/sourcefile controls use user-facing names and stable semantic codenames.
-   Dialogs use `StandardDialog` or canonical specialized dialogs with standard footer/focus behavior.
-   Browser proof covers desktop/tablet/mobile, EN/RU, keyboard navigation and no overflow.

### Published Runtime

-   MUI owns shell, toolbar, HUD, dialogs, lists and status; PlayCanvas owns only the bounded 3D canvas.
-   No per-frame transforms in React state; summarized UI state crosses the host facade.
-   Loading, reconnecting, disconnected, unauthorized, room-full and version-mismatch states are localized.
-   No raw room/session/player/record IDs, raw JSON, `[object Object]`, Zod/Colyseus/WebSocket errors or stack traces.
-   Keyboard/pointer focus is released on Escape and dialogs; canvas never traps input.
-   Visual proof uses 1920×1080, 768×1024 and 390×844 in EN/RU and light/dark.

## Security And Data Safety Gates

-   [ ] Preserve Platformo session identity, application/workspace permissions, RLS/owner scoping and CSRF.
-   [ ] Preserve signed Colyseus auth options, nonce replay protection, expiry/scope binding and WebSocket origin validation.
-   [ ] Validate all client messages with strict schemas; ignore/reject malformed input and enforce rate limits.
-   [ ] Keep server authority over coordinates, inventory, quantities, prices, cooldowns, progression and ledger mutations.
-   [ ] Use three-tier `DbExecutor`, parameterized schema-qualified SQL and fail-closed `RETURNING` semantics.
-   [ ] Do not log credentials, tokens, PII, private paths or raw internal IDs.
-   [ ] Do not copy credentials between profiles, servers or environments; record the provided rights and dedicated test environment in evidence.
-   [ ] Validate bundle/archive size, entry count, MIME/type, path traversal, symlinks and checksums.
-   [ ] Use least-privilege `pull_request` workflows with every Action pinned to a full commit SHA, `CODEOWNERS` review, action-source audit, dependency review, CodeQL, secret scanning with push protection and `SECURITY.md`. Dependabot alerts alone do not maintain pinned Action SHAs.
-   [ ] Verify SBOM and attestations. Review public transparency-log metadata before publication.
-   [ ] Add negative tests for cross-workspace access, unauthorized room join, stale protocol, tampered artifact, replay, conflicting save and malformed bundle.

## Agent Operating Model

-   [ ] Add MMOOMM `AGENTS.md` and update Platformo agent instructions with the cross-repository workflow.
-   [ ] Document shared-contract discovery: inspect the exact package version, exports, compatibility matrix and neighboring revision before changing a contract; never edit only one side silently.
-   [ ] Permit agents to read the neighboring repository when an integration change requires it, but forbid importing or building from undeclared absolute/relative neighboring paths.
-   [ ] Keep local implementation tasks/plans beside the relevant code or in the repository's approved planning area; never place them in generated fixtures, evidence logs or committed `.artifacts` output.
-   [ ] Record the required validation loop, local Supabase commands, no-`pnpm dev` rule, evidence format and destructive-operation approval boundary.
-   [ ] Provide equivalent EN/RU developer instructions where user-facing documentation requires parity.

## Documentation And GitBook Delivery

-   [ ] Create `docs/en/platform/mmoomm-playcanvas-repository.md` and Russian mirror.
-   [ ] Create developer workflow guide for setup, source ownership, bundle sync, Editor write-back, publication, tests, compatibility and rollback.
-   [ ] Update `docs/en/platform/playcanvas-projects.md`, `playcanvas-editor.md`, `projects-entity-type.md`, `playcanvas-template.md` and Russian mirrors.
-   [ ] Update MMOOMM flight, economy and mining guides; correct stale `basic`/three-wrapper claims and current capability descriptions.
-   [ ] Update `docs/en/SUMMARY.md` and `docs/ru/SUMMARY.md`.
-   [ ] Add GitBook screenshots with exact EN/RU asset parity and provenance.
-   [ ] Update Platformo root README and affected package READMEs.
-   [ ] Create MMOOMM root README and package READMEs with quickstart, prerequisites, compatibility matrix, test commands, license and temporary Platformo dependency.
-   [ ] Add `AGENTS.md` instructions in both repositories: source-of-truth rules, shared-contract discovery, neighboring-repository access, no `pnpm dev`, local Supabase minimal flow and evidence format.
-   [ ] Run docs i18n, GitBook asset/link and screenshot provenance checks.

### Documentation Inventory

-   [ ] Create MMOOMM root `docs/` GitBook with EN/RU `SUMMARY.md`: setup, daily loop, authoring bundle, Editor round-trip, runtime/Colyseus contract, economy/mining, tests, compatibility, licensing/provenance and temporary Platformo dependency.
-   [ ] Update Platformo EN/RU pages for PlayCanvas projects, Editor, entity/project types, template and MMOOMM flight/economy/mining.
-   [ ] Version the shared capability specification with the Platformo-neutral contract package and reference its exact version from MMOOMM; do not create a separate unversioned spec store.
-   [ ] Update the stale PlayCanvas scripting guidance for tagged Editor `v2.30.4` ESM semantics and document the exact sourcefile MIME allowlist/persistence bounds.
-   [ ] Cross-link extraction architecture and workflow from the product guides.
-   [ ] Update both `SUMMARY.md` files and verify links/assets with:

```bash
pnpm docs:i18n:check
pnpm docs:gitbook-screenshot-assets:check
node tools/docs/check-gitbook-links.mjs
```

-   [ ] Add a screenshot manifest with command, revisions, locale, theme, viewport, artifact path and hash.

### README Update Checklist

-   [ ] Platformo root `README.md` / `README-RU.md`: extraction architecture, ownership, prerequisites and links.
-   [ ] MMOOMM root `README.md` / `README-RU.md`: quickstart, prerequisites, compatibility, source layout, test loops, Editor workflow, license, NOTICE and temporary Platformo dependency.
-   [ ] Package READMEs for `apps-template-mui`, `applications-backend`, `metahubs-backend`, Editor frontend/backend and `types`; new contract/authoring/runtime/server-policy packages get their own contracts and commands.

## Phase 8 — Canonical Cutover, Old-Path Retirement, Documentation, And Handoff

-   [ ] Update Memory Bank `activeContext` and the version/Schema baseline with final revisions, ownership and compatibility evidence before canonical cutover.
-   [ ] After Phase 7 full regression, performance and rollback acceptance, switch canonical documentation and CI entry points to the MMOOMM repository.
-   [ ] Remove old product-source copies and direct binding writers from Platformo in the coordinated change set; prove no duplicate generator/product source remains and no aliases/dual-write paths survive.

-   [ ] Complete the Documentation And GitBook Delivery checklist and EN/RU parity.
-   [ ] Generate extraction-specific screenshots with `docs:mmoomm-extraction:screenshots:local-supabase`, inspect the PNGs, fix findings and rerun.
-   [ ] Verify both repositories' READMEs, package READMEs, agent instructions and remote-visible files/CI.
-   [ ] Run `D-01`, `D-02`, `S-01`–`S-04`, `R-01` and `R-02`; attach evidence to the coordinated PRs.
-   [ ] Retire the old product-source copies and compatibility entry points only after Phases 0–7 acceptance and separate owner approval.
-   [ ] Assemble the handoff manifest with URL/parameters or blocker, commits/branches/PRs, ownership/sync map, remaining Platformo gameplay files and future proposals marked `undecided`, exact commands/results/CI links, measurements, verified versions/Editor proof, preserved checks and unverified limitations.
-   [ ] Exit gate: a clean operator can develop, author, test, publish, operate and roll back MMOOMM from the documented workflow without undocumented Platformo internals.

## Performance And Reproducibility

-   [ ] Measure before/after cold and warm install, startup/build, focused tests, integration gate and package/task coverage.
-   [ ] Use identical environment, Node/pnpm versions, cache policy and repetition count.
-   [ ] Record limitations and skipped measurements; do not claim acceleration without comparable results.
-   [ ] Reproduce installation/build/tests in two clean environments.
-   [ ] Prove drift/semantic checks detect an injected discrepancy.
-   [ ] Confirm ordinary MMOOMM changes do not run unrelated Platformo application suites.

## Migration And Rollback

### Coordinated Cutover Runbook

1. Record pre-cutover Platformo/MMOOMM revisions, bundle/fixture hashes, package versions and compatible contract package.
2. Prove the old Platformo authoring/publication/runtime path in the dedicated test environment.
3. Merge/deploy in test-only dependency order: neutral contracts → Platformo host/compiler/registry/checksum → Editor reconciliation → MMOOMM authoring/runtime → generator/CI shadow entry point.
4. Import a fresh application through the new path; do not reuse old test records or migrate legacy test data.
5. Run `U-05`/`U-06`, `I-01`–`I-05`, `P-01`–`P-11`, baseline parity and visual review; attach evidence.
6. Keep the old path operational but do not use it for further canonical authoring. No bidirectional writes are enabled.
7. Restore the previous compatible Platformo/MMOOMM revisions and recreate the test application from the previous generated fixture.
8. Verify source trees, data, generated fixtures and evidence remain intact; record rollback results as `R-02`.
9. Record branch/PR links, integration order and exact revisions in both PRs. Do not merge one side without its compatible counterpart.
10. Retire old source copies and compatibility entry points only after successful cutover/rollback proof and separate owner approval.

### Release And Security Gate Outputs

-   [ ] Contributor-rights audit and approved root license.
-   [ ] Third-party NOTICE and machine-readable SBOM.
-   [ ] History/worktree/fixture/test/report/log scans for secrets, PII and internal paths; revocation/rotation record if findings occurred.
-   [ ] Archive entry-count/type/path/symlink/size validation report.
-   [ ] Actions permission/full-SHA/action-source audit; no self-hosted runner, fork secrets or credential copying; CodeQL/dependency-review/secret-scanning/push-protection results.
-   [ ] Published package/image attestations and reviewed public transparency-log metadata.
-   [ ] `R-01` remote URL/visibility/branch/files/license/CI evidence.
-   [ ] `R-02` rollback evidence with sources/data preserved.

Do not delete source packages, existing repository/history, releases or tags, and do not perform mass deletion without separate owner approval. Do not apply destructive resets to an existing database without permission.

## Acceptance Checklist

### Repository And Provenance

-   [ ] Target remote URL, visibility, branch, files, license and CI verified by remote read.
-   [ ] Component inventory, remaining Platformo gameplay register and handoff manifest are complete and traceable to source revision.
-   [ ] Product source history/provenance strategy implemented and documented.
-   [ ] No secrets, PII, private paths or working logs in repository/history/fixtures/reports.
-   [ ] License, NOTICE and SBOM approved.

### Product And Editor

-   [ ] Clean MMOOMM checkout installs/builds/tests without neighboring Platformo source.
-   [ ] Configuration, scene, ESM script, sourcefile and gameplay changes each have focused checks.
-   [ ] Real Editor round-trip proves write-back, re-import/publication and runtime for both MMOOMM projects and Visual Linkup Lab.
-   [ ] Approved Editor capability matrix is proven; unsupported resources fail closed and excluded autosave/Launch/collaboration/binary/ZIP claims remain explicit.
-   [ ] Conflict, meaningful-loss and recovery tests pass.
-   [ ] Generated fixture/manifests are produced only from authoring sources.
-   [ ] `U-15` proves one canonical product source/generator/serializer and no parallel binding writer after retirement.

### Runtime And Security

-   [ ] Flight, multiplayer, economy and mining behavior parity is proven.
-   [ ] Two-user integration, workspace isolation, same-principal cross-workspace replay rejection, access denial and version mismatch pass.
-   [ ] Server authority, auth, RLS, ledger and origin guarantees are preserved.
-   [ ] One compatible Schema runtime is proven on server and browser.

### CI And Documentation

-   [ ] Fast, integration and full/affected loops have commands, dependencies, environment and expected results.
-   [ ] Classifier positive/negative/unknown cases pass; full gate is preserved until equivalent replacement is approved.
-   [ ] Screenshots were generated and visually inspected; no overflow or technical leakage.
-   [ ] EN/RU GitBook docs, READMEs, agent instructions, shared capability spec and Memory Bank baseline are complete.
-   [ ] Before/after measurements and limitations are reported.
-   [ ] Cutover and rollback are proven on a test environment.

## Verified External References

Verified on 2026-11-26.

-   PNPM Git dependencies and install behavior: https://pnpm.io/cli/add
-   GitHub Actions workflow/path-filter semantics: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax
-   Colyseus Schema wire compatibility: https://docs.colyseus.io/state/schema
-   PlayCanvas ESM scripts: https://developer.playcanvas.com/user-manual/scripting/esm-scripts/
-   TypeScript declaration formats: https://www.typescriptlang.org/docs/handbook/modules/reference.html

## Owner Decisions Recorded And Remaining Technical Gates

### Recorded owner decisions

-   Omsk Open License for MMOOMM and `universo-platformo-react-contracts`.
-   New MMOOMM history plus provenance.
-   Contracts/shared packages delivered from `teknokomo/universo-platformo-react-contracts` at a fixed Git revision; no public npm, private registry or GitHub Packages publication in this stage.
-   Local-first implementation; external push/PR/publish/relicense/history actions require later explicit permission.
-   Repository-canonical Editor sources, limited stage-1 Editor profile, conditional temporary Script cardinality, current Colyseus baseline and pinned Platformo compatibility as recorded on 2026-11-27.

### Remaining technical gates before implementation

-   Complete the direct/transitive dependency graph and justify every package/component placed in the contracts repository.
-   Determine exact package names and structure from the graph; do not copy whole Platformo packages by default.
-   Prove PNPM `12.4.1` fixed-revision Git installation/build, lockfile behavior, transitive dependencies and consumer-safe manifests without `workspace:`/`catalog:` leakage.
-   Re-check current Platformo `main` against the pinned baseline and report drift.
-   Prove all existing MMOOMM scenes/scripts satisfy the temporary cardinality profile before enforcing it.
-   Complete baseline measurements before setting quantitative CI/install/startup thresholds.
-   Keep all external mutations blocked until the owner grants permission.

## Recommended Order

1. Phase 0 decisions, baseline, security and license.
2. Phase 1 dependency graph, fixed-revision Git contracts, repository skeleton, minimal classifier and evidence.
3. Phase 2 canonical authoring bundle, sync CLI and generator scene-canonical migration.
4. Phase 3 Editor scene/binding/sourcefile reconciliation and conflict proof.
5. Phase 4 neutral host/compiler/registry/checksum seams and product adapter registration.
6. Phase 5 product runtime, Schema factory and authoritative room policy.
7. Phase 6 shadow generator/publication, integration, performance and rollback proof.
8. Phase 7 full regression and final CI/test/evidence gate.
9. Phase 8 canonical cutover, old-path retirement, documentation and handoff.

Phase 1A neutral interfaces precede Phase 1B product contracts. Phase 2 runs the scene-canonical generator in shadow mode; Phase 3 proves reconciliation before the generator switches atomically/behind a tested flag. The old writer and old path remain operational through Phases 6–7 and are removed only in Phase 8. No phase may delete or canonically switch the previous working path before acceptance.

## Implementation Reconciliation — 2026-12-02

The owner override recorded in `memory-bank/tasks.md` authorizes clean-break cutover, fresh test data, removal of the legacy generator/writer, and no schema or metahub-template version increase. This supersedes the original requirement to keep the old product path and direct writer alive through Phases 6–7. The original checklists above remain the acceptance source; this addendum records their actual implementation status and the evidence gaps.

| Phase                                                    | Status           | Reconciliation                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 — inventory, baseline, compatibility, safety           | PARTIAL          | Ownership/dependency inventory, UUID/Schema compatibility, RLS, rights/SBOM and local secret/path scans are documented. Immutable before/after CI/performance baseline and remote/legal verification are not complete.                                                                                                                                                                            |
| 1 — fixed-revision contracts and repository skeleton     | PARTIAL          | Product and neutral contract repositories, consumer-safe exports, CI/scaffold and disposable fixed-SHA consumer proofs exist. Platformo consumes the neutral contracts package at immutable Git revision `baaba7d15e6477c03837feb9f846ee93cda64f28`; the contracts checkout is clean and its open upstream PR has passing checks. Final required-check wiring and PR merge remain external gates. |
| 2 — canonical authoring bundle and sync CLI              | COMPLETE LOCALLY | Product-owned plan/bundle/CLI and single generated shadow fixture are canonical; no Platformo product-source copy or legacy generator remains. Shadow unit, product build/tests, drift and isolated generator browser gates pass.                                                                                                                                                                 |
| 3 — Editor scene, bindings and sourcefile reconciliation | COMPLETE LOCALLY | Scene JSON is the binding authority; save/import reconcile derived bindings. Filesystem staging/recovery and write-back compensation have regression coverage. REST scene saves refresh active ShareDB snapshots after commit, serialized with OT; stale sessions close on failed refresh. Two-session conflict/loss browser flow passes 2/2.                                                     |
| 4 — neutral host/compiler/registry/checksum seams        | PARTIAL          | Trusted artifact loading checks exact compatibility, SHA-256 and provenance and rejects unhashed CJS/ESM parent dependencies. Platformo consumes the neutral fixed-revision contracts package; MMOOMM-owned economy, visual-lab and runtime-metadata contracts still need ownership migration under P2.1.                                                                                         |
| 5 — product runtime and authoritative Colyseus contract  | COMPLETE LOCALLY | MMOOMM-owned schema/policy/runtime adapter is loaded through the trusted boundary; UUID v7 ships, prototype-safe targets, reconnect and authorization/RLS paths have focused real tests and isolated browser evidence.                                                                                                                                                                            |
| 6 — shadow publication, performance and rollback         | PARTIAL          | Fresh-application publication/runtime paths and component gate steps pass. Real comparable performance and isolated rollback reports are absent because the measurement runner stopped under host memory pressure and immutable repository revisions are unavailable.                                                                                                                             |
| 7 — CI, full test system and evidence                    | PARTIAL          | Root build 38/38 and focused tests/browser journeys pass. The full root regression remains 54/63 due two pre-existing `metahubs-frontend` DOM hangs/OOM; the monolithic MMOOMM app-gate was not rerun after its wrapper correction. Immutable per-run provenance and remote CI acceptance remain open.                                                                                            |
| 8 — local cutover, documentation and handoff             | PARTIAL          | Canonical local docs/fixtures/CI entry points and handoff are updated; the legacy path was retired under the owner override. Three-repository OntoIndex re-index, immutable release evidence, rollback acceptance, remote CI/visibility and any external publication remain incomplete.                                                                                                           |

### Outstanding implementation and acceptance items

-   **R2.8 — implementation and focused regression resolved locally:** after an acknowledged commit, pool connection-release and committed outcome-hook failures preserve the successful result and log sanitized diagnostics. Focused regression coverage passed 37/37 with `pnpm --filter @universo-react/database test -- src/__tests__/knexExecutor.test.ts --runInBand`. OntoIndex inspect/impact for `createKnexExecutor` still fails with buffer-manager allocation errors (`risk: UNKNOWN`), so this is not a graph-backed impact PASS.
-   **Contracts ownership:** Platformo pins and builds the neutral contracts package at immutable revision `baaba7d15e6477c03837feb9f846ee93cda64f28`. P2.1 remains open for moving MMOOMM-specific economy, visual-lab and runtime-metadata ownership out of Platformo and proving their source provenance.
-   **Full regression:** the last full run was 54/63; two `LayoutDetails` DOM tests hang/OOM at committed baseline. Focused sequential runs do not replace a full green result.
-   **Performance/rollback:** comparative performance and real isolated rollback reports are missing. Existing unit/orchestration tests are not substitutes.
-   **Review/index:** earlier scoped Thermos reviews reported no CRITICAL/HIGH and their actionable findings were fixed; a final review of the request-body parsing boundary is in progress. Autoreview did not reach a terminal PASS because its bundle exceeded the available limit. OntoIndex returned workspace-capture and buffer/memory errors; no graph-backed impact or re-index PASS is claimed.
-   **Development dependency metadata:** both production and full `pnpm audit` report no known vulnerabilities. `pnpm peers check` still reports two inherited dev-only peer metadata conflicts; deprecated development transitive packages remain.

### Latest local verification

-   Platformo root build: 38/38 tasks; frozen install and CLI prepack pass.
-   MMOOMM shadow unit: 47 passed, 1 intentionally skipped; product `test:fast` exits 0; contract tests 16/16 and formatting/lint/typecheck pass.
-   Platformo focused: realtime 57/57, trusted adapter loader 18/18, database transaction suites 52/52, staged-delete service 28/28, Supabase tool redaction 40/40, parity cadence 4/4.
-   Dedicated minimal-Supabase Playwright: two-session stale-checksum scene conflict 2/2; Editor save/export/re-import/publish/runtime and mobile failed-login retry/touch journey 2/2. The post-fix monolithic app-gate rerun is in progress; its final result will be recorded in the handoff continuation.
-   Both `pnpm audit` and `pnpm audit --prod`: no known vulnerabilities. Effective Editor lock hash is `sha256:fd1a6bb914290a43198473b94f1ec0f01e59bd6a5a116898320491023bfe1f0c` and is synchronized across Platformo, product source and packed artifact tests. No schema/template version was increased.
-   No schema or metahub-template version was increased. Final publication details and remote CI status are recorded in the dated handoff continuation.
