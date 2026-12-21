---
description: Source-backed MMOOMM MVP Plus runtime capabilities and acceptance boundaries.
---

# MMOOMM MVP Plus Runtime Support

## Scope and evidence

The Platformo and MMOOMM source trees contain the product UI, PlayCanvas widget controllers, server policies, runtime command services, authoring data, and persistence adapters described here. Candidate `mmoomm-pa8-20261220-06` passed the 24-application/24-metahub generator and clean-target import gates on 2026-12-20 (2/2 each). The runtime journey includes the embedded Ringo participant fix for externally managed auth UUIDs. The tested source corresponds to Platformo commit `2251b9c332a92dbe7a565313fac6190fd096ff62` and MMOOMM revision `ef4fa2589c2682c4aca457442867f4d5f5ef1320`; the open draft PRs must merge before regenerating the release ZIP from `main`.

![English desktop capture of the imported MMOOMM PlayCanvas workspace.](../.gitbook/assets/mmoomm-mvp-plus/full-window-runtime-en.png)

MMOOMM owns its game policies, world data, and separate PCUI browser UI. Platformo owns the authenticated application route, renderer host, identity and permissions, host capabilities, persistence, and trusted product-artifact verification. The product UI uses host-injected clients and does not own credentials or call the authenticated APIs directly.

## Implemented supporting systems

-   **Onboarding and flight:** Pilot profile and setup, starter ship and world choices, tutorial steps, flight controls, HUD state, and camera settings.
-   **Navigation and gates:** Server-authoritative world and gate state, with reserve, commit, arrival, recovery, and state-eligible cancellation steps.
-   **Ship operations and economy:** Fitting validation and presets, cargo transfers, station inventory, configured buy and sell actions, and mining policy.
-   **Production and logistics:** Recipe-chain plans, production jobs, remote factory operations, material transfers, and shipment lifecycle actions.
-   **Missions and organizations:** Mission progress and rewards, mission journal, organization membership and invitations, roles, and shared-resource actions.
-   **Exploration and communications:** Server-validated nearby scans and discovery history, plus optional Ringo conversations through a host-provided messaging capability.
-   **Progression and world operations:** Pilot skills, ship integrity and repair records, structure placement, and a paginated activity view.

These are implemented code paths across the product and host worktrees. Their presence does not establish that every capability has passed integrated runtime acceptance. For example, ship integrity records do not claim a full combat-damage simulation, and structure placement does not provide planetary surface movement.

## Mission decline, abandonment, and journal

The mission board exposes **Decline** while a mission is `available` and **Abandon** while it is `accepted`. The server permits abandonment only before the objectives are complete; if progress has reached its target, the command conflicts and the pilot must claim the reward. Each decline or abandon command includes the expected mission revision, so stale or otherwise ineligible transitions are rejected.

On a successful decline or abandonment, the runtime updates the player mission to `declined` or `abandoned` and appends a mission-journal entry. Journal events also cover acceptance, objective completion, and reward claims. Each entry records the pilot, mission, event type, localized English and Russian message, progress values, and occurrence time. The PlayCanvas mission widget displays the returned journal entries with timestamps.

## Responsive layout and browser acceptance

The `mmoomm-pa8-20261220-06` browser journey passed English/Russian, light/dark, desktop/tablet/mobile runtime checks, keyboard focus, and no page-level horizontal overflow. The acceptance uses the current imported product runtime and does not claim mechanics that are not described above.

The clean import and local candidate acceptance are verified; public release publication and final ZIP regeneration remain open. See [MMOOMM PlayCanvas application runtime](../platform/mmoomm-playcanvas-application-runtime.md) and [MMOOMM extraction testing and evidence](../platform/mmoomm-extraction-testing.md) for the host boundary and final acceptance gates.
