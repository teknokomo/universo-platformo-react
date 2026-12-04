# Research: Universo MMOOMM PlayCanvas Repository Extraction and Independent Development Loop

> Created: 2026-11-26
> Status: Reviewed
> QA: source/citation, prior-research, external-documentation, and deep code reviews completed 2026-11-26; findings applied
> Trigger: RESEARCH command over the QA-refined extraction brief and source TZ dated 2026-11-26
> Follow-up plan: pending PLAN mode

## Research Question

What is currently true about the code, data ownership, Editor authoring path, runtime/Colyseus integration, contract distribution, CI, history, and licensing boundaries between Universo Platformo and Universo MMOOMM, and what must PLAN resolve before the MMOOMM product can move into a standalone PlayCanvas repository without creating a second canon or weakening Platformo security and behavior?

## Scope and Method

-   Baseline: Platformo `62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2`; target repository `https://github.com/teknokomo/universo-mmoomm-playcanvas`.
-   The QA-refined brief and source TZ were local handoff inputs. Their requirements are treated as scope, while repository source, manifests, lockfile, CI, remote API reads, and primary external documentation are treated as factual evidence.
-   Read-only subagents covered deep code/dependency tracing, reconciliation of prior research artifacts, and same-day external documentation. Context7 was queried within its three-call limit; version-specific claims were checked against tagged source, releases, manifests, and lockfile because the indexed docs did not cover the exact local Editor version. OntoIndex was used for discovery where available; stale or failed graph results are not treated as proof.
-   No application code, generated fixture, schema, migration, template version, or remote repository content was changed. No build, test suite, `pnpm dev`, push, or reindex job was run.

## Source Inventory

| Source                                                                                                                                                                                                                 | Type                          | Date / Freshness                                | Why It Matters                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Platformo `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `turbo.json`, `.github/workflows/main.yml`                                                                                                          | Primary local source          | HEAD `62cc34c43`, checked 2026-11-26            | Authoritative versions, supply-chain policy, task graph, and current CI shape                                                |
| `https://github.com/teknokomo/universo-mmoomm-playcanvas` and GitHub API                                                                                                                                               | Primary remote source         | Checked 2026-11-26                              | Verifies the target scaffold rather than assuming repository state                                                           |
| `tools/testing/e2e/support/mmoommAppGeneratorData.ts`, `tools/testing/e2e/support/mmoomm-app-export/`                                                                                                                  | Primary local source          | Current HEAD                                    | Product authoring data, server modules, economy/mining model, and generator flow                                             |
| `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/builtin-script-assets/`                                                                                                                      | Primary local source          | Current HEAD                                    | Built-in MMOOMM PlayCanvas script assets currently inside a platform package                                                 |
| `packages/universo-react-types/src/common/playcanvasProjects.ts`                                                                                                                                                       | Primary local source          | Current HEAD                                    | Project/snapshot/runtime-manifest contracts, MIME allowlist, size/depth limits                                               |
| `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/`                                                                                                                                            | Primary local source          | Current HEAD                                    | Editor-compatible persistence, file service, snapshot and publication boundaries                                             |
| `packages/universo-react-apps-template-mui/src/dashboard/components/PlayCanvasCanvasWidget.tsx`, `playcanvasCanvasWidgetRuntime.ts`, `playcanvasScriptAssets.ts`                                                       | Primary local source          | Current HEAD                                    | Real runtime host, script loading, PlayCanvas lifecycle, economy/mining UI                                                   |
| `packages/universo-react-applications-backend/src/realtime/applicationsRealtimeRuntime.ts`, `services/runtimeEconomy*`, `services/runtimeFlightRoomBridge.ts`                                                          | Primary local source          | Current HEAD                                    | Authoritative room, auth/scope, economy/mining transactions, workspace/RLS bridge                                            |
| `docs/en/platform/playcanvas-projects.md`, `docs/en/platform/playcanvas-editor.md`, `docs/en/platform/projects-entity-type.md`, `docs/en/platform/playcanvas-template.md`, `docs/en/guides/mmoomm-flight-simulator.md` | Primary local documentation   | Checked 2026-11-26                              | Documented contracts and evidence of documentation drift                                                                     |
| Prior research artifacts listed below                                                                                                                                                                                  | Primary local research        | 2026-05 through 2026-11                         | Historical architecture and implementation evidence; reconciled with current source rather than treated as current inventory |
| `memory-bank/progress.md`, `tools/testing/e2e/support/mmoommScriptAssetsProof.ts`, `tools/fixtures/mmoomm-runtime-pre-extraction-baseline.json`                                                                        | Primary local evidence        | Current HEAD plus immutable historical baseline | Later owner/PR rounds, runtime script parity contract, and immutable pre-extraction provenance                               |
| `https://developer.playcanvas.com/user-manual/editor/` and tagged `playcanvas/editor` source                                                                                                                           | Primary external source       | Same-day check; local tag `v2.30.4`             | Editor project/scene/script/asset model and version-specific behavior                                                        |
| `https://developer.playcanvas.com/user-manual/editor/projects/backup-and-export/`, `https://developer.playcanvas.com/user-manual/api/project-export/`                                                                  | Primary external source       | Checked 2026-11-26                              | ZIP export/import semantics and branch/history limitations                                                                   |
| `https://developer.playcanvas.com/user-manual/scripting/esm-scripts/`, ESM attributes and hot-reload pages                                                                                                             | Primary external source       | Checked 2026-11-26                              | Correct ESM `Script` contract for the pinned Editor                                                                          |
| Current Colyseus documentation plus installed `@colyseus/core@0.17.50` / `@colyseus/sdk@0.17.43` source and declarations; exact `0.17` branch docs are supplementary                                                   | Primary external/local source | Checked 2026-11-26                              | Room lifecycle, auth, Schema, reconnect, presence, scaling; current docs are not treated as version-specific proof for 0.17  |
| `https://docs.colyseus.io/migrating/0.18`                                                                                                                                                                              | Primary external source       | Checked 2026-11-26                              | Separates local 0.17 extraction from a future breaking upgrade                                                               |
| `https://turborepo.dev/docs/reference/run`, `https://pnpm.io/filtering`, GitHub Actions workflow/security docs                                                                                                         | Primary external source       | Checked 2026-11-26                              | Safe affected selection, required aggregators, path-filter limitations, Actions hardening                                    |
| npm publish/trusted-publisher/provenance docs, GitHub Packages npm docs, TypeScript module reference, SemVer                                                                                                           | Primary external source       | Checked 2026-11-26                              | Cross-repository contract package distribution and versioning                                                                |
| GitHub licensing docs, `git-filter-repo` manual, GitHub sensitive-data removal docs                                                                                                                                    | Primary external source       | Checked 2026-11-26                              | History preservation, rewrite consequences, privacy and licensing gates                                                      |

### Prior research loaded and reconciled

-   `memory-bank/research/playcanvas-editor-assets-and-mmoomm-script-assets-research-2026-08-25.md`
-   `memory-bank/research/playcanvas-engine-editor-colyseus-stable-upgrade-research-2026-08-21.md`
-   `memory-bank/research/mmoomm-playcanvas-editor-main-functionality-runtime-projection-research-2026-06-10.md`
-   `memory-bank/research/mmoomm-asteroid-mining-research-2026-11-17.md`
-   `memory-bank/research/mmoomm-metahub-economy-research-2026-11-12.md`
-   `memory-bank/research/playcanvas-project-storage-model-for-metahubs-research-2026-06-03.md`
-   `memory-bank/research/playcanvas-editor-runtime-host-bridge-storage-adapter-research-2026-06-04.md`
-   `memory-bank/research/playcanvas-editor-minimal-compatibility-backend-research-2026-06-05.md`
-   `memory-bank/research/playcanvas-template-projects-entity-type-research-2026-06-17.md`
-   `memory-bank/research/modules-external-files-playcanvas-research-2026-06-01.md`
-   `memory-bank/research/mmoomm-multi-ship-authoritative-sync-research-2026-05-29.md`
-   `memory-bank/research/dashboard-complete-entity-backed-widgets-research-2026-10-02.md`
-   `memory-bank/research/mmoomm-flight-simulator-metahub-research-2026-05-28.md`
-   `memory-bank/research/mmoomm-3d-multiplayer-skills-research-2026-05-27.md`
-   `memory-bank/research/playcanvas-editor-upstream-2-24-2-update-research-2026-06-15.md`
-   `memory-bank/research/playcanvas-editor-package-foundation-research-2026-05-31.md`
-   `memory-bank/research/playcanvas-editor-metahub-authoring-surface-settings-research-2026-06-01.md`
-   `memory-bank/research/playcanvas-editor-upstream-ui-full-boot-research-2026-06-05.md`
-   `memory-bank/research/playcanvas-editor-skills-and-thermos-review-research-2026-06-08.md`
-   `memory-bank/research/mmoomm-playcanvas-visual-linkup-lab-research-2026-06-20.md`
-   `memory-bank/research/dashboard-complete-entity-backed-widgets-field-ownership-2026-10-02.md`

## Verified Baseline

### Target repository

-   Observed target remote: `teknokomo/universo-mmoomm-playcanvas`, public, default branch `main`. The owner confirmed the repository name and local folder; visibility, license, publication, and execution remain separate decisions.
-   Remote and local clone contain one root commit, `793fc8225d28d32643a83827a198803d417f00b2`, and one tracked `README.md`.
-   No license metadata, CI workflow, package manifest, lockfile, source tree, tests, PlayCanvas project, or Colyseus integration exists in the target.
-   The README heading does not match the canonical repository name.
-   The local clone's configured `origin` does not match the canonical URL, although local and remote `main` currently resolve to the same commit.
-   The public root commit contains personal author metadata. This research does not reproduce the personal address.

### Platformo and dependency matrix

| Surface                    | Verified local state                                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Platformo                  | `0.91.0-alpha` at `62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2`                                                                                                                  |
| Package manager / Node     | `pnpm@12.4.1`; root Node `>=22.12.0`; CI Node `22.22.0`                                                                                                                       |
| Turbo                      | `2.10.12`; `test` depends on `build`; global dependencies include root manifest, lockfile, workspace file, and root TypeScript config                                         |
| Runtime PlayCanvas Engine  | `2.21.4`                                                                                                                                                                      |
| Vendored Editor            | `v2.30.4`, commit `cf296bcb669bdcb168778bf2979160a9fe8f67de`, embedded Engine `2.21.3`                                                                                        |
| Colyseus                   | Core `0.17.50`, SDK `0.17.43`, WS transport `0.17.13`                                                                                                                         |
| Colyseus Schema resolution | Core resolves `4.0.31`; SDK resolves nested `4.0.25`; catalog declares `4.0.31`; lockfile contains both                                                                       |
| Universo wrappers          | `@universo-react/playcanvas-engine`, `@universo-react/colyseus-client`, `@universo-react/colyseus-server` are `0.1.0`; `@universo-react/types` is `0.1.0` and `private: true` |
| Public npm                 | `@universo-react/types`, `@universo-react/playcanvas-engine`, and `@universo-react/colyseus-server` returned `E404` on 2026-11-26                                             |

Lockfile/manifests show multiple Schema resolutions, and Core `0.17.50` contains a `Multiple @colyseus/schema versions detected` guard. Behavioral compatibility between `4.0.25` and `4.0.31`, including the guard's actual runtime behavior, remains unverified; the guard must not be claimed ineffective. `4.0.31` includes shared-child `refId`, StateView buffer-growth, and ArraySchema reindex fixes. Server and browser runtime should therefore deduplicate on `4.0.31`, with golden collection/StateView/array-reindex tests rather than scalar-only proof.

### Current upstream snapshot checked on 2026-11-26

| Surface                   | Current upstream                                                              | Extraction rule                                                           |
| ------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| PlayCanvas Editor         | `v2.36.4`                                                                     | Do not mix with local `v2.30.4` contracts without a separate upgrade gate |
| PlayCanvas runtime Engine | `2.24.3`                                                                      | Local runtime remains `2.21.4` for this extraction                        |
| Colyseus Core             | `0.18.30`                                                                     | Local Core remains `0.17.50`                                              |
| Colyseus SDK              | `0.18.10`                                                                     | Local SDK remains `0.17.43`                                               |
| Colyseus WS transport     | `0.18.5`                                                                      | Local transport remains `0.17.13`                                         |
| Colyseus Schema           | `5.0.52` (released 2026-11-26); Core `0.18.30` requires Schema 5 (`>=5.0.51`) | Schema 5 is a breaking upgrade line, not a drop-in replacement            |

The 0.18 migration introduces breaking changes including Schema 5 and its 63-field limit, removal of `client.id`, removal of the fossil-delta serializer, metadata replacement semantics, production Playground protection, and a new default `@colyseus/auth` password hasher; existing email/password users require reset or session/token-version invalidation. Lifecycle/auth/reconnect APIs already exist in the local 0.17 line; the extraction should not misclassify all 0.18 changes as lifecycle rewrites.

## Key Findings

### 1. The product is currently distributed across four ownership zones

| Zone                                             | Current examples                                                                                                               | Extraction implication                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Product authoring inside test tooling            | `mmoommAppGeneratorData.ts`, `mmoomm-app-export/`                                                                              | These are product sources, not merely tests; leaving them under E2E tooling preserves accidental platform coupling |
| Product assets inside a platform package         | `builtin-script-assets/`                                                                                                       | Built-in MMOOMM behaviors need a product-owned source home and an explicit import/publish path                     |
| Product behavior inside platform runtime/backend | `PlayCanvasCanvasWidget.tsx`, `playcanvasCanvasWidgetRuntime.ts`, `applicationsRealtimeRuntime.ts`, `runtimeEconomyService.ts` | These are mixed seams; mechanical copying would import Platformo auth, DB, module, ledger, and UI internals        |
| Generated/published artifacts                    | `tools/fixtures/metahubs-mmoomm-app-snapshot.json`, runtime manifests, generated script artifacts                              | These must remain generated outputs, never a second authoring canon                                                |

The current authoring chain is:

`TypeScript generator/helpers + built-in script files → Metahub UI → PlayCanvas Editor → publish → browser export → JSON snapshot`.

Evidence anchors: `tools/testing/e2e/support/mmoomm-app-export/generate-mmoomm-app-export.ts:104-457`, `tools/testing/e2e/support/mmoommAppGeneratorData.ts:75-400`, `tools/testing/e2e/support/mmoomm-app-export/metahub-authoring.ts:916-1826`, `tools/testing/e2e/support/mmoommAppFixtureContract.ts:18-44`, and `tools/testing/e2e/support/checkMmoommAppFixtureDrift.ts:24-81,197-249,366-390`.

The generator creates the metahub, connects four packages including Editor, creates and binds two Projects instances, authors scenes/scripts/economy/mining, publishes, configures widgets, and exports the snapshot. The fixture contract and drift checker validate the generated envelope and normalize volatile IDs/timestamps/hashes.

### Critical blocker — Editor scene save does not reconcile runtime script bindings

Editor scene JSON stores `components.script.scripts`, `components.script.order`, and per-entity attribute values. Current publication treats `_mhb_playcanvas_scene_script_bindings` as a separate runtime-binding source, explicitly written by the generator after Editor authoring. The runtime manifest builder requires exactly one enabled binding per script asset for the selected scene and reads `attributeValues` from that table. `saveEditorSceneUnlocked()` and realtime scene persistence update the scene payload but do not synchronize `sceneScriptBindings`.

Consequence: changing script attachment, order, enabled state, or attributes in Editor can persist scene JSON while leaving the runtime manifest stale, or can produce `scriptBindingRequired` / `duplicateScriptBinding`. The mandatory gap is Editor → versioned bindings write-back/conflict handling, not initial publication. Script order is also not derived from Editor `components.script.order` or binding `sortOrder`; runtime order comes from `projectAssets.flatMap`. Evidence: `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/services/playCanvasProjectsServiceScenes.ts:155-253`, `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/services/playCanvasProjectsServiceRealtime.ts:408-536`, `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/services/playCanvasProjectSnapshotHelpers.ts:541-547,621-623,690-750`, and `tools/testing/e2e/support/mmoomm-app-export/generate-mmoomm-app-export.ts:322-351`.

Before round-trip acceptance, PLAN must first acknowledge the existing separate bindings source, then choose atomic scene → bindings reconciliation or an explicit versioned bindings authoring/write-back contract with Editor fields restricted. It must also decide whether the one-binding-per-script-per-scene rule and current runtime script ordering are the intended product contract.

### 2. The `project` preset is a dedicated non-object-like authoring anchor

The current source defines `PROJECT_TYPE_CAPABILITIES` with `dataSchema`, `records`, `physicalTable`, `modules`, `layoutConfig`, and `runtimeBehavior` disabled; only `treeAssignment` and `projectBinding` are enabled. The instance is stored in `_mhb_objects`, while the actual authoring project lives in `_mhb_playcanvas_projects`.

The `playcanvas` template includes `project`, `hub`, `page`, `object`, `set`, and `enumeration`. The generator selects this template. Therefore:

-   PlayCanvas Project must not be remapped to Hub or object-like entity semantics during extraction.
-   PlayCanvas Entity must not automatically become a Platformo Object.
-   `config.projectBinding.projectCodename` is the stable semantic anchor; `projectId` is a remappable cache.
-   Domain records such as ships, stations, asteroids, wallets, operations, constants, and command values remain ordinary Platformo entities using existing presets and ledger capabilities.

### 3. Editor persistence is a bounded Platformo compatibility store

The current store uses:

-   `_mhb_playcanvas_*` metadata tables;
-   a local provider under the `playcanvas-projects/...` namespace;
-   a 5 MiB per-file limit;
-   SHA-256 checksums, optimistic checksum writes, path locks, symlink protection, and atomic rename;
-   bounded JSON depth/node/string/array/object limits;
-   snapshot base64 bundling and normalized runtime manifests.

The source MIME allowlist is broader than the documentation: JSON, JavaScript, PNG/JPEG/WebP, CSS, HTML, text, shader, and GLSL are accepted, while the public guide still describes a JSON/JS/MJS-only slice. Evidence: `packages/universo-react-types/src/common/playcanvasProjects.ts:57-79`.

The current compatibility backend supports selected project load, scene list/read/save, asset create/list/delete, raw file reads, script-attribute parsing, minimal asset metadata, scoped settings, single-user ShareDB-compatible snapshot persistence, and checksum conflict errors. Later code supersedes the older research claim that these paths were absent: `asset.new` is emitted after create, `fs{op:'delete'}` and `pipeline{script-attributes}` are handled, and `asset.delete` / `scriptAttrsFinished:<jobId>` notifications exist.

Backend persistence for Code Editor sourcefiles is implemented and enabled through the sourcefiles REST surface, including durable JavaScript files, metadata, checksum/replay protection, and write-back to PlayCanvas project storage. The ShareDB `documents` collection is absent, so this is not ShareDB document/op-log persistence. End-to-end Code Editor behavior, autosave semantics, conflict handling, and browser acceptance remain unproven. Independently, durable ShareDB operation history, multi-user Editor collaboration, broad binary import, and a proven upstream ZIP import path remain unproven or deliberately out of scope. Evidence: `packages/universo-react-playcanvas-editor-backend/src/routes/sourceFileRoutes.ts:22-159`, `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/services/playCanvasProjectsServiceSourceFiles.ts:214-299`, `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/services/playCanvasProjectsServiceProject.ts:152-244`, `packages/universo-react-types/src/common/playcanvasEditorCompatibility.ts:331-337,380-386`, and `packages/universo-react-playcanvas-editor-frontend/vendor/playcanvas-editor/src/editor-api/rest/projects.ts:560-589`.

### 4. Platformo snapshot import and PlayCanvas ZIP import are different flows

Platformo `exportProjectState` returns JSON `{ item }`. Metahub snapshot import restores project metadata and local files, remaps IDs/roots, and publication projects a normalized runtime manifest.

Upstream PlayCanvas Dashboard ZIP export excludes version-control history, Dev Log, and non-main branches; API export accepts `branch_id`. The documentation does not explain how API `branch_id` selection interacts with the Dashboard main-only export exclusion. ZIP import creates a new project and does not restore VCS history.

Consequences:

-   A Platformo JSON snapshot is not proof of PlayCanvas ZIP compatibility.
-   A published runtime manifest is not an Editor-authoring source.
-   The mandatory target remains a real scene/script edit in Editor followed by versioned write-back, re-import/publication, and Platformo runtime proof.
-   ZIP can be a transport backup or fallback, but it cannot by itself satisfy repository ↔ Editor synchronization, conflict detection, or meaningful-loss detection.

Tagged Editor `v2.30.4` uses ShareDB `scenes` and `assets` documents keyed by numeric document ID, plus separate `settings` and `user_data` documents; IDs are interpreted with branch context. The Editor API is officially beta and does not guarantee save, undo/redo, or realtime persistence. Code Editor changes are not autosaved. VS Code Pull/Push is Preview, desktop-only, text-asset-oriented, uses three-way merge with fast-forward-only push, and operationally prevents local changes from overwriting newer server state; a broader server-authority policy is not documented, and checkpoint/local-history semantics are not documented.

Candidate canonical representation for PLAN and owner decision: a repository-owned versioned authoring bundle containing per-document scene JSON, script/source files, asset metadata/files, and a manifest with hashes/provenance. Treat PlayCanvas ZIP as opaque transport. Derive an Editor workspace from the bundle and accept write-back only through staging/PR with semantic diff. If the owner instead chooses Editor as canonical, the server-authority and Preview limitations must be explicit.

### 5. The pinned Editor uses ESM `Script`, not `pc.ScriptType`

Tagged Editor `v2.30.4` generates ESM classes extending `Script` with `static scriptName`, and official ESM documentation uses `Script`. The vendored Code Editor warning about `ScriptType` applies to legacy `.js` class syntax, not `.mjs`; it must not be generalized to all ESM scripts. The local `playcanvas-editor-scripting` skill is nevertheless stale where it prescribes `pc.ScriptType` for new ESM assets. The extraction contract should use:

-   `.mjs`;
-   `export class ... extends Script`;
-   `static scriptName`;
-   JSDoc `@attribute` / `@type` metadata;
-   explicit hot-reload state/listener handling;
-   generated artifact hashes and scene-entity bindings.

The local parser's virtual `@shared/*` declarations are a Universo integration behavior, not an upstream guarantee.

The runtime script pipeline is implemented: the loader verifies SHA-256, rewrites the bare `playcanvas` specifier, imports a JavaScript blob module, registers exactly one Script class, and binds it to the scene entity. The import map is injected before the SPA main module, runtime startup waits for script artifacts and exposes `scriptsLoaded`, and script artifact URLs use `data:text/javascript`. Evidence: `packages/universo-react-apps-template-mui/src/dashboard/components/playcanvasScriptAssets.ts:100-233`, `packages/universo-react-core-frontend/vite.config.js:57-74`, `packages/universo-react-apps-template-mui/src/dashboard/components/playcanvasCanvasWidgetRuntime.ts:1062-1105`, and `packages/universo-react-metahubs-backend/src/domains/playcanvas-projects/services/playCanvasProjectSnapshotHelpers.ts:95-109,740-750`.

The effective Editor build tree differs from the tagged upstream manifest: `@playcanvas/attribute-parser@1.10.1` versus upstream `^1.11.0`, `esbuild@0.27.4` versus `0.28.1`, `markdown-it@14.1.1` versus `14.2.0`, and `vite@7.3.2` versus `7.3.5`. Extraction must version the effective build lock, not only the Editor tag. Semantic round-trip tests need class/scriptName, static imports/import map, attribute order/types/defaults, asset references, script order/enabled state, entity IDs/parenting, and hot-reload state transfer.

### 6. Runtime, room, economy, and mining are mixed platform/product seams

The generic `playcanvasCanvas` widget is registered and lazy-loaded. It receives application/workspace/permission context, selects a published manifest by project/scene/checksum, creates one PlayCanvas application, loads generated scripts, connects to `fixed_tick_scene`, handles prediction/ACK/remote ships/reconnect, and owns cleanup. Evidence: `packages/universo-react-types/src/common/dashboardWidgetRegistry.ts:607-624`, `packages/universo-react-apps-template-mui/src/dashboard/components/widgetRenderer.tsx:137-149,335-340`, `packages/universo-react-apps-template-mui/src/dashboard/components/PlayCanvasCanvasWidget.tsx:151-368`, and `packages/universo-react-apps-template-mui/src/dashboard/components/playcanvasCanvasWidgetRuntime.ts:279-377,950-1106,1156-1403`.

The actual Colyseus room is in `applications-backend`, not in the thin wrapper. It depends on:

-   Platformo JWT/session identity and application/workspace authorization;
-   signed HMAC room options with nonce/expiry/scope;
-   dynamic runtime-module loading and `callInternalServerMethod`;
-   pool-executor DB access with explicit workspace context where required;
-   fixed ticks, intent queues, collisions, access revalidation, and reconnect reservation;
-   single-process `LocalPresence` and the shared HTTP/WebSocket transport.

Evidence: `packages/universo-react-applications-backend/src/realtime/applicationsRealtimeRuntime.ts:654-709,713-840,1287-1451,1454-1605,1635-1727,1864-1886,1918-2020`.

Economy and mining are also inside `applications-backend`. They depend on runtime ledger/posting services, owner-only record access, advisory locks, idempotency, `SELECT ... FOR UPDATE`, server-owned quantities/prices, workspace context, and `RETURNING` fail-closed mutations.

Later implementation supersedes two older research snapshots. The economy uses a read-only REST ↔ live-room bridge through `runtimeFlightRoomBridge` / `runtimeEconomySupport`, not the proposed `market_trade` room message. The earlier raw projection-query permission gap is substantially closed: server-scoped owner fields are injected and client filters cannot override them. Remaining runtime concerns are single-process `LocalPresence` and preservation of the intentional asynchronous reconnect reservation. Current real-server tests cover reconnect/leave/dispose races and cleanup is designed idempotently; extraction must preserve that behavior and verify seat-TTL/Deferred handling and any future multi-process deployment rather than treating non-awaiting itself as a defect. Evidence: `packages/universo-react-applications-backend/src/services/runtimeFlightRoomBridge.ts:21-56`, `packages/universo-react-applications-backend/src/services/runtimeEconomySupport.ts:603-637`, `packages/universo-react-applications-backend/src/services/runtimeLedgersService.ts:491-507`, and `packages/universo-react-applications-backend/src/realtime/applicationsRealtimeRuntime.ts:1515-1552,2003-2007`.

Colyseus Core `0.17.50` provides server auth/lifecycle/presence and reconnect reservation hooks; SDK `0.17.43` provides automatic reconnect, manual `client.reconnect()`, and `reconnectionToken`. Successful static `onAuth` skips instance `onAuth`; tokenless join is allowed by default, so custom static auth must repeat JWT/ban/revocation checks. `onDrop` reserves the seat and `onLeave` performs final cleanup. `LocalPresence` is single-process only and automatic presence cleanup on reconnect is not guaranteed. The wire handshake sends `serializerId = "schema"` and reflection metadata but no application protocol version or schema fingerprint; PLAN needs an application-level version/fingerprint checked before `onJoin`, append-only field ordering, and golden collection/view tests.

Inference: the room and economy cannot be moved as plain product files without a deliberate adapter/contract boundary. For the first extraction, keeping the execution host in Platformo while moving product rules/configuration/tests is lower risk than forking backend infrastructure.

### 7. Clean-checkout dependency distribution is unresolved

`@universo-react/types` is `private: true`; `@universo-react/types`, `@universo-react/playcanvas-engine`, and `@universo-react/colyseus-server` are not available on public npm. A clean MMOOMM checkout cannot currently install Platformo contracts or those wrappers from the public registry.

Candidate mechanisms:

| Mechanism                                 | Strength                                                                 | Limitation                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Dedicated versioned npm package           | Native semver, lockfile, conditional exports, generated types/validators | Requires owner-approved scope/license and a public or private registry decision                                    |
| Private registry / GitHub Packages        | Access control for non-public contracts                                  | Auth overhead; GitHub Packages defaults and token lifecycle complicate clean public checkouts                      |
| Versioned release tarball                 | Pinned fallback and offline bootstrap                                    | Not inherently immutable; requires exact URL, SHA-256, allowlist, retention/deletion policy, and provenance checks |
| OpenAPI/JSON Schema artifact + generation | Good HTTP boundary and decoupling                                        | Does not replace Colyseus Schema field order or runtime wire behavior; generator drift must be tested              |

For a public product, public npm with trusted publishing/OIDC is the best-fit primary channel if the owner approves public package exposure. GitHub Packages requires tokens even for public packages and defaults to private, which complicates clean checkouts. A private registry is justified only when organization infrastructure already exists. Release tarballs remain a fallback.

Recommended direction: a dedicated contract artifact for TypeScript types, runtime validators, and Colyseus Schema, with OpenAPI/JSON Schema as an additional HTTP artifact. Define application Schema subclasses in that package, but do not bundle or copy a second `@colyseus/schema` runtime; declare a compatible peer/dependency policy, enforce one resolved copy per server/browser bundle with `pnpm why` and bundle audit, and test collection/StateView behavior. A publishable package needs built JavaScript, format-appropriate declarations (`.d.mts` / `.d.cts` for dual exports, with an optional top-level `.d.ts` for legacy consumers/tooling), conditional `exports`, runtime validators, and explicit semver behavior; `0.x` versions must not be treated as stable API promises. The wire protocol needs its own version/fingerprint and golden encode/decode tests. Registry and publication mechanism remain owner decisions. npm trusted publishing requires npm `11.5.1+` and Node `22.14+`; pnpm provenance support and OIDC behavior must be verified separately rather than assumed from npm documentation.

### 8. Current CI is monolithic and the MMOOMM gate repeats full builds

The current workflow has one `build` job with no path filtering. It runs install, repo-wide lint/build, Editor checks, MMOOMM fixture contract, multiple unrelated product gates, local-Supabase integration, and browser evidence.

The MMOOMM gate is:

`generator → drift → runtime E2E`

Both the generator and runtime scripts invoke `build:e2e`, so the current gate performs a full Platformo/Editor build twice. This is a concrete source of avoidable work before any broader repository split.

Turbo `test` depends on `build`, and root `globalDependencies` include manifest/lockfile/workspace/root TypeScript config. Turbo `2.10.12` supports `futureFlags.affectedUsingTaskInputs`, but the local flag is not enabled; default affected selection remains package-level. Full Git history is required for selective precision, while shallow checkout safely degrades to all packages being considered changed. PNPM `12.4.1` uses a direct `git diff <commit>` rather than merge-base, excludes untracked files, and applies includes before exclusions unlike current `12.7+` documentation. For diffs exceeding 3,000 files, a path-filtered workflow does not run when matching files are absent from the first 3,000 returned files; pushes over 1,000 commits and diff timeouts always run, and skipped required checks remain Pending. A safe classifier therefore needs explicit base/head, clean checkout, `...dependents`, `--fail-if-no-match`, and no ignore/test-pattern shortcuts for required gates.

A safe future policy needs:

-   an always-required aggregator/classifier;
-   focused product checks for ordinary MMOOMM paths;
-   dependent-consumer selection for shared contracts/packages;
-   full or explicitly expanded checks for root, lockfile, CI/workflow, and unknown paths;
-   full Git history for affected selection and fail-if-no-match behavior;
-   positive and negative classifier tests;
-   the existing full gate retained until an equivalent replacement is proven and separately approved.

No duration baseline was measured in this research. No acceleration claim is made.

### 9. History, license, NOTICE, and public privacy are release blockers

The target is already public and unlicensed. Absence of a license preserves exclusive rights; viewing or forking on GitHub does not grant derivative-work distribution rights.

The Platformo root uses the Omsk Open License 0.2.0 with mandatory attribution and nonstandard restrictions. The vendored Editor carries an MIT notice, but a complete transitive third-party NOTICE/SBOM set has not been audited. Owner approval alone does not prove rights to relicense every contributor's work.

If “full history” is required, a disposable clone plus `git filter-repo` can preserve relevant path history, including pre-rename paths, but commit hashes and signatures change and a commit map is required. A new product history plus provenance manifest is the lower-risk default unless the owner requires historical commits.

Before any public import, required gates include rights/license audit, history-wide secret/PII/internal-path scanning with revocation/rotation, archive size/entry-count/type/path/symlink validation, no credential copying between environments, least-privilege `pull_request` Actions, no self-hosted runners or fork secrets, dependency/CodeQL/secret scanning, `SECURITY.md`, SBOM, and publication attestations. Prefer a workflow dependency lockfile where supported; otherwise pin actions to full commit SHAs from the genuine repository. Require `CODEOWNERS` review for workflow changes, audit action source, and do not rely on Dependabot alerts for SHA-pinned actions. Consumers must verify attestations and review metadata exposure: public-repository provenance is stored in a public transparency log, so build metadata must not contain secrets, PII, private paths, or private-registry credentials.

### 10. Prior research remains useful but several conclusions are superseded

-   The 2026-05 flight-simulator research recommended no new MMOOMM package and kept the product as a metahub configuration inside Platformo. The owner directive now explicitly requires a separate product repository. The entity-model conclusion remains valid; the repository-boundary conclusion is superseded.
-   The 2026-06 main-Editor-functionality research targeted broad collaboration, version control, Code Editor, Launch, and publishing. Later implementation delivered a bounded single-user compatibility backend. The broad target must not be represented as already implemented. Its claim that the generator was API-first is also superseded: the current canonical generator opens the real Editor for both MMOOMM projects, publishes, configures runtime, and exports the snapshot.
-   The 2026-08 upgrade research's candidate versions were implemented locally, but upstream has since moved to newer Editor/Engine and Colyseus 0.18/Schema 5 lines. Historical version numbers are not current upgrade targets. The research's independent version-line and coherent protocol-set conclusions remain valid.
-   The 2026-08 script-asset research correctly identified built-in repo files plus file-backed user modules and a generated artifact pipeline. Its claims that asset CRUD, script parsing, `manifest.scripts[]` loading, hash verification, and import-map injection were absent are superseded by current code. The unresolved gaps are canonical repository ↔ Editor write-back/conflict handling and end-to-end Code Editor autosave/conflict/browser proof; sourcefile persistence itself is implemented.
-   The 2026-11 economy and mining research is now implemented in `applications-backend` and the generator. Its security/transaction invariants remain mandatory, but specific UX/geometry recommendations were superseded by owner QA rounds. The proposed `market_trade` room message was not chosen; the implementation uses a read-only REST ↔ room bridge. The raw projection permission gap was substantially closed.
-   The 2026-10 Dashboard widget research establishes that the pre-extraction runtime baseline is immutable historical parity evidence. It must not be regenerated as current product state.
-   Operational baseline contract: `tools/fixtures/mmoomm-runtime-pre-extraction-baseline.json` is not a generated product fixture and not product-repository history. Preserve it byte-for-byte; at the current HEAD its SHA-256 is `ee6025ab24f00ffaa3b88cd3f3ab34f27290e4662876d3584de4ab51e6667c00`. Keep the historical commit/path/source-hash validation in `tools/testing/e2e/support/mmoommScriptAssetsProof.ts` and rerun current-versus-historical parity after extraction. Regenerate only the six application/metahub snapshot fixtures.
-   Current source still uses `LocalPresence` and an intentional non-awaited reconnect reservation. Current real-server tests cover reconnect/leave/dispose races; non-awaiting alone is not a defect. Multi-process presence and seat-TTL/Deferred behavior remain explicit verification items.

#### Per-artifact disposition for the remaining linked research

-   `playcanvas-project-storage-model-for-metahubs-research-2026-06-03.md`, `playcanvas-editor-runtime-host-bridge-storage-adapter-research-2026-06-04.md`, `playcanvas-editor-minimal-compatibility-backend-research-2026-06-05.md`, `playcanvas-template-projects-entity-type-research-2026-06-17.md`, and `modules-external-files-playcanvas-research-2026-06-01.md`: **Valid** — metahub-scoped authoring storage, explicit publication, typed/ordered bridge writes, compatibility-backend ownership, project binding by stable codename, and separation of module source from generated bundles. **Superseded** — claims that no project store existed, the Editor was artifact-only, the generator used `basic`, the `project` preset was object-like, or module source was inline-only. Current source implements the store, full-upstream UI, `playcanvas` template, lean `project` anchor, and file-backed module/source contracts.
-   `mmoomm-multi-ship-authoritative-sync-research-2026-05-29.md` and `mmoomm-3d-multiplayer-skills-research-2026-05-27.md`: **Valid** — authenticated server authority, queued intents, fixed ticks, interpolation/prediction, reconnect, one application per canvas, cleanup, and two-client browser evidence. **Superseded** — singleton `state.ship`, immediate message-handler mutation, old Engine/Colyseus versions, and pre-implementation wrapper descriptions.
-   `playcanvas-editor-package-foundation-research-2026-05-31.md` and `playcanvas-editor-metahub-authoring-surface-settings-research-2026-06-01.md`: **Valid** — isolated Editor artifact boundary, no PCUI/Observer imports into MUI, authoring-only package semantics, MIT/NOTICE preservation, CSP/iframe isolation, and package-config lifecycle. **Superseded** — artifact-only/not-seeded state and old package/version names; the current generator connects Editor as the fourth authoring package and uses full-upstream UI.
-   `playcanvas-editor-upstream-2-24-2-update-research-2026-06-15.md`: **Valid** — vendor provenance, drift checks, metadata guards, formatter protection, and browser smoke discipline. **Superseded** — the substantive `v2.23.4 → v2.24.2` delta; the current normative tag is `v2.30.4`.

### 11. Deep dependency tracing identifies concrete seams and hidden blockers

#### Product sources that can move with a versioned SDK/host contract

| Source                                                                                                     | Why it is portable                                                                                         | Constraint                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serverModuleSource`, `economyPostingModuleSource`, MMOOMM constants in `mmoommAppGeneratorData.ts:5-400`  | Product-authored module text and declarative configuration                                                 | Currently embedded in TypeScript template literals; imports `@universo-react/extension-sdk` and requires a published SDK plus deterministic module execution-context contract |
| `FlightControl`, `FollowCamera`, `RemoteShips`, `flight-math` under `builtin-script-assets/`               | Import only `playcanvas` and `@shared/flight-math`; host interaction uses a narrow `__universoHost` facade | The host facade must become a versioned contract                                                                                                                              |
| `computeMiningChunks` in `packages/universo-react-applications-backend/src/services/miningChunks.ts:1-106` | Pure math with no DB/Platformo imports                                                                     | Must remain behavior-tested independently                                                                                                                                     |
| Product fixture contracts, E2E oracles, EN/RU docs                                                         | Product specification and proof                                                                            | Current helpers depend on the Platformo Playwright/API harness                                                                                                                |
| Generated snapshot                                                                                         | Golden artifact                                                                                            | Not source of truth and not product history                                                                                                                                   |

#### Mixed code that needs an explicit seam

-   The generator entrypoint is a Playwright spec, not a standalone product CLI. `generate-mmoomm-app-export.ts:1-82` imports Platformo utilities, E2E API session, browser helpers, environment loader, fixture-output helper, Editor authoring, and product contracts.
-   The generic canvas widget is registered in the Platformo widget registry, but `PlayCanvasCanvasWidget.tsx:151-250,446-636,921-1015` mixes generic PlayCanvas lifecycle, Colyseus client, MMOOMM economy/mining UI, and Visual Linkup Lab behavior.
-   `applicationsRealtimeRuntime.ts:63-126,341-366,654-709,1259-1284,1810-1862` is a platform room containing MMOOMM defaults, asteroid colliders, flight/economy bridge behavior, and the product-specific dock-clearance fix.
-   `runtimeEconomySupport.ts:48-62` and `runtimeEconomyService.ts:79-120` hardcode product codenames including `Nomenclature`, `Wallet`, `Operation`, `FlightStation`, `Asteroid`, `WalletLedger`, and `InventoryLedger`.
-   Built-in scripts are physically inside `metahubs-backend`; the generator reads them from disk at `generate-mmoomm-app-export.ts:84-89,203-219` and uploads them through Editor authoring.

#### Platform-owned code that should remain

-   PlayCanvas project metadata/file storage, snapshot, copy/remap, and publication: `PlayCanvasProjectFileService.ts:149-185,239-299,517-534`, `PlayCanvasProjectSnapshotService.ts:93-253,392-424`.
-   Editor compatibility/ShareDB backend, tokens, CSRF/origin guards: `packages/universo-react-playcanvas-editor-backend/src/routes/index.ts:75-215,605-623`, `packages/universo-react-playcanvas-editor-backend/src/realtime/runtimeAttachment.ts:325-429`.
-   Module compiler/runtime, package registry, application auth/workspaces, ledgers, runtime rows, Colyseus transport/presence/matchmaking, and generic movement math.

#### Registration and execution chains

-   Generator: `metahubs-mmoomm-app-export.spec.ts` → `generateMmoommAppExport` → Metahub UI/API authoring → Editor compatibility REST/full-boot → publish → browser snapshot export → contract/drift.
-   Package/publication path: `packages/universo-react-metahubs-backend/src/domains/packages/data/seed-packages.json:1-232` → `PackageSeeder.ts:21-57` → UI-label attachment in `generate-mmoomm-app-export.ts:115-117` → `syncEngine.ts:53-55,803-819` calling `persistPublishedModules` and `persistPublishedPlayCanvasManifests` → `runtimePlayCanvasController.ts:19-65`. This is the full product-package → registry → attachment → publication → application-runtime chain.
-   Built-in scripts have two consumers: Editor upload through `mmoommPlaycanvasEditorAuthoring.ts:2945-3013` and catalog parity through `playcanvasBuiltinScriptParity.ts:4-78`.
-   Editor realtime uses in-memory `MemoryDB` plus snapshot persistence, not a durable ShareDB op log: `shareDbRuntime.ts:274-331,401-406`. Scene persistence uses checksum and semantic no-op detection: `playCanvasProjectsServiceRealtime.ts:505-549`.
-   Module authoring compile and publication recompilation run through `MetahubModulesService.ts:462-565,1967-2016`; script assets compile separately in `playCanvasProjectsServiceScripts.ts:214-312`.
-   Server modules execute in `isolated-vm`; browser modules use blob/module URL import and Worker; published PlayCanvas scripts use hash-verified blob import.
-   Snapshot serialization/restore and application sync preserve separate design-time projects and runtime manifests: `SnapshotSerializer.ts:775-819,1033-1071`, `SnapshotRestoreService.ts:242-323`, `syncModulePersistence.ts:230-330`, `syncPlayCanvasPersistence.ts:188-312`.

#### Hidden coupling and boundary violations

1. **One-way cross-package layering dependency:** `PlayCanvasProjectSnapshotService.ts:1` and `playCanvasProjectSnapshotHelpers.ts:8` import the runtime-manifest checksum helper from `applications-backend`, and `metahubs-backend/package.json:52-66` directly depends on `applications-backend`. No reverse package dependency was found in this pass, so no cycle is claimed. Extraction needs either a neutral checksum contract or an explicit temporary dependency.
2. **Package-boundary violation in a test:** `apps-template-mui` imports a root E2E helper by relative path in `playcanvasBuiltinScriptParity.test.ts:1-20`.
3. **Hardcoded monorepo path:** Editor artifact root resolution walks up to a package-local `dist/editor` directory in `packagesController.ts:54-56`, which is not an independent deployment contract.
4. **cwd-bound compiler:** module path resolution and esbuild `resolveDir` use Platformo `process.cwd()` in `compiler.ts:104-107,1044-1077`. Standalone product module compilation is not proven.
5. **Hardcoded module import allowlist:** only `@universo-react/extension-sdk`, `@shared/*`, and three wrapper packages with fixed exports are accepted in `compiler.ts:61-103,124-163,572-700`. A product package cannot simply be imported by an embedded module.
6. **Movement shim divergence:** the sandbox runtime has a simplified `stepFixedTickMovement` in `runtime.ts:331-480`; it is not equivalent to the full movement helper with occupied entities and oriented collision. Current MMOOMM server modules do not use the shim, but a wrapper contract would be dangerous.
7. **Private Editor API in proof code:** `mmoommPlaycanvasEditorAuthoring.ts:2733-2878,2922-3010` uses `window.editor.api.globals.entities/assets` and `__UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__`. This is tagged-version integration, not a stable product API.
8. **Dynamic imports escape static graphs:** Colyseus Schema/transport use `createRequire` in `applicationsRealtimeRuntime.ts:41,1926-1933`; scripts/client modules use blob imports; `isolated-vm` and dynamic `schema-ddl` imports add more runtime edges.
9. **No versioned Colyseus Schema contract:** `ShipState` / `FixedTickSceneState` are created inside `createFixedTickSceneRoom` at `applicationsRealtimeRuntime.ts:1192-1249`; the client uses a structural TypeScript interface at `playcanvasCanvasWidgetRuntime.ts:56-77`.

#### Security and trust-boundary findings

-   Central application tables and economy idempotency have explicit RLS/grant controls. For dynamic product entity tables, this pass did not find generated RLS policies in `SchemaGenerator.ts`; isolation is service-layer through active-row, workspace, owner, and access clauses. Absence of policies in another external layer is not ruled out.
-   RLS transactions must remain on a pinned connection with JWT claims: `knexExecutor.ts:46-64`.
-   Room auth uses HMAC-signed options, nonce replay protection, 60-second expiry, scope binding, a 30-second reconnect seat, and one ship per user.
-   Economy ledger projections receive `readScope: { userId }`; operations are additionally filtered by `_upl_created_by`.
-   Mining uses asteroid `FOR UPDATE`, server-computed chunks, conditional remainder updates with `RETURNING`, and fail-closed behavior.
-   Module `records.list/get` applies workspace/active conditions but not `runtimeRecordAccess.ownerOnly`; module ledger reads explicitly allow cross-user read. The capability is not public by itself: module authoring requires `manageMetahub`, and runtime RPC requires authenticated member context, `rpc.client`, and a client-callable method. Trust therefore rests on manager-authored module code plus the limited RPC surface. Extraction must not turn `records.read` / `ledger.read` into a public user API. Evidence: `packages/universo-react-applications-backend/src/services/runtimeModulesService.ts:759-883,933-976,1042-1219`, `packages/universo-react-metahubs-backend/src/domains/modules/controllers/modulesController.ts:158-289`, and `packages/universo-react-applications-backend/src/controllers/runtimeModulesController.ts:136-162`.

#### Extraction options revealed by the code

| Option                                                        | What moves                                                                                                                               | Main blocker                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Product sources + temporary Platformo execution dependency | Built-in scripts, flight math, standalone server/posting source text, declarative config/contracts, pure mining math, product docs/tests | Current generator still needs full Platformo/Supabase/Editor; module execution also depends on the extension SDK, compiler, package allowlist, and runtime host, so no independent daily loop exists without versioned public seams |
| B. Versioned product module package                           | MMOOMM source/bundle artifacts imported through Platformo module compiler                                                                | cwd-bound compiler and hardcoded import allowlist require a neutral contract or public compilation/import API                                                                                                                       |
| C. Separate PlayCanvas host/widget package                    | Generic canvas host plus MMOOMM widgets                                                                                                  | `DashboardDetailsContext`, runtime module API, browser module runtime, i18n, and widget registry lack stable public exports                                                                                                         |
| D. Move economy service or room into product                  | Product policy plus execution                                                                                                            | Requires `DbExecutor`/workspace context, row/posting/ledger services, module SDK trust model, and Colyseus Schema/token/presence contract; this forks Platformo internals and exceeds the first-stage boundary                      |

OntoIndex context/impact ended with a buffer-pool error, so no complete circular-dependency claim is made. Key package edges were verified directly from source.

### Priority prior research for PLAN

Required for ownership and boundary decisions:

-   `memory-bank/research/playcanvas-project-storage-model-for-metahubs-research-2026-06-03.md` — canonical authoring/runtime ownership, snapshot/copy/hash/remap.
-   `memory-bank/research/playcanvas-editor-runtime-host-bridge-storage-adapter-research-2026-06-04.md` — host/bootstrap, typed bridge, ordered writes, checksum conflicts, explicit publication.
-   `memory-bank/research/playcanvas-editor-minimal-compatibility-backend-research-2026-06-05.md` — Editor protocol versus metahub storage, ShareDB/messenger, manager-only permissions.
-   `memory-bank/research/playcanvas-template-projects-entity-type-research-2026-06-17.md` — `PlayCanvas` template, `Projects` preset, binding lifecycle.
-   `memory-bank/research/modules-external-files-playcanvas-research-2026-06-01.md` — module source ownership, generated bundles, snapshot/hash/copy, compile/publish lifecycle.
-   `memory-bank/research/mmoomm-multi-ship-authoritative-sync-research-2026-05-29.md` — authoritative ownership, queued intents, reconnect, two-client evidence; singleton-state description is historical.
-   `memory-bank/research/dashboard-complete-entity-backed-widgets-research-2026-10-02.md` — immutable pre-extraction baseline and generated-fixture regeneration rules.
-   `memory-bank/research/playcanvas-editor-upstream-ui-full-boot-research-2026-06-05.md` — reject fallback-only Editor boot and require DOM/network/WebSocket proof; its `v2.23.4` and bridge-minimal state are superseded.
-   `memory-bank/research/playcanvas-editor-skills-and-thermos-review-research-2026-06-08.md` — Editor/Engine separation, pinned-source attribution, and one review runner; old versions and artifact-state wording are superseded.
-   `memory-bank/research/mmoomm-playcanvas-visual-linkup-lab-research-2026-06-20.md` — second project bound by `projectCodename`, project-aware publication/runtime selection, and separate lab proof; single-project/box-only runtime and old versions are superseded.
-   `memory-bank/research/dashboard-complete-entity-backed-widgets-field-ownership-2026-10-02.md` — six generated application snapshots plus one immutable historical baseline; preserve the baseline SHA-256.
-   `memory-bank/progress.md` — later owner/PR rounds that supersede proposed mining UX/geometry and document final runtime behavior.
-   `tools/testing/e2e/support/mmoommScriptAssetsProof.ts` and `tools/fixtures/mmoomm-runtime-pre-extraction-baseline.json` — operational historical/current parity contract.

Second-order context:

-   `memory-bank/research/mmoomm-flight-simulator-metahub-research-2026-05-28.md` and `memory-bank/research/mmoomm-3d-multiplayer-skills-research-2026-05-27.md` — original runtime architecture and guardrails; version/template/package snapshots are historical.
-   `memory-bank/research/playcanvas-editor-upstream-2-24-2-update-research-2026-06-15.md` — vendor governance/drift discipline only; substantive version delta is superseded by `v2.30.4`.
-   `memory-bank/research/playcanvas-editor-package-foundation-research-2026-05-31.md` and `memory-bank/research/playcanvas-editor-metahub-authoring-surface-settings-research-2026-06-01.md` — artifact/host/package boundary.

## Conflicts And Uncertainty

-   **Repository boundary:** older research says “no MMOOMM package”; the current owner directive requires a standalone repository. The latter controls repository ownership, while the former still constrains entity modeling and generic platform boundaries.
-   **Editor capability:** prior research describes broad Editor functionality; current source and docs explicitly limit the integration to a bounded compatibility slice.
-   **Template/package documentation:** the flight guide says `basic` and three wrappers; current generator selects `playcanvas` and connects four packages including Editor.
-   **Editor capability documentation:** `docs/en/platform/playcanvas-editor.md:101-103` still describes script parsing/generated artifacts as future work, although asset CRUD, script parsing, publication, runtime script loading, and Code Editor sourcefile persistence are implemented. The real gaps are canonical Git ↔ Editor write-back/conflict handling and end-to-end Code Editor autosave/conflict/browser proof.
-   **Projects preset documentation:** `projects-entity-type.md` describes object-like capabilities; source disables `dataSchema`, `records`, `physicalTable`, modules, layout, and runtime behavior for `project`.
-   **MIME documentation:** the PlayCanvas Projects guide says JSON/JS/MJS-only; source allows additional image/style/html/text/shader types.
-   **Memory Bank baseline:** `activeContext.md` still reports an older Platformo version and a single Schema `4.0.31`; current manifests/lockfile are authoritative.
-   **Editor transport:** upstream ZIP and Platformo JSON snapshot are different formats with different guarantees; no ZIP → Universo compatibility-backend round-trip is proven.
-   **Runtime binding divergence:** Editor scene JSON and `sceneScriptBindings` are not reconciled by current scene-save paths, so script attachment/order/attribute edits can leave runtime manifests stale or fail binding validation.
-   **Colyseus runtime:** lockfile contains two Schema versions. An ad-hoc in-process scalar/constructor experiment reported successful scalar cross-version round-trip and Core acceptance, but no reproducible command, network/full-room proof, or tagged guard trace was retained; guard effectiveness and collection/StateView/array-reindex compatibility remain unverified. Deduplication on `4.0.31` plus golden runtime tests remains the recommended target.
-   **Graph completeness:** OntoIndex context/impact failed with a buffer-pool error; dynamic `createRequire`, blob imports, `isolated-vm`, and private Editor API usage mean a static graph is incomplete. No global absence-of-cycles claim is made.
-   **Dynamic-table RLS:** this pass did not find generated RLS policies for product entity tables in `SchemaGenerator.ts`; service-layer isolation is verified, but policies in another external layer are not ruled out.
-   **External freshness:** current upstream docs may describe newer versions than the local pins; version-specific local claims require tagged source/manifests.
-   **CI performance:** current command structure is known, but comparable cold/warm durations and task coverage have not been measured.
-   **Legal/provenance:** full contributor rights, transitive NOTICE/SBOM, and the owner's preferred history/license policy remain unaudited.
-   **Target scaffold:** the observed target URL and local clone are verified, and the owner confirmed the name/local folder; final visibility, license, publication, stale README heading, and local `origin` normalization remain unresolved.

## Project Implications

-   PLAN must begin with a file/symbol ownership inventory, not a package-name-only move list.
-   Neutral contracts are needed for the PlayCanvas checksum helper, `__universoHost` facade, module compilation/import surface, and Colyseus Schema/wire protocol. Without them, extraction either forks Platformo internals or leaves the fast loop dependent on a full checkout.
-   Any new frontend package must follow the project's TypeScript/TSX dual CommonJS + ESM build convention and full workspace/public package-name imports; relative cross-package source imports and circular dependencies are not acceptable. Any new backend package must keep domain SQL behind store modules and registered migration/DDL boundaries.
-   Focused Vitest/Jest tests, real PostgreSQL integration, and Playwright browser/WebSocket/WebGL evidence have distinct roles. Mocks may accelerate product checks but cannot prove Editor persistence, RLS isolation, Colyseus reconnect, or runtime UX; downstream code changes still require Thermos/autoreview closeout.
-   The trusted owner-authored module boundary must remain explicit: `records.read` and `ledger.read` are not public user APIs and must not become a way to bypass owner-only record access.
-   The new repository needs product-owned authoring sources and tests; Platformo should retain shared infrastructure and compatibility adapters.
-   A versioned contract artifact is required for clean checkouts; Colyseus Schema/wire compatibility needs separate proof from HTTP/OpenAPI types.
-   Editor acceptance must distinguish Platformo snapshot import from upstream ZIP import and must prove real scene/script write-back plus conflict/loss detection.
-   The first stage should freeze the verified local version matrix and treat any upstream upgrade as a separate gate.
-   Runtime extraction must preserve `apps-template-mui` host ownership, one PlayCanvas application per canvas, cleanup, localized states, no raw technical leakage, and browser UX evidence.
-   Backend deltas must preserve three-tier `DbExecutor`, schema-qualified parameterized SQL, registered migrations, UUID v7, `RETURNING`/fail-closed mutations, RLS/workspace context, signed room auth, and origin validation.
-   CI must separate fast product checks, pinned Platformo integration, and full/affected regression without deleting the current full gate prematurely.
-   History/license/NOTICE/SBOM and public privacy/security audits are prerequisites to importing product code into the public scaffold.
-   Documentation and Memory Bank drift should be corrected as part of the same ownership change, not left as competing instructions.

## Brief Coverage And Acceptance Inputs

The research supports the brief, but PLAN must preserve the following mandatory acceptance and handoff inputs explicitly:

-   **Ownership inventory:** source path/revision, purpose, consumers, owner, status (`move / shared platform / temporary dependency / generated`), test, target path, and for every data class the format, single source of truth, generator, synchronization direction, and writer.
-   **Clean checkout:** install, build, and focused product tests without a neighboring Platformo source checkout; lock exact dependency versions and reproduce the result in two clean environments. Drift/semantic checks must detect an injected discrepancy.
-   **Editor round-trip:** real scene/ESM script edit in Editor, versioned write-back, re-import/publication, Platformo run, semantic ID/timestamp/order normalization, meaningful-loss detection, two-version conflict detection, resolution, and recovery. Byte equality is required only for justified immutable files.
-   **Runtime behavior parity:** preserve flight, multiplayer room, economy, and mining behavior. Real integration must prove product load, publish, run, authentication, Colyseus, data/economy, and persistence with at least two users, workspace isolation, access denial, and incompatible-version failure.
-   **Three validation loops:** document commands, dependencies, environment, and expected results for fast MMOOMM checks, pinned real-Platformo integration, and full/affected regression. Typical configuration, scene/script, and gameplay changes must not run unrelated Platformo suites.
-   **Acceptance evidence:** for every test record the command, both repository revisions, environment, result/exit code, CI link or accessible evidence, and explicitly mark skips.
-   **Cutover and rollback:** keep the old Platformo path working until the new path is accepted; avoid long-lived dual writes; test restoration of prior compatible versions while preserving sources/data; do not destructively reset an existing database. Do not delete source packages, the existing repository or history, releases, or tags, and do not perform mass deletion without separate owner approval.
-   **Cross-repository coordination:** joint Platformo/MMOOMM changes use separate coordinated branches/PRs with explicit integration order and a compatible revision of the other repository.
-   **Agent and capability documentation:** provide agent instructions for both repositories, including shared-contract and neighboring-repository access; version shared capability specifications in an agreed location and keep local plans/tasks beside their code.
-   **Product documentation:** cover setup, change procedure, import/export, tests, compatibility, licensing, and temporary dependencies in EN/RU.
-   **Deferred asset policy:** models/textures/audio may be added later without Git LFS; future object storage is a separate decision, and S3 backups are not a working disk.
-   **Remote verification and handoff:** verify exact URL, visibility, branch, files, license, and CI by remote read; otherwise report the repository as unverified. If remote rights are insufficient, prepare a local versioned delivery and an exact missing-permission request; do not report the remote repository as created or updated. Handoff includes commits/branches/PRs, ownership/sync map, exact commands/results/CI links, before/after measurements, verified version matrix and Editor proof, remaining Platformo gameplay files/future proposals marked undecided, shared CI changes, preserved regression checks, and unverified limitations.

## Recommended Decision

Proceed to PLAN with a bounded extraction strategy:

1. Freeze the current local Platformo/Editor/Engine/Colyseus matrix for extraction; do not combine the move with an upstream upgrade.
2. Make the MMOOMM repository the canonical home for product configuration, built-in script sources, gameplay modules, and product tests, while Platformo remains the backend/application/Editor-compatibility host. Define versioned seams for the checksum helper, `__universoHost`, module compilation/import, and runtime manifests before moving mixed code.
3. Introduce a dedicated versioned contract artifact for shared TypeScript types, validators, and Colyseus Schema subclasses, with OpenAPI/JSON Schema as a supplemental HTTP artifact. Do not bundle a second Schema runtime; enforce one resolved copy per server/browser bundle. Prefer public npm with trusted publishing if owner-approved; select private registry or tarball fallback only with explicit operational justification. Select publication policy before implementation.
4. Prove the minimum Editor round-trip first: scene plus ESM `Script` parse/bind/publish, atomic scene → `sceneScriptBindings` reconciliation (or an explicit separate canonical binding source), versioned write-back, re-import/publication, Platformo run, two-version conflict, and meaningful-loss detection. Treat ZIP as transport only.
5. Keep room execution, ledger persistence, auth, permissions, publication, and Editor backend in Platformo behind explicit contracts for the first stage. Move product rules only where a working seam and tests exist.
6. Build three validation loops: fast standalone product checks, pinned real-Platformo integration, and preserved full/affected regression. Use an always-required classifier with explicit base/head, full history, dependent selection, fail-if-no-match, and full fallback for root/lockfile/CI/workflow/unknown changes. Do not rely on workflow path filters or ignore/test-pattern shortcuts for required gates. Measure before/after with comparable environments.
7. Default to new product history plus provenance unless the owner requires filtered historical commits. Complete rights/license/NOTICE/SBOM and security/privacy audits before public import.

## Open Questions Before PLAN

-   Is the existing public visibility intentional, and which license, contributor-rights audit, NOTICE set, and SBOM are approved?
-   Does “full history” mean filtered Platformo path history or new product history with provenance? How are signatures and personal metadata handled?
-   Which contract registry/package scope is approved: public npm, private registry, GitHub Packages, release tarball fallback, or a combination?
-   What is the canonical Editor authoring representation: repository files, metahub project storage, Platformo JSON snapshot, PlayCanvas ZIP, or an explicit bundle? How is write-back conflict resolution implemented?
-   How will the existing generator-written `sceneScriptBindings` source be reconciled with Editor scene JSON: atomic derivation, or an explicit versioned bindings authoring/write-back contract with Editor fields restricted? Is one binding per script per scene intended, and should runtime script order derive from Editor order, binding order, or an explicit manifest order?
-   Will the effective Editor build lock be versioned together with the upstream tag, and which semantic round-trip matrix proves parser/import-map/attribute/hot-reload behavior?
-   Will Turbo `2.10.12` `affectedUsingTaskInputs` be enabled and tested, or will the classifier remain package-level with explicit product-path rules?
-   Is the first-stage Editor capability set limited to scene plus ESM `Script`, or does acceptance also require asset CRUD and Code Editor/Launch browser proof? For Code Editor, which autosave, conflict, and save/revert contract must be demonstrated beyond the implemented sourcefiles REST persistence?
-   Which flight/economy/mining/room code moves now, and which remains Platformo-hosted? Who owns Schema, token issuer/audience/lifetime, message validation, and reconnect seat TTL?
-   What Platformo compatibility window is supported, and how are legacy snapshots, duplicate Schema resolution, Zod override/peer behavior, and version mismatch handled?
-   Which measurable CI/install/startup thresholds and cold/warm-cache environment define success?
-   Will documentation and Memory Bank drift be corrected before cutover or as part of the same coordinated change set?

## Sources

-   https://github.com/teknokomo/universo-mmoomm-playcanvas
-   https://github.com/teknokomo/universo-platformo-react
-   https://developer.playcanvas.com/user-manual/editor/
-   https://developer.playcanvas.com/user-manual/editor/projects/backup-and-export/
-   https://developer.playcanvas.com/user-manual/api/project-export/
-   https://developer.playcanvas.com/user-manual/scripting/esm-scripts/
-   https://developer.playcanvas.com/user-manual/scripting/script-attributes/esm/
-   https://developer.playcanvas.com/user-manual/editor/scripting/hot-reloading/
-   https://docs.colyseus.io/
-   https://github.com/colyseus/docs/blob/0.17/pages/room.mdx
-   https://github.com/colyseus/docs/blob/0.17/pages/auth/room.mdx
-   https://github.com/colyseus/docs/blob/0.17/pages/room/reconnection.mdx
-   https://github.com/colyseus/docs/blob/0.17/pages/state/schema.mdx
-   https://github.com/colyseus/docs/blob/0.17/pages/server/presence.mdx
-   https://docs.colyseus.io/state/schema
-   https://docs.colyseus.io/auth/room
-   https://docs.colyseus.io/room/reconnection
-   https://docs.colyseus.io/server/presence
-   https://docs.colyseus.io/migrating/0.18
-   https://turborepo.dev/docs/reference/run
-   https://pnpm.io/filtering
-   https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax
-   https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions
-   https://docs.github.com/en/actions/concepts/security/artifact-attestations
-   https://docs.npmjs.com/trusted-publishers
-   https://docs.npmjs.com/cli/v11/commands/npm-pack
-   https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
-   https://docs.npmjs.com/generating-provenance-statements
-   https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry
-   https://www.typescriptlang.org/docs/handbook/modules/reference.html
-   https://semver.org/
-   https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository
-   https://raw.githubusercontent.com/newren/git-filter-repo/main/Documentation/git-filter-repo.txt
-   https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository
-   https://developer.playcanvas.com/user-manual/editor/scripting/vscode-extension/
-   https://developer.playcanvas.com/user-manual/editor/scripting/loading-order/
-   https://spec.openapis.org/oas/v3.1.0.html
-   https://github.com/colyseus/schema/releases/tag/4.0.31
-   https://github.com/colyseus/schema/compare/4.0.25...4.0.31
-   https://github.com/colyseus/schema/releases/tag/5.0.52
-   https://raw.githubusercontent.com/vercel/turborepo/v2.10.12/apps/docs/content/docs/reference/run.mdx
-   https://raw.githubusercontent.com/vercel/turborepo/v2.10.12/apps/docs/content/docs/reference/configuration.mdx
-   https://raw.githubusercontent.com/pnpm/pnpm/19eb39448649c926bc63b0e9fa16f0e340701460/pnpm/crates/workspace-projects-filter/src/get_changed_projects.rs
-   https://raw.githubusercontent.com/pnpm/pnpm/19eb39448649c926bc63b0e9fa16f0e340701460/pnpm/crates/workspace-projects-filter/src/filter.rs
