# MMOOMM extraction evidence

`mmoommExtractionEvidence.mjs` validates the versioned acceptance-evidence contract. `runMmoommExtractionEvidence.mjs` executes one command and writes its manifest plus log atomically.

The runner requires clean Platformo, MMOOMM and contracts worktrees so every record identifies immutable commits. A skipped or blocked test is never a pass; failed commands require a non-zero exit code, and passed commands require zero.

Example after the three repositories are committed and clean:

```bash
node tools/testing/evidence/runMmoommExtractionEvidence.mjs \
  --test-id P-01 \
  --requirement-id RQ-02 \
  --platformo /path/to/platformo \
  --mmoomm /path/to/mmoomm \
  --contracts /path/to/contracts \
  --environment linux-x64 \
  --supabase-mode local-minimal-dedicated \
  --cache-state cold \
  --output tools/testing/evidence/mmoomm-extraction/P-01.json \
  -- pnpm run test:e2e:mmoomm-extraction-roundtrip:local-supabase
```

The output directory is user-selected. The runner does not overwrite an existing manifest or log. Stdout, stderr, command arguments and manifest text are redacted while streaming, including known repository/output paths, sensitive environment values, JWTs, credential URLs, key/password/token assignments and email addresses. Streaming pending memory is bounded; a newline-free line that cannot be safely flushed before the hard limit is replaced with `<redacted-long-line>`. CI should upload both files and inspect the manifest status rather than relying only on the process exit code.

## Rollback proof

`mmoommExtractionRollback.mjs` clones the requested immutable revisions into an isolated output directory and runs one trusted integration command with preserve-only dedicated local Supabase policy. The command must recreate the application from the copied fixture and write `evidence/integration-evidence.json` with matching before/after row, metahub and application sentinels.

The repository command `test:mmoomm-extraction:rollback:local-supabase` installs the isolated Platformo/MMOOMM snapshots, builds both products and runs the snapshot-import runtime proof. That proof captures seeded Asteroid/Nomenclature row ids after import and verifies the same ids after publication, schema sync, authorization, multiplayer, reconnect and UX checks. The rollback tool independently verifies fixture/source hashes and rejects destructive command semantics; it does not query the database on the integration command's behalf.
