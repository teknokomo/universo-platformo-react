import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const productRoot = process.env.MMOOMM_PRODUCT_REPO_PATH?.trim()
if (!productRoot) throw new Error('MMOOMM_PRODUCT_REPO_PATH is required for rollback integration')

const run = (command, args, cwd = repoRoot) => {
    const result = spawnSync(command, args, {
        cwd,
        env: process.env,
        stdio: 'inherit',
        shell: false
    })
    if (result.error) throw result.error
    if (result.status !== 0) {
        throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status ?? 'unknown'}`)
    }
}

run('pnpm', ['install', '--frozen-lockfile'])
run('pnpm', ['install', '--frozen-lockfile'], productRoot)
run('pnpm', ['build'], productRoot)
run('pnpm', ['build:e2e'])
run('pnpm', ['--filter', '@universo-react/playcanvas-editor-frontend', 'editor:build'])
run('node', [
    'tools/testing/e2e/run-playwright-suite.mjs',
    '--project=chromium',
    'tools/testing/e2e/specs/flows/mmoomm-full-window-runtime.spec.ts',
    '--grep',
    'loads the pinned browser UI and renders localized full-window controls'
])
