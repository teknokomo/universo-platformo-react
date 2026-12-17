# @universo-react/apps-template-playcanvas

The generic full-window PlayCanvas surface rendered inside the authenticated application runtime. It contributes one React component and one canvas; it does not create a React root, app providers, engine instance, or product-specific behavior.

Import `@universo-react/apps-template-playcanvas/styles.css` once from the host application's entry point to apply the responsive surface styles.

`PlayCanvasApplicationRuntime` exposes toolbar, navigation, panel, overlay, status, viewport, canvas, and root DOM slots to a caller-provided `onMount` callback. The callback must return a disposer; the component calls it once when the surface unmounts. The caller owns the engine/game lifecycle and must remove any DOM or listeners it adds through that disposer.

All landmark and fullscreen labels are caller supplied so the host can use its existing i18n context. The fullscreen action first attempts the browser Fullscreen API from the user's click. If the API is unavailable or denies the request, the surface switches to a fixed-viewport CSS fallback. The native accessible button is present immediately and remains in use if PCUI or its styles fail to load; PCUI is loaded lazily as a DOM-only dependency.

The package intentionally does not import MUI, PlayCanvas Editor code, MMOOMM product code, authentication/query/i18n providers, or runtime engine/network packages. The host renders this component inside its current React tree and supplies any product extension through `onMount`.
