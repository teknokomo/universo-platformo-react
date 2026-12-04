import { defineConfig } from 'tsdown'

export default defineConfig({
    entry: {
        index: './src/index.ts',
        'index.browser': './src/index.browser.ts',
        optimisticCrud: './src/optimisticCrud.ts',
        'env/index': './src/env/index.ts',
        'env/index.browser': './src/env/index.browser.ts',
        'ui-utils': './src/ui-utils/index.js',
        'rate-limiting': './src/rate-limiting/index.ts',
        'captcha/index': './src/captcha/index.ts',
        'auth/index': './src/auth/index.ts',
        'vlc/index': './src/vlc/index.ts',
        'validation/codename': './src/validation/codename.ts',
        'validation/identity': './src/validation/identity.ts',
        'database/index': './src/database/index.ts',
        'serialization/playCanvasRuntimeManifest': './src/serialization/playCanvasRuntimeManifest.ts'
    },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    // External dependencies that should not be bundled
    // lodash and moment are kept external to avoid CommonJS runtime helpers
    external: ['lodash', 'moment']
})
