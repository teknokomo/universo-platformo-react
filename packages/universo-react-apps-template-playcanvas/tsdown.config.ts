import { defineConfig } from 'tsdown'

export default defineConfig({
    entry: { index: 'src/index.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    external: ['react', 'react-dom', '@playcanvas/pcui', '@playcanvas/pcui/styles']
})
