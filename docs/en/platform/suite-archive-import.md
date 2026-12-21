---
description: Inspect, preview, and explicitly apply a validated ZIP suite archive with target authorization and an immutable review fingerprint.
---

# Suite Archive Import

> **Acceptance status:** Fresh archive `mmoomm-pa8-20261220-06/suite-export.zip` (732,773 bytes; SHA-256 `579d44d92c881052bcf8592bb6c2015c9310a5819f39759fb8a7c7beb076f88a`) passed the generator and clean-target Playwright gates on 2026-12-20 (2/2 each). The import restored 24 applications and 24 metahubs, applied one allowlisted runtime-data record, and passed the primary MMOOMM/Ringo scenarios, including embedded participant loading for an external-auth UUID. The export ran from Platformo source content committed as `2251b9c332a92dbe7a565313fac6190fd096ff62` and pinned MMOOMM revision `ef4fa2589c2682c4aca457442867f4d5f5ef1320`. PRs #947 and #7 remain open drafts; regenerate the release archive after merge.

![English-language clean-target screenshot showing the inspected and imported 24-application suite.](../.gitbook/assets/mmoomm-mvp-plus/suite-import-en.png)

## Import is a three-step operation

The authenticated import route accepts a ZIP request at <code>/suite-archive/import/:targetApplicationId</code>. Before reading the body, the route authorizes access to the target; an existing target requires an Application manager role. The supported request content types are <code>application/zip</code> and <code>application/x-zip-compressed</code>.

1. **Inspect** with <code>mode=inspect</code>. The server validates and summarizes the archive without applying it.
2. **Preview** with <code>mode=preview</code> and the selected <code>sourceApplicationId</code>. The server resolves dependencies against the target and returns the proposed changes, blockers, required mappings or confirmations, and a <code>previewFingerprint</code>.
3. **Apply** with <code>mode=apply</code>, the same source selection, the preview fingerprint, and <code>confirmImport=true</code>. If the plan marks the operation destructive, it also requires <code>confirmDestructive=true</code>.

Apply rebuilds the plan and compares its fingerprint before staging any target records. If the target or plan changed after preview, the import is rejected and must be reviewed again. Staging, synchronization locks, operation identity, and rollback paths protect the multi-record apply flow.

The archive manifest describes the suite's applications, metahubs, source locks, packages, and data categories. The archive is treated as structured input: strict manifest validation, normalized unique paths, file and total-size bounds, compression-ratio limits, and per-file SHA-256 checks run before the plan is accepted. Invalid, unsupported, or unresolved dependencies become blockers; importing a ZIP is not a mechanism for executing arbitrary files.

An optional suite data-transfer package v1 wraps the unchanged configuration-only suite archive v1. Its outer manifest binds the package to the source snapshot, release tuple, consistency mode, and per-application dataset inventory. Dataset JSONL rows are validated against the exact trusted product adapter and closed Contracts schema before target ownership and references are remapped. Inspect and preview show bounded counts, category, target scope, and owner role without exposing source identifiers. Configuration-only archives remain supported. The current MMOOMM export allowlists only `mmoomm.pilot-preferences.v1` (one record, at most 4,096 bytes); progression, wallet, inventory, ledger, and arbitrary executable content are not included.

## Suite-internal Ringo application links

Manifest version 1 can declare suite-internal application links in the optional <code>applicationLinks</code> array. Each declaration names a <code>consumerApplicationKey</code> and <code>providerApplicationKey</code> from the manifest's <code>applications</code> list, with the supported <code>messaging.conversations</code> capability at contract version <code>1</code>. The Ringo provider application must be included in the same archive; the declaration cannot point to an application outside the suite.

Earlier version 1 archives that omit <code>applicationLinks</code> remain valid and import with no application links. During apply, the importer resolves both keys only through the target mappings staged by that import operation. If either key has no staged target, import fails closed; it does not look up an unrelated existing application as a fallback.

After all target releases have been staged and verified, the importer creates the declared provider links and activates the staged targets in one control-plane transaction. Link creation and activation commit together, so a partial suite or partially activated link set is not published.

## Replay and interrupted restore

Applying the same archive operation again verifies its durable application, metahub, publication-source, and provider-link mappings. A fully activated replay returns <code>already-imported</code> without inserting duplicate records or reactivating the applications. Restore mappings are checkpointed before activation and reused only after the target graph is verified.

If restore stopped before a complete metahub mapping was checkpointed, the importer returns <code>recovery-required</code> and does not guess which partially created metahubs belong to the operation. It preserves those records for reconciliation rather than deleting or duplicating them. That interrupted case still needs a reviewed recovery workflow before this archive path can be accepted as fully recoverable.

## Product trust

Product source enters Platformo only through the trusted adapter pinned to an exact revision and validated protocol, schema fingerprint, and SHA-256 inventory. The host must load the adapter with immutable Git provenance matching the archive's product lock. For local MMOOMM acceptance, run `pnpm start:mmoomm:allclean:local-supabase:minimal` with the MMOOMM checkout clean at the exact pinned revision. Missing provenance, a dirty checkout, or a revision/hash mismatch remains a blocking trust error. Scene JSON remains the sole PlayCanvas script-binding authority; duplicate and orphan bindings fail closed.

## Acceptance evidence and final release state

The 2026-12-20 clean-target run `e2e-20261220044123-96eca857` passed 2/2 on minimal local Supabase. It restored 24 applications, 24 metahubs, 25 publication links, one application link, 24 durable metahub maps, 58 entity maps, two PlayCanvas project/scene/runtime-manifest maps, and application-owned layouts. It verified one target preference record and receipt, repeated-import idempotency, standalone and embedded Ringo, market and production flows, logistics, multiplayer/reconnect, and a single structure-placement receipt/outbox event. The archive and full evidence are recorded in `memory-bank/tasks.md`; final publication and regeneration from the merged Platformo revision remain the release gate. MMOOMM extraction and evidence context is in [MMOOMM Extraction Testing and Evidence](./mmoomm-extraction-testing.md); the narrower metahub snapshot flow is in [Snapshot Export & Import](../guides/snapshot-export-import.md).
