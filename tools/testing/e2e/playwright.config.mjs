import path from 'path'
import { fileURLToPath } from 'url'
import { defineConfig } from '@playwright/test'
import { loadE2eEnvironment, repoRoot, storageStatePath } from './support/env/load-e2e-env.mjs'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const env = loadE2eEnvironment()
const setupPattern = /.*setup\/auth\.setup\.ts/
const matrixPattern = /.*matrix\/.*\.spec\.ts/
const generatorPattern = /.*generators\/.*\.spec\.ts/
const mmoommFullWindowRuntimePattern = /.*mmoomm-full-window-runtime\.spec\.ts/

export default defineConfig({
    testDir: path.resolve(currentDir, 'specs'),
    // MMOOMM runtime acceptance now targets the full-window PlayCanvas
    // template. Retired MUI proofs stay tagged for historical reference but
    // must never produce current Playwright evidence.
    grepInvert: /@legacy-mui/,
    timeout: 120_000,
    fullyParallel: false,
    forbidOnly: Boolean(process.env.CI),
    retries: process.env.CI ? 1 : 0,
    failOnFlakyTests: true,
    // MMOOMM fixture specs import the same canonical snapshot into one
    // dedicated database. File-level parallelism races the shared metahub
    // names and publication state, so the gate runs one worker everywhere.
    workers: 1,
    outputDir: path.resolve(repoRoot, 'test-results'),
    reporter: [
        ['list'],
        ['html', { open: 'never', outputFolder: path.resolve(repoRoot, 'playwright-report') }],
        ['json', { outputFile: path.resolve(repoRoot, 'test-results/playwright-results.json') }]
    ],
    use: {
        baseURL: env.baseURL,
        browserName: 'chromium',
        headless: true,
        ignoreHTTPSErrors: true,
        actionTimeout: 30_000,
        navigationTimeout: 60_000,
        locale: 'en-US',
        timezoneId: 'UTC',
        colorScheme: 'light',
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
        // Chromium 145 gates loopback requests made by the isolated
        // PlayCanvas artifact behind Local Network Access. Grant the
        // permission in the dedicated local/E2E browser context so the
        // realistic editor flow exercises the application rather than a
        // browser-level prompt that headless Chromium cannot render.
        permissions: ['local-network-access'],
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
        testIdAttribute: 'data-testid',
        viewport: {
            width: 1440,
            height: 900
        },
        launchOptions: {
            args: ['--disable-dev-shm-usage']
        }
    },
    expect: {
        timeout: 20_000
    },
    projects: [
        {
            name: 'setup',
            testMatch: setupPattern
        },
        {
            name: 'chromium',
            dependencies: ['setup'],
            testIgnore: [setupPattern, matrixPattern, generatorPattern],
            use: {
                storageState: storageStatePath
            }
        },
        {
            name: 'firefox',
            dependencies: ['setup'],
            testMatch: mmoommFullWindowRuntimePattern,
            use: {
                storageState: storageStatePath,
                browserName: 'firefox',
                permissions: [],
                launchOptions: { args: [] }
            }
        },
        {
            name: 'ru-light',
            dependencies: ['setup'],
            testMatch: matrixPattern,
            use: {
                storageState: { cookies: [], origins: [] },
                locale: 'ru-RU',
                colorScheme: 'light'
            }
        },
        {
            name: 'ru-dark',
            dependencies: ['setup'],
            testMatch: matrixPattern,
            use: {
                storageState: { cookies: [], origins: [] },
                locale: 'ru-RU',
                colorScheme: 'dark'
            }
        },
        {
            name: 'en-light',
            dependencies: ['setup'],
            testMatch: [matrixPattern, /.*contracts\/runtime-ux-oracles\.spec\.ts/],
            use: {
                storageState: { cookies: [], origins: [] },
                locale: 'en-US',
                colorScheme: 'light'
            }
        },
        {
            name: 'en-dark',
            dependencies: ['setup'],
            testMatch: matrixPattern,
            use: {
                storageState: { cookies: [], origins: [] },
                locale: 'en-US',
                colorScheme: 'dark'
            }
        },
        {
            name: 'generators',
            dependencies: ['setup'],
            testMatch: generatorPattern,
            use: {
                storageState: storageStatePath
            }
        }
    ]
})
