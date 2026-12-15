import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '../../fixtures/test'
import { createLoggedInApiContext, disposeApiContext } from '../../support/backend/api-session.mjs'
import { applyBrowserPreferences } from '../../support/browser/preferences'
import { repoRoot } from '../../support/env/load-e2e-env.mjs'
import type { ApiContext } from '../../support/mmoomm-app-export/shared'
import { runMmoommShadowPlan, validateMmoommShadowPlan } from '../../support/mmoomm-shadow'
import { SHADOW_PLAN_LIMITS } from '../../support/mmoomm-shadow/plan-validation'
import { promoteMmoommShadowFixture } from '../../support/mmoomm-shadow/fixture-promotion'
import { MMOOMM_APP_FIXTURE_FILENAME } from '../../support/mmoommAppFixtureContract'

const TRACKED_MMOOMM_SHADOW_FIXTURE = path.join(repoRoot, 'tools', 'fixtures', MMOOMM_APP_FIXTURE_FILENAME)

test.use({ trace: 'off', video: 'off' })

const fixtureFingerprint = (fixturePath: string): string => {
    const content = fs.readFileSync(fixturePath)
    const gitStatus = execFileSync('git', ['status', '--porcelain', '--', fixturePath], {
        cwd: repoRoot,
        encoding: 'utf8'
    })
    return `${createHash('sha256').update(content).digest('hex')}:${gitStatus}`
}

test.describe('MMOOMM Platformo shadow generator adapter', () => {
    let api: ApiContext | undefined

    test.afterEach(async () => {
        if (api) await disposeApiContext(api)
    })

    test('@generator executes the product CLI plan and writes only ignored shadow artifacts', async ({ page, runManifest }, testInfo) => {
        test.setTimeout(7_200_000)
        const configuredPlanPath = process.env.MMOOMM_SHADOW_PLAN_PATH?.trim()
        if (!configuredPlanPath) throw new Error('MMOOMM_SHADOW_PLAN_PATH must identify the self-contained product CLI plan')
        const planPath = path.resolve(configuredPlanPath)
        if (!fs.existsSync(planPath)) throw new Error(`MMOOMM_SHADOW_PLAN_PATH does not exist: ${planPath}`)
        const planStats = fs.statSync(planPath)
        if (!planStats.isFile()) throw new Error('MMOOMM_SHADOW_PLAN_PATH must identify a regular plan file')
        if (planStats.size > SHADOW_PLAN_LIMITS.maxBytes) throw new Error('MMOOMM shadow plan exceeds the 32 MiB local limit')
        const planBytes = fs.readFileSync(planPath)
        if (planBytes.byteLength > SHADOW_PLAN_LIMITS.maxBytes) throw new Error('MMOOMM shadow plan exceeds the 32 MiB local limit')
        const planSha256 = createHash('sha256').update(planBytes).digest('hex')
        const plan = validateMmoommShadowPlan(JSON.parse(planBytes.toString('utf8')) as unknown)
        const trackedShadowFixtureBefore = fixtureFingerprint(TRACKED_MMOOMM_SHADOW_FIXTURE)
        const promoteTrackedFixture = process.env.UPDATE_MMOOMM_APP_FIXTURE === '1'

        await applyBrowserPreferences(page, { language: 'en' })
        api = await createLoggedInApiContext({ email: runManifest.testUser.email, password: runManifest.testUser.password })
        const result = await runMmoommShadowPlan({
            page,
            api,
            plan,
            planPath,
            planSha256,
            runId: runManifest.runId,
            testInfo
        })

        expect(fs.existsSync(result.artifact.snapshotPath), 'shadow snapshot artifact must exist').toBe(true)
        expect(fs.existsSync(result.artifact.evidencePath), 'shadow evidence artifact must exist').toBe(true)
        const expectedDirectory = path.join(repoRoot, 'tools', 'testing', 'e2e', '.artifacts', 'mmoomm-shadow', runManifest.runId)
        expect(path.dirname(result.artifact.snapshotPath)).toBe(expectedDirectory)
        expect(path.dirname(result.artifact.evidencePath)).toBe(expectedDirectory)
        expect(result.artifact.snapshotPath).not.toBe(TRACKED_MMOOMM_SHADOW_FIXTURE)
        for (const artifactPath of [result.artifact.snapshotPath, result.artifact.evidencePath]) {
            expect(() => execFileSync('git', ['check-ignore', '-q', '--', artifactPath], { cwd: repoRoot })).not.toThrow()
        }
        if (promoteTrackedFixture) {
            const promotion = promoteMmoommShadowFixture(result.artifact.snapshotPath, TRACKED_MMOOMM_SHADOW_FIXTURE)
            expect(promotion.trackedSha256).toBe(promotion.generatedSha256)
            await testInfo.attach('mmoomm-shadow-fixture-promotion.json', {
                body: JSON.stringify(promotion, null, 2),
                contentType: 'application/json'
            })
        } else {
            expect(
                fixtureFingerprint(TRACKED_MMOOMM_SHADOW_FIXTURE),
                'the tracked shadow fixture must remain byte-for-byte and git-status unchanged'
            ).toBe(trackedShadowFixtureBefore)
        }
        expect(result.metahubId).toBeTruthy()
        expect(result.scopedLayoutCount).toBe(2)

        const driftOutput = execFileSync(
            'node',
            [
                '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
                path.join(repoRoot, 'tools', 'testing', 'e2e', 'support', 'checkMmoommAppFixtureDrift.ts'),
                result.artifact.snapshotPath
            ],
            {
                cwd: repoRoot,
                encoding: 'utf8'
            }
        )
        expect(driftOutput).toContain('MMOOMM app fixture drift check passed')
        await testInfo.attach('mmoomm-shadow-fixture-drift.txt', {
            body: driftOutput,
            contentType: 'text/plain'
        })
    })
})
