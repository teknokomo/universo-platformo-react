import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { repoRoot } from './env/load-e2e-env.mjs'
import { resolvePathInsideRepository } from './fixtureOutputPath.ts'
import { computeEditorBuildLockHash } from './mmoomm-shadow/editor-build-lock-hash.mjs'

const productRoot = path.resolve(process.env.MMOOMM_PRODUCT_REPO_PATH ?? path.join(repoRoot, '..', 'universo-mmoomm-playcanvas'))
const outputPath = resolvePathInsideRepository(
    process.env.MMOOMM_SHADOW_PLAN_OUTPUT_PATH ?? path.join('tools', 'testing', 'e2e', '.artifacts', 'mmoomm-shadow-plan.json'),
    'MMOOMM shadow plan output'
)

if (!fs.existsSync(path.join(productRoot, 'package.json'))) {
    throw new Error(`MMOOMM product repository is unavailable: ${productRoot}`)
}

execFileSync('pnpm', ['build'], { cwd: productRoot, stdio: 'inherit' })
fs.mkdirSync(path.dirname(outputPath), { recursive: true })
execFileSync(
    'node',
    [path.join(productRoot, 'tools', 'bundle', 'generator-cli.mjs'), '--plan-only', '--root', productRoot, '--out', outputPath],
    {
        cwd: repoRoot,
        env: {
            ...process.env,
            MMOOMM_HOST_PLATFORM_REVISION: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
            MMOOMM_HOST_EDITOR_BUILD_LOCK_HASH: computeEditorBuildLockHash(repoRoot)
        },
        stdio: 'inherit'
    }
)

const plan = JSON.parse(fs.readFileSync(outputPath, 'utf8'))
if (plan?.product !== 'universo-mmoomm' || !Array.isArray(plan.steps) || plan.steps.length !== 32) {
    throw new Error('MMOOMM product CLI did not emit the expected self-contained 32-step plan')
}
execFileSync(
    'pnpm',
    [
        'exec',
        'vitest',
        'run',
        '--config',
        'tools/testing/e2e/support/mmoomm-shadow/vitest.config.ts',
        '--testNamePattern',
        'product CLI plan contract'
    ],
    {
        cwd: repoRoot,
        env: { ...process.env, MMOOMM_PRODUCT_REPO_PATH: productRoot, MMOOMM_SHADOW_PLAN_PATH: outputPath },
        stdio: 'inherit'
    }
)
process.stdout.write(`MMOOMM shadow plan prepared: ${path.relative(repoRoot, outputPath)}\n`)
