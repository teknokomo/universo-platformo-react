---
description: Distinguish the authenticated full-window PlayCanvas application renderer from the bounded generic MUI canvas widget.
---

# MMOOMM PlayCanvas Application Runtime

> **Acceptance status:** The 2026-12-20 clean-target run `mmoomm-pa8-20261220-06` passed 2/2 against the dedicated authenticated PlayCanvas renderer. It verified the imported full-window runtime, two independently authenticated users with shared ship movement/control, lease fencing, reconnect, keyboard and responsive checks, no page-level horizontal overflow, and the embedded Ringo participant list. The candidate corresponds to Platformo commit `2251b9c332a92dbe7a565313fac6190fd096ff62` and MMOOMM revision `ef4fa2589c2682c4aca457442867f4d5f5ef1320`; the open draft PRs must merge before release regeneration.

![English desktop capture of the authenticated full-window MMOOMM PlayCanvas runtime.](../.gitbook/assets/mmoomm-mvp-plus/full-window-runtime-en.png)

## Select the application renderer

The effective application layout selects <code>templateKey: playcanvas</code> to use the full-window application surface. This is an application runtime renderer key. It is distinct from the <code>PlayCanvas</code> metahub template, which controls metahub authoring presets. Selecting the application renderer does not embed MMOOMM inside the dashboard.

The authenticated Platformo application route remains the host. It resolves the effective layout, application and workspace context, runtime manifest, and trusted PlayCanvas adapter. The <code>@universo-react/apps-template-playcanvas</code> package contributes a React component with a canvas and host-owned DOM slots; it does not create another React root, authentication provider, game server, or product-specific runtime. Platformo owns the canvas/engine lifecycle and supplies the fullscreen control, theme, locale, and narrow host capabilities.

The MMOOMM browser UI is a separate product artifact from the MMOOMM PlayCanvas repository. The host validates its descriptor and SHA-256 before importing the ESM module, then mounts its PCUI-based DOM controls into the supplied slots. The product UI receives explicit host clients for supported operations, such as Ringo; it does not receive Platformo credentials or own the authenticated API.

## Keep the generic MUI widget boundary

The generic PlayCanvas canvas widget in <code>apps-template-mui</code> remains a bounded widget inside a MUI dashboard layout. It uses the shared PlayCanvas host for a canvas embedded in that widget and continues to serve ordinary applications that choose that interaction model.

The MMOOMM full-window route is a separate application renderer. It fills the application runtime surface and hosts MMOOMM's navigation, windows, and PCUI controls beside the canvas. Keeping these two surfaces separate preserves the existing MUI widget contract while allowing MMOOMM to use its dedicated game workspace.

| Surface                                             | Owner             | Scope                                                           |
| --------------------------------------------------- | ----------------- | --------------------------------------------------------------- |
| <code>apps-template-playcanvas</code>               | Platformo React   | Generic full-window application surface and lifecycle slots.    |
| MMOOMM browser UI artifact                          | MMOOMM PlayCanvas | Product windows, controls, localized UI, and PCUI presentation. |
| PlayCanvas widget in <code>apps-template-mui</code> | Platformo React   | Bounded canvas widget inside a generic MUI dashboard.           |

See [PlayCanvas Metahub Template](./playcanvas-template.md), [Multiplayer Realtime](./multiplayer-realtime.md), and [MMOOMM Extraction Testing and Evidence](./mmoomm-extraction-testing.md) for adjacent boundaries and evidence requirements.
