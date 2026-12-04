# @universo-react/playcanvas-host

Generic PlayCanvas canvas lifecycle and published script host for Universo Platformo applications.

## Package boundary

This package owns browser-side engine lifecycle, resize and camera input forwarding, the host bridge, and published script loading. It verifies script artifact hashes before import and cleans up the engine, event listeners, observers, and product adapter on teardown. Product gameplay stays in the product adapter.

The host contract comes from `@teknokomo/platformo-react-contracts/playcanvas/host`. Engine primitives come from `@universo-react/playcanvas-engine`; neutral runtime manifest types come from `@universo-react/types`.

## Public API

-   `createPlayCanvasHostRuntime` creates a host with `start()` and `destroy()` lifecycle methods.
-   `PlayCanvasHostRuntimeOptions` accepts the canvas, container, versioned adapter, optional published scripts, diagnostics, and lifecycle callbacks. Callers that must check WebGL2 before constructing a product adapter can pass that result through `webgl2Available`; otherwise the host probes WebGL2 on a detached 1×1 canvas and best-effort releases the probe context through the optional `WEBGL_lose_context` extension.
-   `PLAYCANVAS_HOST_CONTRACT_VERSION` and the `PlayCanvasHostAdapter`, bridge, intent, participant, scene object, script entity, and vector types define the neutral adapter boundary.
-   Script loading, SHA-256 verification, adapter bridge helpers, canvas identity, and vector utilities are exported from the package entry point.

## Minimal lifecycle

```ts
import { createPlayCanvasHostRuntime } from '@universo-react/playcanvas-host'

const host = createPlayCanvasHostRuntime({ canvas, container, adapter })
await host.start()
// When the widget unmounts:
host.destroy()
```

The adapter must match `PLAYCANVAS_HOST_CONTRACT_VERSION`. Script names must be unique, and every script artifact must pass its manifest SHA-256 check before the host imports it.

## Build and test

Build the engine before the host when building packages individually:

```bash
pnpm --filter @universo-react/playcanvas-engine build
pnpm --filter @universo-react/playcanvas-host build
pnpm --filter @universo-react/playcanvas-host test
pnpm --filter @universo-react/playcanvas-host lint
```
