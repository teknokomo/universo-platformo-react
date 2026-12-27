import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const rootPackageJson = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8'))
const legacyCoreFrontendBasePath = ['packages/universo-react-core-frontend', 'base', ''].join('/')

describe('local Supabase package scripts', () => {
    it('keeps destructive local start behind env generation and doctor checks', () => {
        const script = rootPackageJson.scripts['start:allclean:local-supabase']

        expect(script).toContain('pnpm supabase:local:stop')
        expect(script).toContain('pnpm supabase:local:start')
        expect(script).toContain('pnpm doctor:local-supabase')
        expect(script).toContain('_FORCE_DATABASE_RESET=true')
        expect(script).toContain('UNIVERSO_ENV_FILE=.env.local-supabase')
        expect(script).toContain('UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.local-supabase')
        expect(script).not.toContain(legacyCoreFrontendBasePath)
        expect(script.indexOf('pnpm supabase:local:stop')).toBeLessThan(script.indexOf('pnpm supabase:local:start'))
        expect(script.indexOf('pnpm supabase:local:start')).toBeLessThan(script.indexOf('pnpm doctor:local-supabase'))
        expect(script.indexOf('pnpm doctor:local-supabase')).toBeLessThan(script.indexOf('pnpm clean:all'))
    })

    it('starts the local Supabase stack before normal local app start', () => {
        const script = rootPackageJson.scripts['start:local-supabase']

        expect(script).toContain('pnpm supabase:local:start')
        expect(script).toContain('pnpm doctor:local-supabase')
        expect(script).toContain('UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.local-supabase')
        expect(script).not.toContain(legacyCoreFrontendBasePath)
        expect(script.indexOf('pnpm supabase:local:start')).toBeLessThan(script.indexOf('pnpm doctor:local-supabase'))
    })

    it('keeps minimal local app starts on the reduced Supabase stack', () => {
        const startScript = rootPackageJson.scripts['start:local-supabase:minimal']
        const allcleanScript = rootPackageJson.scripts['start:allclean:local-supabase:minimal']

        expect(startScript).toContain('pnpm supabase:local:start:minimal')
        expect(startScript).toContain('pnpm doctor:local-supabase')
        expect(startScript).toContain('UNIVERSO_ENV_FILE=.env.local-supabase')
        expect(startScript).toContain('UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.local-supabase')
        expect(startScript).not.toContain(legacyCoreFrontendBasePath)
        expect(startScript.indexOf('pnpm supabase:local:start:minimal')).toBeLessThan(startScript.indexOf('pnpm doctor:local-supabase'))

        expect(allcleanScript).toContain('pnpm supabase:local:start:minimal')
        expect(allcleanScript).toContain('pnpm supabase:local:stop')
        expect(allcleanScript).toContain('pnpm doctor:local-supabase')
        expect(allcleanScript).toContain('pnpm clean:all')
        expect(allcleanScript).toContain('pnpm install')
        expect(allcleanScript).toContain('pnpm build')
        expect(allcleanScript).toContain('_FORCE_DATABASE_RESET=true')
        expect(allcleanScript).toContain('UNIVERSO_ENV_FILE=.env.local-supabase')
        expect(allcleanScript).not.toContain('startMmoommLocalSupabase')
        expect(allcleanScript).not.toContain(legacyCoreFrontendBasePath)
        expect(allcleanScript.indexOf('pnpm supabase:local:stop')).toBeLessThan(allcleanScript.indexOf('pnpm supabase:local:start:minimal'))
        expect(allcleanScript.indexOf('pnpm supabase:local:start:minimal')).toBeLessThan(
            allcleanScript.indexOf('pnpm doctor:local-supabase')
        )

        expect(rootPackageJson.scripts['start:mmoomm:allclean:local-supabase:minimal']).toBe(
            'node tools/startMmoommLocalSupabase.mjs --clean --reset-database'
        )
    })

    it('keeps local E2E commands behind the E2E profile doctor', () => {
        const buildScript = rootPackageJson.scripts['build:e2e:local-supabase']
        const smokeScript = rootPackageJson.scripts['test:e2e:smoke:local-supabase']

        expect(buildScript).toContain('pnpm supabase:e2e:start:minimal')
        expect(buildScript).toContain('pnpm doctor:e2e:local-supabase')
        expect(smokeScript).toContain('pnpm supabase:e2e:start:minimal')
        expect(smokeScript).toContain('pnpm doctor:e2e:local-supabase')
        expect(smokeScript).toContain('UNIVERSO_ENV_FILE=.env.e2e.local-supabase')
        expect(buildScript).toContain('UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.e2e.local-supabase')
        expect(smokeScript).toContain('UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.e2e.local-supabase')
        expect(buildScript).not.toContain(legacyCoreFrontendBasePath)
        expect(smokeScript).not.toContain(legacyCoreFrontendBasePath)
        expect(buildScript.indexOf('pnpm supabase:e2e:start:minimal')).toBeLessThan(buildScript.indexOf('pnpm env:e2e:local-supabase'))
    })

    it('limits the MMOOMM runtime shortcut to the full-window PlayCanvas spec', () => {
        const script = rootPackageJson.scripts['test:e2e:mmoomm-app-runtime:local-supabase']

        expect(script).toContain('tools/testing/e2e/specs/flows/mmoomm-full-window-runtime.spec.ts')
        expect(script).toContain('--project chromium')
        expect(script).not.toContain('--grep imported MMOOMM app snapshot')
    })

    it('starts Supabase through the localhost-bound Docker network', () => {
        const script = rootPackageJson.scripts['supabase:local:start']

        expect(script).toContain('tools/local-supabase/supabase.mjs')
        expect(script).toContain('--action start')
        expect(script).toContain('--target dev')
    })

    it('exposes dedicated local E2E Supabase lifecycle commands', () => {
        expect(rootPackageJson.scripts['supabase:e2e:start:minimal']).toContain('--target e2e --stack minimal')
        expect(rootPackageJson.scripts['supabase:e2e:start']).toContain('--target e2e --stack full')
        expect(rootPackageJson.scripts['supabase:e2e:stop']).toContain('--action stop --target e2e')
        expect(rootPackageJson.scripts['supabase:e2e:nuke']).toContain('--action nuke --target e2e')
    })

    it('provides full local E2E variants for service-specific suites', () => {
        expect(rootPackageJson.scripts['build:e2e:local-supabase:full']).toContain('pnpm supabase:e2e:start')
        expect(rootPackageJson.scripts['test:e2e:smoke:local-supabase:full']).toContain('pnpm supabase:e2e:start')
        expect(rootPackageJson.scripts['build:e2e:local-supabase:full']).toContain(
            'UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.e2e.local-supabase'
        )
        expect(rootPackageJson.scripts['test:e2e:smoke:local-supabase:full']).toContain(
            'UNIVERSO_FRONTEND_ENV_FILE=packages/universo-react-core-frontend/.env.e2e.local-supabase'
        )
        expect(rootPackageJson.scripts['build:e2e:local-supabase:full']).not.toContain(legacyCoreFrontendBasePath)
        expect(rootPackageJson.scripts['test:e2e:smoke:local-supabase:full']).not.toContain(legacyCoreFrontendBasePath)
    })

    it('keeps the agent E2E gate protected by package layout and naming guards', () => {
        const script = rootPackageJson.scripts['test:e2e:agent']

        expect(script).toContain('pnpm run check:no-package-base-paths')
        expect(script).toContain('pnpm run check:package-naming')
        expect(script).toContain('pnpm run check:apps-template-isolation')
        expect(script.indexOf('pnpm run check:no-package-base-paths')).toBeLessThan(script.indexOf('pnpm run build:e2e'))
        expect(script.indexOf('pnpm run check:package-naming')).toBeLessThan(script.indexOf('pnpm run build:e2e'))
        expect(script.indexOf('pnpm run check:apps-template-isolation')).toBeLessThan(script.indexOf('pnpm run build:e2e'))
    })
})
