# MMOOMM extraction testing and evidence

The MMOOMM product repository owns authoring sources, the deterministic generator plan and repository write-back. Platformo owns browser/API integration, publication, runtime hosting, test infrastructure and evidence. All commands are local-first; push, PR, publication and history changes require separate approval.

## Fast checks

Run the classifier acceptance suite for every change:

```bash
pnpm test:mmoomm-extraction-classifier
```

The integration and full gates additionally run the extraction tooling suite:

```bash
pnpm test:mmoomm-extraction:performance
pnpm test:mmoomm-extraction:rollback
pnpm test:mmoomm-extraction:evidence
pnpm test:e2e:env-policy
pnpm test:mmoomm-extraction:app-gate-wrapper
pnpm test:mmoomm-extraction:shadow-unit
pnpm test:mmoomm-extraction:runtime-ux
pnpm test:mmoomm-extraction:behavior-contract
pnpm test:mmoomm-extraction:fixed-value-contract
pnpm test:mmoomm-extraction:response-contract
```

The classifier workflow installs frozen dependencies, validates the decision and selects a downstream gate. Package changes run filtered tests and builds for the affected packages, their dependencies and dependents; MMOOMM/E2E changes run the integration package, fixture-contract and extraction-tooling gates; docs-only changes run documentation checks. Root, lockfile, workflow, unknown, oversized and invalid decisions fall back to the full workspace build/test, fixture-contract, extraction-tooling and documentation gate.

## Shadow generator gate

Prepare and validate the real product plan before starting Supabase:

```bash
pnpm run prepare:mmoomm-shadow-plan
```

Run the browser gate on the dedicated local E2E Supabase profile:

```bash
pnpm run test:e2e:mmoomm-shadow-generator:local-supabase
```

The gate executes all 30 declarative steps through existing Platformo primitives, verifies source/payload hashes and compatibility locks before side effects, publishes both projects, checks runtime UX and compares the exported snapshot with the tracked fixture. This product shadow path is the sole canonical generator: set `UPDATE_MMOOMM_APP_FIXTURE=1` to atomically promote the validated generated snapshot to `tools/fixtures/metahubs-mmoomm-shadow-snapshot.json`; without that flag the tracked fixture must remain unchanged.

The compatibility app gate builds Platformo and Editor once on a dedicated minimal E2E Supabase stack. It then checks the PlayCanvas script parser and runtime UX, prepares the product-owned plan, runs the 30-step shadow authoring journey, and compares its generated snapshot with the tracked fixture. Fresh-fixture browser scenarios cover economy and wallet isolation, mining, runtime login and movement, product parity, Editor save/export/re-import/publish, stale-checksum conflicts across two sessions, project sourcefiles, asset CRUD, and owner/admin/editor/member/non-member authorization. The runner stops the E2E stack when it started it; scenario fixtures are isolated by the gate's reset workflow:

```bash
pnpm run test:e2e:mmoomm-app-gate:local-supabase
```

## Run the extracted product locally

From the Platformo repository, start a local MMOOMM application without resetting the local database:

```bash
pnpm run start:mmoomm:local-supabase:minimal
```

The command builds Platformo and the sibling `../universo-mmoomm-playcanvas` repository, computes the trusted adapter identity and artifact digest from that product checkout, starts the minimal local Supabase stack, and launches Platformo with that adapter available. It does not save the generated adapter allowlist to an env file. On a new checkout, install dependencies in both repositories first:

```bash
pnpm run start:mmoomm:local-supabase:minimal -- --install
```

To do the same MMOOMM clean install and reset the local development database, use the product-specific command:

```bash
pnpm run start:mmoomm:allclean:local-supabase:minimal
```

`pnpm start:allclean:local-supabase:minimal` remains the generic Platformo-only clean start and does not build or load MMOOMM.

Platformo pins the product and neutral contracts to Git commit SHAs. Local startup builds the sibling product checkout for the runtime adapter; the contracts checkout is consumed at its pinned Git revision, not as a live workspace. Update the contract dependency SHA and lockfile to test a different contracts revision.

Import `tools/fixtures/metahubs-mmoomm-shadow-snapshot.json` through Metahubs → Import Configuration. This creates the metahub and its publication. Create or link the application from that publication, then open the application to use the MMOOMM runtime. The snapshot is generated from the product repository; treat it as an import fixture and do not edit it by hand.

## Measurements

The performance CLI requires three clean repositories at immutable commit SHAs and a structured integration command:

```bash
node tools/testing/mmoommExtractionPerformance.mjs \
  --platformo /absolute/path/platformo \
  --mmoomm /absolute/path/mmoomm \
  --contracts /absolute/path/contracts \
  --output /absolute/new-output-directory \
  --integration-command '["pnpm","run","test:e2e:mmoomm-extraction-roundtrip:local-supabase"]'
```

It creates two isolated clone/store/cache environments, runs cold and warm installs/builds/tests sequentially, records full and focused Turbo coverage and requires two successful integration measurements. Dirty worktrees and missing integration evidence block success.

## Rollback

Rollback uses a separate preserve-only run. It never performs full reset, manifest cleanup or Playwright artifact deletion:

```bash
node tools/testing/mmoommExtractionRollback.mjs \
  --platformo /absolute/path/platformo \
  --mmoomm /absolute/path/mmoomm \
  --contracts /absolute/path/contracts \
  --platformo-revision <40-hex-sha> \
  --mmoomm-revision <40-hex-sha> \
  --contracts-revision <40-hex-sha> \
  --fixture /absolute/path/previous-fixture.json \
  --output /absolute/new-rollback-directory \
  --preserve-run-id rollback-001 \
  --integration-command '["pnpm","test:mmoomm-extraction:rollback:local-supabase"]'
```

The integration command must import/recreate the previous fixture, verify runtime and write evidence containing matching before/after row, metahub and application sentinels. The runner verifies source and fixture fingerprints before and after. Destructive reset/nuke commands are rejected.

## Evidence manifests

Use the evidence runner for committed, clean revisions:

```bash
node tools/testing/evidence/runMmoommExtractionEvidence.mjs \
  --test-id P-01 \
  --requirement-id RQ-02 \
  --platformo /absolute/path/platformo \
  --mmoomm /absolute/path/mmoomm \
  --contracts /absolute/path/contracts \
  --environment linux-x64 \
  --supabase-mode local-minimal-dedicated \
  --cache-state cold \
  --output tools/testing/evidence/mmoomm-extraction/P-01.json \
  -- pnpm run test:e2e:mmoomm-extraction-roundtrip:local-supabase
```

A passed manifest requires exit code zero. Failed evidence requires a non-zero exit code; skipped or blocked evidence requires a reason. Screenshot entries include locale, theme, viewport, relative artifact path and SHA-256. Existing manifests are never overwritten.
