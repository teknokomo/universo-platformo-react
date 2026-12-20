---
description: User and architecture guide to the authenticated full-window PlayCanvas MMOOMM runtime and its source-backed Ringo and exploration slices.
---

# MMOOMM Full-Window PlayCanvas Runtime

> **Scope and evidence.** This page describes the runtime architecture. The fresh candidate `mmoomm-pa8-20261220-06` passed the 2026-12-20 clean-target import and primary gameplay/multiplayer browser journey. Final publication and a ZIP regenerated from the merged Platformo revision remain open.

![English desktop evidence capture of the full-window PlayCanvas renderer with PCUI controls.](../.gitbook/assets/mmoomm-mvp-plus/full-window-runtime-en.png)

## What the user opens

Open the MMOOMM application from the authenticated **Applications** area in Platformo. When its effective application layout selects the `playcanvas` renderer and contains a fail-closed runtime manifest, Platformo opens the application at `/a/:applicationId` in its full-window runtime surface. Use **Return to Platformo** to go back to the application list.

The application layout renderer key `playcanvas` is distinct from the built-in Metahub template codename `playcanvas`. They currently share a spelling but represent separate configuration layers.

The game surface occupies the application runtime instead of rendering the game in the MUI dashboard's bounded canvas widget. The Platformo React application remains the host: it owns the authenticated route, application and workspace context, PlayCanvas canvas lifecycle, and the trusted runtime loaders. The MMOOMM browser UI is a separate product artifact mounted beside the canvas in the host-owned runtime surface. It is not a second MUI application or a second React root.

The left navigation rail opens workspace windows. The current source defines these windows:

| Window         | When it is available                                           |
| -------------- | -------------------------------------------------------------- |
| Overview       | Always, when the product UI has a valid runtime snapshot.      |
| Controls       | When the runtime snapshot contains actions.                    |
| Systems        | When the runtime snapshot contains system panels with choices. |
| Production     | When the runtime controller supplies the production dialog.    |
| Missions       | When the runtime controller supplies the missions dialog.      |
| Exploration    | When Platformo provides the exploration host capability.       |
| Telemetry      | When the runtime snapshot exposes visible HUD items.           |
| Communications | When the runtime has alerts or Platformo provides Ringo.       |

Windows can be opened, closed, minimized, maximized, moved, and resized. The interface has English and Russian strings and follows the host's selected light or dark theme. Availability of a window does not mean every gameplay system listed in the broader plan is complete; most windows render a typed model supplied by the trusted runtime controller.

## Current user-facing slices

### Communications and Ringo

In **Communications**, a user can see Ringo providers linked to the application, start a conversation with an available provider, browse conversations and message history by pages, and send a message. The panel periodically refreshes while visible and uses a stable operation key for a safe retry if the server response is lost.

Provider linking and conversation participant administration are not part of this MMOOMM panel. The Platformo Ringo API has provider and participant operations, but this UI does not expose provider setup, participant invitations, or membership management. A user can read and send in a conversation only when the authenticated Platformo backend authorizes that user for the application, workspace, provider, and conversation.

If no provider is linked, the panel shows an empty state. If Ringo is unavailable, its failure is shown inside Communications and does not itself prevent the game surface from starting.

### Exploration

In **Exploration**, use **Scan nearby space** to request a scan and **Refresh journal** to reload recorded discoveries. The server can return a new discovery, an existing discovery, no signal, a control-required response, or a cooldown. New entries show a localized name, the recorded experience reward, and a timestamp.

Scanning requires an owned ship with a current, unexpired control lease. The server obtains the ship's current world from its platform record and its live position from the matching authoritative Colyseus room. The browser sends an empty scan payload: it does not choose coordinates, a ship, or a discovery site. The server applies the current exploration policy and a three-second cooldown, then records a discovery once in the scoped journal.

This is a bounded first exploration slice. The current ship model does not provide an installed-scanner equipment check, and the journal's experience value is not a complete skill or level-progression system. The scan policy is a small source-defined discovery set, not a general authored star-map service.

## Runtime ownership and trust boundary

| Part                                                                            | Owner             | Responsibility                                                                                                                   |
| ------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Generic `apps-template-playcanvas` renderer and authenticated application route | Platformo React   | Selects the renderer, supplies host context, owns the PlayCanvas surface and lifecycle, and serves trusted artifacts.            |
| MMOOMM `packages/mmoomm-browser-ui` artifact                                    | MMOOMM PlayCanvas | Renders product windows and controls using bundled PCUI DOM controls and product-owned presentation code.                        |
| Runtime controller and product policy                                           | MMOOMM PlayCanvas | Supplies validated controls, panels, dialogs, HUD, alerts, and product policies through versioned contracts.                     |
| Authenticated APIs and durable state                                            | Platformo React   | Resolves the current user, application, workspace, permissions, runtime scope, database access, and host-side command execution. |

The browser UI is loaded only after the host resolves the published runtime manifest and its browser-UI descriptor. The host checks the artifact descriptor and SHA-256 of the fetched bytes before importing the ESM module. The browser-UI hash is distinct from the PlayCanvas adapter hash. The product artifact bundles PCUI and its styles; it does not bundle React, host credentials, user identity, or direct network access.

The host injects narrow clients for Ringo and exploration. Product UI calls those clients; the host clients use Platformo's authenticated API session. The product artifact never receives an access token or chooses an actor identity; the supported API path is through the injected host clients rather than product-owned service calls. Missing or invalid trusted runtime data fails closed instead of silently loading an anonymous public MMOOMM surface.

```mermaid
sequenceDiagram
    actor Player
    participant UI as MMOOMM PCUI artifact
    participant Host as Platformo runtime host
    participant API as Authenticated Platformo API
    participant State as Platformo database / live Colyseus room
    Player->>UI: Open Ringo or Exploration window
    UI->>Host: Call injected host capability
    Host->>API: Send request with application and resolved workspace context
    API->>State: Resolve user and permissions; execute scoped operation
    State-->>API: Authorized result
    API-->>Host: Typed response
    Host-->>UI: Return product-safe data
```

## Identity, workspace, and command rules

Platformo resolves the authenticated user and the effective workspace for the application runtime. A workspace identifier sent as request context is checked by the backend; it is not proof of access. The backend uses request-scoped database access and applies application/workspace permissions. MMOOMM command handling also binds the request to the application and runtime widget/scope resolved by the trusted runtime manifest.

For MMOOMM runtime commands, the browser client sends a strict versioned envelope with a UUID v7 `operationId`, `scope: "runtime"`, a registered command name, and a command-specific payload. The `Idempotency-Key` header must match `operationId`. The backend derives the actor, current workspace, and runtime scope from authenticated request and host state; it does not accept those values, ship position, or world selection from the product UI. Reusing an operation ID for the same logical operation allows safe replay handling; reusing it with different command content is rejected.

The exploration scan command is intentionally small:

```json
{
    "contractVersion": 1,
    "operationId": "<UUIDv7>",
    "scope": "runtime",
    "commandName": "mmoomm.exploration.scan",
    "payload": {}
}
```

Ringo requests use authenticated application routes under `/api/v1/applications/:applicationId/ringo/...`. The backend requires authentication, resolves application and workspace context, uses the request-scoped executor, and checks provider/conversation access. Message history and conversations are cursor-paged. The UI sends a UUID v7 idempotency key for message submission and reuses the pending key when retrying that submission.

## Implemented source versus plan-level work

The following capabilities are present in the inspected source and are described here as source-backed slices:

-   The authenticated `playcanvas` application renderer and full-window host path.
-   A separate MMOOMM browser-UI ESM artifact with integrity verification, a navigable window workspace, and rendering of controller-provided actions, panels, dialogs, HUD, and alerts.
-   Host-injected, authenticated Ringo and exploration clients.
-   Ringo provider discovery, conversation creation/listing, paged history, message send, and server-side authorization/idempotency support.
-   Exploration scan and journal UI, server-derived current position, control-lease checks, cooldown, and persistent first-discovery recording.

The main21 candidate has passed the generated-suite clean import and the two-user/multi-browser primary journey. This is local candidate evidence; it does not establish a public release or replace the final clean import from published Platformo revisions.

The main21 journey exercised the MVP Plus core loops for gate travel/recovery, fitting and cargo, trade/logistics, remote production, mission completion, organization membership, skills, repair, and structure placement using the imported suite. The product remains an MVP Plus: it does not include planetary surface landing or a complete NPC/combat simulation. The separate suite-generation workflow is described in [Suite Archive Import](../platform/suite-archive-import.md).

## Source map

| Concern                                             | Repository        | Source locations                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Renderer dispatch and return navigation             | Platformo React   | `packages/universo-react-applications-frontend/src/pages/ApplicationRuntime.tsx`; `packages/universo-react-applications-frontend/src/pages/application-runtime/PlayCanvasApplicationHost.tsx`                                                                                                              |
| Browser-UI artifact validation and import           | Platformo React   | `packages/universo-react-applications-frontend/src/pages/application-runtime/mmoommBrowserUiArtifact.ts`; `packages/universo-react-applications-backend/src/controllers/runtimePlayCanvasController.ts`                                                                                                    |
| PCUI window workspace and snapshot rendering        | MMOOMM PlayCanvas | `packages/mmoomm-browser-ui/src/createMmoommBrowserUi.ts`; `packages/mmoomm-browser-ui/src/browser-ui.css`                                                                                                                                                                                                 |
| Ringo UI and runtime controller                     | MMOOMM PlayCanvas | `packages/mmoomm-browser-ui/src/ringoPanel.ts`                                                                                                                                                                                                                                                             |
| Ringo host client, routes, and authorization        | Platformo React   | `packages/universo-react-applications-frontend/src/pages/application-runtime/ringoClient.ts`; `packages/universo-react-applications-backend/src/routes/ringoRoutes.ts`; `packages/universo-react-applications-backend/src/controllers/ringoController.ts`                                                  |
| Exploration UI and product policy                   | MMOOMM PlayCanvas | `packages/mmoomm-browser-ui/src/explorationPanel.ts`; `packages/server-policy/src/explorationPolicy.ts`                                                                                                                                                                                                    |
| Exploration host client, command, and durable store | Platformo React   | `packages/universo-react-applications-frontend/src/pages/application-runtime/explorationClient.ts`; `packages/universo-react-applications-backend/src/services/runtimeMmoommExplorationCommandService.ts`; `packages/universo-react-applications-backend/src/persistence/runtimeMmoommExplorationStore.ts` |

## Related pages

-   [Applications](../platform/applications.md)
-   [PlayCanvas Metahub Template](../platform/playcanvas-template.md) — this documents the Metahub template, not the full-window application renderer.
