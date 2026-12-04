import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, mergeConfig } from 'vitest/config'

import baseConfig from '../../tools/testing/frontend/vitest.base.config'
import { loadTsconfigAliases } from '../../tools/testing/frontend/loadTsconfigAliases'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(__dirname, 'src')
const utilsOptimisticCrudSrcFile = path.resolve(__dirname, '../universo-react-utils/src/optimisticCrud.ts')
const modulesEngineSrcFile = path.resolve(__dirname, '../universo-react-modules-engine/src/index.ts')
const playcanvasHostSrcFile = path.resolve(__dirname, '../universo-react-playcanvas-host/src/index.ts')
const tsconfigAliases = loadTsconfigAliases(path.resolve(__dirname, 'tsconfig.json'), __dirname)
const coverageEnabled = process.env.VITEST_COVERAGE !== 'false'
const enforceCoverageThresholds = process.env.VITEST_ENFORCE_COVERAGE === 'true'

export default mergeConfig(
    baseConfig,
    defineConfig({
        root: __dirname,
        resolve: {
            alias: {
                '@universo-react/utils/optimistic-crud': utilsOptimisticCrudSrcFile,
                '@universo-react/modules-engine': modulesEngineSrcFile,
                '@universo-react/playcanvas-host': playcanvasHostSrcFile,
                ...tsconfigAliases,
                '@': srcDir
            }
        },
        test: {
            globals: true,
            // The MUI workspace suites are CPU- and memory-heavy. Parallel files
            // starve happy-dom and turn otherwise valid interactions into timeouts.
            fileParallelism: false,
            maxWorkers: 1,
            include: ['src/**/*.{test,spec}.{ts,tsx}'],
            exclude: ['dist/**', 'node_modules/**'],
            coverage: {
                enabled: coverageEnabled,
                reporter: ['text', 'json-summary'],
                reportsDirectory: path.resolve(__dirname, 'coverage'),
                include: ['src/**/*.{ts,tsx}'],
                exclude: ['src/**/__tests__/**', 'src/**/__mocks__/**'],
                ...(enforceCoverageThresholds
                    ? {
                          thresholds: {
                              statements: 70,
                              branches: 70,
                              functions: 70,
                              lines: 70
                          }
                      }
                    : {})
            }
        }
    })
)
