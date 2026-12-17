import { defineConfig } from 'vitest/config'

export default defineConfig({
    test: {
        include: [
            'tools/testing/e2e/support/mmoomm-shadow/*.test.ts',
            'tools/testing/e2e/support/mmoomm-mvp-plus-suite/*.test.ts',
            'tools/testing/e2e/support/mmoommScriptAssetsProof.test.ts'
        ],
        environment: 'node'
    }
})
