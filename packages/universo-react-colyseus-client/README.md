# @universo-react/colyseus-client

Workspace wrapper for `@colyseus/sdk@0.17.43`.

The package re-exports the public Colyseus JavaScript/TypeScript client SDK API and adds generic client-side helpers for movement intents, double-click activation, and snapshot interpolation.

```ts
export * from '@colyseus/sdk'
```

The upstream SDK can run in browser and Node-compatible environments, but the metahub package registry currently exposes this wrapper as a client/browser-targeted runtime package.

## Schema Runtime Compatibility

The wrapper declares `@colyseus/schema@4.0.31` directly. The root PNPM override and the core frontend Vite dedupe/prebundle configuration keep SDK internals and direct Schema imports on one physical browser runtime. Focused tests cover golden encode/decode bytes, collections, incremental `StateView` growth, `ArraySchema` reindex/append patches, physical module resolution and a real browser bundle single-copy audit.
