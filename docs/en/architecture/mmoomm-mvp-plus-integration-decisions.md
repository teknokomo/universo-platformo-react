---
description: Record the ownership, trust boundaries, and accepted revision evidence for the MMOOMM MVP Plus integration.
---

# MMOOMM MVP Plus Integration Decisions

**Status:** Implementation is in progress; final publication and archive handoff remain open.
**Scope:** Platformo React, MMOOMM PlayCanvas, and Platformo React Contracts.

## Source revision matrix

| Repository                | Current revision                                       | Status and evidence                                                                                                                                          |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Platformo React           | Base commit `60cb624c6d6933add1fbcd82f0bfea2d4fc902a0` | The local integration worktree contains uncommitted changes. The `main-21` clean-target journey passed, but this worktree is not yet a publishable revision. |
| MMOOMM PlayCanvas         | `3930b0cedca4ed74e752fbe572d0037ab25f0a11`             | The commit is pushed to its feature branch; focused product checks and the `main-21` multiplayer journey passed. Merge and release remain pending.           |
| Platformo React Contracts | `6bd33b10a2717ce5e5193296ed2f0b815de20116`             | Published Ringo v2 contract; Platformo pins this exact SHA in its consumers and lockfile.                                                                    |

A source commit, trusted product inventory, browser adapter digest, browser-UI digest, archive checksum, and schema fingerprint identify different artifacts. The final archive must be rebuilt after publishing the implementation revisions.

## Ownership and runtime boundaries

-   Platformo owns `@universo-react/apps-template-playcanvas`, the authenticated `/a/:applicationId` route, renderer selection, host identity and authorization, persistence, and the trusted product artifact registry.
-   MMOOMM owns `packages/mmoomm-browser-ui`, product behavior, room policy, and product acceptance scenarios. Its browser UI is a separately hashed ESM artifact loaded only after the authenticated host validates its trusted descriptor and SHA-256.
-   The full-window UI receives Ringo and exploration through narrow host capabilities. Ringo history is shared through its provider application. Exploration commands use UUID v7 idempotency keys; the server resolves the active ship, control lease, workspace, and authoritative position.
-   Contracts owns serializable product-neutral source locks, renderer metadata, UI-extension manifests, and schema descriptor/fingerprint rules. It does not own React or PCUI components or MMOOMM game fields.
-   MMOOMM owns its canonical Colyseus schema. Client/server schema maps and fingerprints are checked against that product descriptor.
-   The application renderer key `playcanvas`, the metahub template codename `playcanvas`, and `/a/:applicationId` are distinct identifiers. Metahub schema and template versions remain unchanged.

## Domain data and persistence

Use the existing PlayCanvas metahub template and Object, Set, and Enumeration presets for authored world, station, gate, ship, item, recipe, mission, and skill definitions. Use Object `recordBehavior` and existing posting/Ledger capabilities for records with lifecycle or accounting needs. Add a custom entity type only when the existing presets cannot express a required capability.

| Layer                | MMOOMM data owned at this layer                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Metahub              | Canonical definitions, relationships, module policy, synthetic world topology, station/gate/resource/recipe/mission/skill definitions, and default layouts.                                                                    |
| Application settings | Enabled worlds, economy rates, capacity limits, access policy, onboarding defaults, and renderer settings.                                                                                                                     |
| Workspace            | Player and organization state, ship ownership/world, inventory, fittings, wallet/orders, missions, production, factories, shipments, membership, and activity. Host authorization separates private and shared records.        |
| Platformo host       | Verified identity/permissions, request-scoped RLS, generic Object/Ledger persistence, command receipts, durable outbox, and authenticated realtime. Product policy validates transitions and receives no general `DbExecutor`. |

Game-domain records use the generic Object/Ledger stores rather than duplicate MMOOMM tables. The host-owned outbox stores bounded event envelopes and retry/lease metadata. Its migration does not change metahub schema or template versions.

## Command and outbox flow

Authenticated runtime commands carry strict UUID v7 operation IDs and are scoped to the application, workspace, actor, active ship, and product policy resolved by the host. Domain mutations, receipts, and optional outbox events share the request transaction. The bounded outbox validates events and delivers only to the authorized room; offline delivery is deferred. The room checks persisted versions and lease fencing for every movement intent.

The `main-21` clean-target journey verified two authenticated clients, authoritative shared movement, control-lease fencing, actor-private state isolation, reconnect with lease continuity, and idempotent command replay with exactly one receipt and one delivered outbox event. It did not simulate a process crash and room reconstruction.

## Full-window PlayCanvas renderer

Platformo owns the existing authenticated React route, renderer lifecycle, canvas, host context, and narrow DOM slots. `@universo-react/apps-template-playcanvas` does not create a second React root, authentication provider, game server, or product runtime. MMOOMM supplies an independent PCUI DOM artifact without React or ReactDOM; the host verifies its trusted descriptor and exact SHA-256 before import.

The generic PlayCanvas widget in `apps-template-mui` remains a bounded MUI dashboard widget. MMOOMM uses the dedicated full-window renderer. The captured `main-21` browser journey confirmed the full-window runtime, PCUI controls, and absence of the retired MUI-embedded MMOOMM surface. See [MMOOMM PlayCanvas Application Runtime](../platform/mmoomm-playcanvas-application-runtime.md).

## Version axes and current integration evidence

| Boundary                | Current value | Rule                                                                                         |
| ----------------------- | ------------- | -------------------------------------------------------------------------------------------- |
| Platformo host contract | `3`           | Change only for an incompatible host-facing contract change.                                 |
| Browser adapter ABI     | `3`           | Separate from the host contract version.                                                     |
| MMOOMM package manifest | `0.1.0`       | Package manifest version; distinct from release labels and metahub schema/template versions. |
| MMOOMM network protocol | `2`           | Change only for incompatible room messages or Schema changes.                                |
| MMOOMM policy version   | `1`           | Product behavior contract.                                                                   |
| PCUI                    | `6.1.4`       | Product UI uses the DOM component API and does not bundle another React runtime.             |
| Suite archive boundary  | Separate      | Archive format and integrity manifest are independent from metahub schema/template versions. |

Candidate `mmoomm-critical-20261214-main-21/suite-export.zip` is 756,038 bytes with SHA-256 `a572660011a1cad94d7ccd43966ef8eaa516f52f0c57c938ad3c1b949a816f97`. It contains 24 applications and 24 metahub snapshots. ZIP CRC and all 48 manifest file sizes and SHA-256 values pass independent validation; the clean-target import and primary gameplay/multiplayer Playwright journey passed 2/2. This candidate was generated from the local Platformo worktree and the pushed MMOOMM revision; the final archive must be regenerated and validated after publishing the Platformo implementation revisions.

## Import identity and trust

Archive inspection treats content as inert data and never executes archived modules. Product source enters Platformo only through the trusted adapter pinned to an exact revision and validated protocol, schema fingerprint, and SHA-256 inventory. Scene JSON remains the sole PlayCanvas script-binding authority; duplicate and orphan bindings fail closed.

Preserve an archived UUID only when it is collision-free in the target. Otherwise require a complete explicit mapping to UUID v7 values and rewrite all declared references before activation. Reject duplicate or unresolved identifiers, missing source locks, unsupported modules, invalid asset paths, and incomplete application dependencies. Never merge by display name or silently overwrite target data.

## Acceptance and remaining release gate

The `main-21` clean-target gate imported the suite through `inspect -> preview -> explicit apply`, verified the 24-application/24-metahub graph, durable restore maps, and trusted PlayCanvas restore, and exercised standalone and embedded Ringo, gameplay, two-user movement/control, reconnect, and idempotent receipt/outbox behavior.

Final publication of the scoped implementation commits, regeneration of the suite ZIP from published revisions, independent archive inventory/hash validation, and a short clean-target smoke remain open. No hosted data is reset; only the disposable local E2E database is cleared. See [Suite Archive Import](../platform/suite-archive-import.md) for the import steps.
