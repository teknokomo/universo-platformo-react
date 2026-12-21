---
description: Share one authenticated Ringo service across provider and consumer applications through explicitly authorized links.
---

# Shared Ringo Provider Applications

> **Acceptance status:** The 2026-12-20 clean-target run `mmoomm-pa8-20261220-06` passed the 2/2 Playwright gate. It verified standalone and embedded Ringo messaging, attachment download, shared conversation state, localized mission/organization events, and the imported MMOOMM runtime. The embedded participant list rendered the external-auth user without a load error. Platformo commit `2251b9c332a92dbe7a565313fac6190fd096ff62` and MMOOMM revision `ef4fa2589c2682c4aca457442867f4d5f5ef1320` are in open draft PRs; regenerate the release archive after they are merged. See [Suite Archive Import](./suite-archive-import.md).

![English-language clean-import capture of the standalone Ringo conversation and attachment round-trip.](../.gitbook/assets/mmoomm-mvp-plus/ringo-roundtrip-en.png)

The capture is cropped to the conversation area; the participant panel is outside the image.

## One service, several application surfaces

Ringo conversations and provider links are handled by the shared Platformo applications backend. A provider is an Application selected for Ringo use; a consumer Application connects to that provider and can present Ringo inside its own user experience. This avoids embedding a separate messaging backend in each product.

The authenticated consumer panel is hosted in the existing Messenger application shell and reuses its MUI runtime surface. MMOOMM has a separate PlayCanvas communications window. Platformo injects a narrow Ringo client into that product UI, and the client calls the same authenticated Ringo API. The MMOOMM artifact does not receive a user token or open a second backend connection of its own.

The embedded participant-list parser accepts standard RFC UUID versions for externally managed authentication users, including UUID v4. Platformo-managed identifiers continue to use UUID v7 at their persistence boundaries.

## Authorize a provider link

An Application manager can search the provider Applications available to them and connect one from the consumer surface. The backend checks **owner** or **admin** access to both the consumer and provider Applications. When a provider uses workspaces, the selected provider workspace must also be available to the acting user. An Application cannot link itself as its own provider.

A link is scoped to the consumer Application and workspace and to the provider Application and, when applicable, provider workspace. It grants the Ringo capability represented by that link; it is not a general permission to read the provider's other Application data. Managers can revoke the link.

Conversation, participant, and message endpoints require an authenticated request and resolve the Application/workspace from the request context. The server rechecks access and conversation membership for each operation. Message requests carry a UUID v7 idempotency key, and history is returned in bounded pages.

## API surface

The authenticated routes are under <code>/applications/:applicationId/ringo/</code>. They include provider discovery and linking, conversation creation/listing, participant operations, and paged message read/send operations. The consumer UI calls these routes through the existing Platformo API client.

Messages may include bounded, authenticated attachments. The server validates supported media types and size, persists the attachment with its message, and provides an authorized download; both clients verify the returned bytes against SHA-256. Mission and organization system events use typed server-authored messages. They are localized and read-only in both client surfaces, so a user cannot forge them through the message API.

For the Messenger application and its shared runtime, see [Messenger App Template](./messenger-app-template.md). For the separate MMOOMM renderer and injected client boundary, see [MMOOMM PlayCanvas Application Runtime](./mmoomm-playcanvas-application-runtime.md).
