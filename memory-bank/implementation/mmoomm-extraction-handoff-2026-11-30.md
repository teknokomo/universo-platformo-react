# MMOOMM PlayCanvas Extraction — Local Handoff (2026-11-30)

Status: local implementation and focused verification complete except the residual items below. No commit, push, PR, publication, relicense or history rewrite was performed. Source worktrees remain dirty and must not be treated as immutable delivery revisions.

## Delivered locally

-   Single `@colyseus/schema@4.0.31` runtime in Platformo and MMOOMM, with real full-state/incremental wire tests, `StateView`, `ArraySchema` and dynamic Schema-factory regressions.
-   Trusted product adapter: exact version/protocol/schema/integrity, private snapshot outside the source dependency scope, fail-closed Git/file allowlist, and a real built-adapter Git-revision proof.
-   Product descriptor in canonical authoring module; trusted browser room startup, authoritative movement and main/Lab runtime verified.
-   Canonical MMOOMM cutover: product CLI plan/fixture is the sole generator path. The former Platformo generator, `mmoommAppGeneratorData`, builtin script copies, direct binding writer and stale fixture were removed.
-   Canonical fixture promoted from a real generated snapshot at SHA-256 `98b706a3a0c98ae647bda72507d0c3fdbbce0e8f8e2058c2fe12b6bbd361956c`; an atomic promotion helper and architecture contract prevent reintroduction.
-   Scene JSON is the only script-binding authority; duplicate/orphan bindings and direct-write divergence fail closed.
-   Sourcefile write-back proof: raw external drift rejection, exact byte/metadata restoration after post-write failure, partial-target removal and no orphan metadata.
-   Editor realtime close cleanup consolidated to one application dispatcher; lifecycle regression, package lint and dual build pass.
-   Git package ingestion CLI and real PostgreSQL catalog/attach proof; member-facing package source redaction and credential-bearing URL rejection.
-   Real PostgreSQL workspace RLS proof: no-context/foreign-workspace denial, workspace-local operations, cross-workspace transfer rejection.
-   EN/RU docs, compatibility rules, package READMEs and architecture contracts updated.

## Verification summary

| Area                                                                    | Result                                                      |
| ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| Platformo root build                                                    | 38/38 tasks                                                 |
| Editor artifact build                                                   | passed                                                      |
| Editor backend regression                                               | 115/115                                                     |
| `core-backend` full suite                                               | 13/13 suites, 97/97 tests                                   |
| `applications-backend` full suite                                       | 231/231 suites, 2454/2454 tests (128 skipped by env)        |
| `metahubs-backend` full suite                                           | 152/152 suites, 1746/1746 tests (35 skipped by env)         |
| `apps-template-mui` full suite                                          | 108/108 files, 1161/1161 tests                              |
| `metahubs-frontend` sequential suite excluding two committed-HEAD hangs | 108/108 files, 583/583 tests                                |
| Product `test:fast`                                                     | 68/68                                                       |
| Product contracts                                                       | 20/20                                                       |
| Real adapter Git/Schema proof                                           | 19/19                                                       |
| Backend adapter/Schema/room focused                                     | 75/75                                                       |
| Sourcefile service focused                                              | 130/130                                                     |
| Shadow generator browser gate                                           | 2/2, 15.3m, isolated                                        |
| Economy browser gate                                                    | 2/2, 33.4s, isolated                                        |
| Parity browser gate                                                     | 2/2, 1.1m, isolated                                         |
| Sourcefile browser gate                                                 | 2/2, 22.5s, isolated                                        |
| Mining browser gate                                                     | 2/2, 5.0m, isolated                                         |
| Runtime browser gate                                                    | 2/2, 6.6m, isolated                                         |
| Editor asset create/rename/code-editor/delete gate                      | 2/2, 1.3m, isolated                                         |
| Docs i18n                                                               | 120 EN/RU pairs                                             |
| Formatting/lint                                                         | changed files clean; pre-existing unrelated warnings remain |

## Residual blockers

1. **Editor asset deletion — fixed locally.** The realtime `fs` delete path failed with an unbound `$3` placeholder in the generated-artifact and script-asset cascade updates. Both statements now bind `$2`; a store test validates every placeholder against its parameter list, and the isolated Editor asset create/rename/code-editor/delete gate passes 2/2.
2. **Full root regression is not green.** The full `turbo run test --concurrency=1` completed 54/63 tasks; `metahubs-frontend` worker OOM is the sole failure. Two `LayoutDetails` DOM tests hang identically at immutable committed HEAD in a clean worktree, so they are pre-existing environment blockers. No full-green claim is made.
3. **P2.1 neutral-contract extraction.** Product-specific economy/visual-lab/runtime-metadata contracts still exist in Platformo because the contracts repository has no functional immutable commit consumable by a fixed-revision Git dependency. This requires an owner-approved functional commit in `universo-platformo-react-contracts`.
4. **Performance and rollback evidence.** Temporary immutable snapshots of all three worktrees were created, but the performance runner was killed under host memory pressure before a report was written. Rollback orchestration and focused policy tests pass; a real isolated run remains open.
5. **Phase 8 external steps.** OntoIndex reindex of all three repositories, terminal Thermos/autoreview, source commits, push/PR/publish, relicense and history decisions require separate owner authorization.
6. **Residual test scope.** Every app-gate step passes individually after the harness fixes. The first combined run exposed a detection gap (`requiresMmoommProductAdapter` matched lowercase only, so `--grep "imported MMOOMM app snapshot"` skipped the trusted adapter and `/matchmake` returned 404); detection is now case-insensitive and covered by a unit test. The gate now invokes economy, mining and runtime as separate wrapper runs so the dedicated database is reset between fixtures, and mining/runtime watchers ignore only navigation-aborted `/api/v1/auth/permissions` reads. The full wrapper has not been re-run end-to-end after those harness changes. Runtime uses an extended HTTP timeout for the long application-schema sync.

## Ownership / sync map

-   **MMOOMM**: canonical authoring bundle, scenes, scripts, runtime modules, contracts, server policy and product runtime adapter.
-   **Contracts repository**: neutral React/Express/TypeScript, PlayCanvas and extension contracts.
-   **Platformo**: identity, permissions, workspaces, PostgreSQL/ledger stores, publication, Editor compatibility, trusted adapter host, browser/API adapters and E2E harness.

## Commands and evidence

Browser evidence is written under `test-results/` and `tools/testing/e2e/.artifacts/`; long logs are kept in `/tmp` during the local run and are not committed. Focused support gates:

```bash
pnpm test:mmoomm-extraction:shadow-unit
pnpm test:mmoomm-extraction:app-gate-wrapper
pnpm test:mmoomm-extraction-classifier
pnpm test:mmoomm-extraction:performance
pnpm test:mmoomm-extraction:rollback
pnpm docs:i18n:check
```

Local browser gate logs used dedicated minimal Supabase with `E2E_LOCAL_SUPABASE_STACK=minimal`, `E2E_SUPABASE_ISOLATION=dedicated`, and the repository Playwright wrapper. No `pnpm dev` was used.

## Next operator action

1. Re-run and stabilize the full root regression after resolving the known baseline DOM hangs.
2. Commit functional revisions in all three repositories with explicit owner approval.
3. Consume the contracts repository at a fixed revision and generate the provenance manifest from that commit.
4. Re-run performance/rollback against those immutable revisions and write versioned manifests.
5. Reindex all repositories and obtain a terminal independent review before any push/PR/publication.

## Continuation Update — 2026-12-02

The local implementation and QA continuation made the following changes without staging or committing any repository:

-   Fixed canonical REST scene saves refreshing live ShareDB snapshots after database commit, serialized with OT writes. A stale in-memory session can no longer overwrite the synthetic/durable scene root; failed refresh closes stale realtime sockets. Added granular JSON0 diffs and a stale two-session browser regression.
-   Fixed a staged-delete recovery race when another recovery removes the trash directory between `lstat` and `readdir` (`ENOENT` now safely means there is no remaining work for that pass).
-   Fixed the MMOOMM app-gate title selector and updated the Oclif command manifest configuration so the compiled barrel is not treated as a CLI command.
-   Removed audited dependency findings without lowering PNPM's seven-day release-age policy. `pnpm audit` and `pnpm audit --prod` both report no known vulnerabilities; frozen install, root build (38/38), and CLI prepack pass. The effective Editor lock hash is `sha256:1af056fa36466c40b8e4dc97197cc51d3a888ebffd5c2c5f49b7c3db0667fd42`, synchronized with product source and packed-artifact tests.
-   Fresh focused results: realtime identity/authorization 57/57; trusted adapter loader 18/18; database transaction suites 52/52; staged-delete service 28/28; local Supabase output redaction 40/40; parity cadence 4/4; shadow unit 47 passed / 1 intentional skip.
-   On dedicated minimal Supabase, the two-session stale-checksum scene-conflict test passed setup + target 2/2. The Editor round-trip/mobile test passed setup + journey 2/2 (1.7m): save, export, re-import, publish, link/sync application, run, first login 401 with visible error, successful retry/profile read, touch control reaching authoritative runtime state, EN/RU compatibility errors and no page-level horizontal overflow. The E2E stack was stopped after the run.

### Updated residuals

1. **HIGH R2.8 transaction outcome bug:** `createKnexExecutor` currently throws when connection release or committed transaction outcome-hook finalization fails even after `COMMIT` was acknowledged. The caller may receive an error after durable data changes. This code and its regression coverage remain unfixed because the project `AGENTS.md` requires OntoIndex impact before editing functions; the index service has been unavailable with buffer/memory errors. This is a real open correctness item, not a pass.
2. **Full regression remains 54/63** due the two pre-existing `metahubs-frontend` DOM hangs/OOM. The focused and sequential suites do not replace a full green regression.
3. **Contracts and immutable evidence remain open:** Platformo has no functional fixed-revision contracts commit to consume; performance and real isolated rollback reports are missing. The performance runner previously stopped under host memory pressure.
4. **Review/index limits:** manual scoped Thermos returned no CRITICAL/HIGH and actionable findings were fixed. Autoreview did not return a terminal PASS; OntoIndex impact/index/diff was unavailable; subagent capacity was unavailable. No automated review, independent reviewer, or graph-backed PASS is claimed.
5. **Remaining non-security tooling debt:** audits are clean, but `pnpm peers check` still reports two inherited dev-only peer metadata conflicts and install output lists deprecated development transitive packages.
6. The full MMOOMM app-gate wrapper was not rerun after the wrapper selector correction. Its required steps passed in isolated runs, including the fresh round-trip above; do not report the monolithic wrapper as passing.

The plan phase-by-phase reconciliation is appended to `memory-bank/plan/mmoomm-playcanvas-repository-extraction-plan-2026-11-26.md`; task statuses and current evidence are in `memory-bank/tasks.md` and `memory-bank/progress.md`. No schema/template version increase, staging, commit, push, PR, publication, relicense or history rewrite occurred.
