# Active Context

> Current-focus memory only. Completed implementation history belongs in [progress.md](progress.md); the authoritative checklist is [tasks.md](tasks.md).

## Current Focus: MMOOMM MVP Plus main sequence (2026-12-15)

-   MS1-MS12 and MS14 are complete. MS13 is in publication/CI closeout; MS15 must regenerate and smoke-test the final archive from the current committed pins; MS16 is the user handoff. Only the status boxes in the Main Sequence section of [tasks.md](tasks.md) are authoritative.
-   Last fully exercised archive is `mmoomm-critical-20261214-main-21/suite-export.zip`, 756,038 bytes, SHA-256 `a572660011a1cad94d7ccd43966ef8eaa516f52f0c57c938ad3c1b949a816f97`. It passed the complete clean-target journey but predates the current MMOOMM pin, so it is retained as acceptance evidence rather than the final handoff artifact.
-   The main21 minimal local Supabase generator passed 2/2 in 20.7 minutes and the separately reset clean-target import passed 2/2 in 6.7 minutes. Target run `e2e-20261214162418-40abf469` restored 24 applications, 24 metahubs, the expected links and durable PlayCanvas maps, then passed primary gameplay, two-user shared movement/control, reconnect, idempotent receipt/outbox, Ringo attachment SHA-256 round-trip, localized read-only events, and the responsive runtime matrix.
-   MMOOMM is published on PR #5 at exact revision `c95ff97b747a6255fe6f99083449a6708743a584`; Contracts PR #4 publishes Ringo v2 at `6bd33b10a2717ce5e5193296ed2f0b815de20116`. Platformo PR #945 is published through `d5c1ad370aa7460c7bf4f483f21df5b21a8b93c3`, including the focused runtime fixes, clean-target proof, REST documentation, and bilingual GitBook integration documentation. CI for this latest Platformo head is still running.
-   Preserve unrelated dirty Platformo screenshot and PlayCanvas Editor documentation work. Stage only MMOOMM MVP Plus Memory Bank files in the remaining closeout commit. Do not run `pnpm dev`; use the Playwright wrapper and minimal local Supabase. No schema/template version bump or legacy compatibility path is planned.
-   Thermos/autoreview is partially unavailable because the Codex reviewer transport repeatedly returns `UNAVAILABLE/ENGINE_TRANSPORT_ERROR`; one Claude attempt timed out without findings. Do not report those attempts as successful reviews. OntoIndex staged `verify_diff` works, while dirty symbol impact remains UNKNOWN because workspace capture is refused or committed impact exhausts the buffer pool.

## Boundaries and guardrails

-   Use the dedicated full-window PlayCanvas/PCUI MMOOMM runtime; do not restore the retired MUI-embedded runtime.
-   MMOOMM source enters Platformo only through the exact-revision trusted adapter. Preserve artifact hashes, protocol/schema checks, and scene JSON as the only script-binding authority.
-   Application-owned layouts remain in `applicationLayoutState`; publication `snapshotHash` and source-composition-lock semantics remain unchanged. The suite archive carries trusted PlayCanvas authoring source and regenerates runtime artifacts at the destination.
-   Keep UUID v7 for platform-managed identities, localized EN/RU text, and do not bump metahub schema/template versions. No legacy compatibility path is required.
-   Preserve unrelated dirty Platformo changes. Stage only scoped files at the publication step. Do not run `pnpm dev`; use the Playwright wrapper and minimal local Supabase.
-   OntoIndex impact for dirty source remains UNKNOWN because workspace capture is refused and committed impact fails with a buffer-pool allocation error. Verify edited code from source and focused tests; do not report graph-backed verification as passing.
