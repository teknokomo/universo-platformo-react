---
description: Inspect, preview, and explicitly apply a validated ZIP suite archive with target authorization and an immutable review fingerprint.
---

# Suite Archive Import

> **Acceptance status:** Candidate archive `mmoomm-critical-20261214-main-21/suite-export.zip` (756,038 bytes; SHA-256 `a572660011a1cad94d7ccd43966ef8eaa516f52f0c57c938ad3c1b949a816f97`) passed the clean-target Playwright journey on 2026-12-14. ZIP CRC and all 48 manifest file size/hash checks passed. Import used inspect, preview, and explicit apply. Final regeneration from published Platformo revisions remains pending.

![English-language clean-target screenshot showing the inspected and imported 24-application suite.](../.gitbook/assets/mmoomm-mvp-plus/suite-import-en.png)

## Import is a three-step operation

The authenticated import route accepts a ZIP request at <code>/suite-archive/import/:targetApplicationId</code>. Before reading the body, the route authorizes access to the target; an existing target requires an Application manager role. The supported request content types are <code>application/zip</code> and <code>application/x-zip-compressed</code>.

1. **Inspect** with <code>mode=inspect</code>. The server validates and summarizes the archive without applying it.
2. **Preview** with <code>mode=preview</code> and the selected <code>sourceApplicationId</code>. The server resolves dependencies against the target and returns the proposed changes, blockers, required mappings or confirmations, and a <code>previewFingerprint</code>.
3. **Apply** with <code>mode=apply</code>, the same source selection, the preview fingerprint, and <code>confirmImport=true</code>. If the plan marks the operation destructive, it also requires <code>confirmDestructive=true</code>.

Apply rebuilds the plan and compares its fingerprint before staging any target records. If the target or plan changed after preview, the import is rejected and must be reviewed again. Staging, synchronization locks, operation identity, and rollback paths protect the multi-record apply flow.

The archive manifest describes the suite's applications, metahubs, source locks, packages, and data categories. The archive is treated as structured input: strict manifest validation, normalized unique paths, file and total-size bounds, compression-ratio limits, and per-file SHA-256 checks run before the plan is accepted. Invalid, unsupported, or unresolved dependencies become blockers; importing a ZIP is not a mechanism for executing arbitrary files.

## Suite-internal Ringo application links

Manifest version 1 can declare suite-internal application links in the optional <code>applicationLinks</code> array. Each declaration names a <code>consumerApplicationKey</code> and <code>providerApplicationKey</code> from the manifest's <code>applications</code> list, with the supported <code>messaging.conversations</code> capability at contract version <code>1</code>. The Ringo provider application must be included in the same archive; the declaration cannot point to an application outside the suite.

Earlier version 1 archives that omit <code>applicationLinks</code> remain valid and import with no application links. During apply, the importer resolves both keys only through the target mappings staged by that import operation. If either key has no staged target, import fails closed; it does not look up an unrelated existing application as a fallback.

After all target releases have been staged and verified, the importer creates the declared provider links and activates the staged targets in one control-plane transaction. Link creation and activation commit together, so a partial suite or partially activated link set is not published.

## Replay and interrupted restore

Applying the same archive operation again verifies its durable application, metahub, publication-source, and provider-link mappings. A fully activated replay returns <code>already-imported</code> without inserting duplicate records or reactivating the applications. Restore mappings are checkpointed before activation and reused only after the target graph is verified.

If restore stopped before a complete metahub mapping was checkpointed, the importer returns <code>recovery-required</code> and does not guess which partially created metahubs belong to the operation. It preserves those records for reconciliation rather than deleting or duplicating them. That interrupted case still needs a reviewed recovery workflow before this archive path can be accepted as fully recoverable.

## Acceptance evidence and final release state

The pinned Contracts revision is consumed through the lockfile and exposes the required archive contract. The main21 clean-target journey imported 24 applications and 24 metahubs, restored 25 publication links and one application link, verified 24 durable metahub maps, 58 entity maps, PlayCanvas project/scene/checksum maps and runtime data, then exercised the imported MMOOMM and Ringo surfaces. The tested candidate was generated from the current local Platformo worktree and pushed MMOOMM product revision; it is not yet the final archive from published Platformo commits. MS15 in the implementation checklist owns that release gate. MMOOMM extraction and evidence context is in [MMOOMM Extraction Testing and Evidence](./mmoomm-extraction-testing.md); the narrower metahub snapshot flow is in [Snapshot Export & Import](../guides/snapshot-export-import.md).
