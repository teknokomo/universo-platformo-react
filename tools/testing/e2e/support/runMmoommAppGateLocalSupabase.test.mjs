import assert from 'node:assert/strict'
import test from 'node:test'
import { buildMmoommAppGateSteps, parseMmoommAppGateSupabaseStatus, runMmoommAppGate } from './runMmoommAppGateLocalSupabase.mjs'

test('MMOOMM app gate builds once and generates then imports the suite across clean database runs', () => {
    const suiteRunId = 'mmoomm-suite-fixture-20261207'
    const steps = buildMmoommAppGateSteps(suiteRunId)
    assert.throws(() => buildMmoommAppGateSteps('../outside-e2e'), /safe artifact path segment/u)
    assert.equal(steps.filter((step) => step.command === 'pnpm' && step.args[0] === 'build:e2e').length, 1)
    assert.equal(steps.filter((step) => step.command === 'pnpm' && step.args.includes('editor:build')).length, 1)
    // This retired command must stay absent; the gate now drives its product-owned shadow generator.
    assert.equal(
        steps.some((step) => step.args.includes('test:e2e:mmoomm-app-fixture-generator:local-supabase')),
        false
    )
    assert.equal(
        steps.some((step) => step.args.includes('test:e2e:mmoomm-app-runtime:local-supabase')),
        false
    )
    for (const obsoleteSpec of ['snapshot-import-mmoomm-app-runtime.spec.ts', 'snapshot-import-mmoomm-app-parity.spec.ts']) {
        assert.equal(
            steps.some((step) => step.args.some((argument) => argument.endsWith(obsoleteSpec))),
            false,
            `${obsoleteSpec} uses the retired MUI MMOOMM surface and must not produce current acceptance evidence`
        )
    }
    const generatorIndex = steps.findIndex(
        (step) => step.args.includes('generators') && step.args.some((argument) => argument.includes('executes the product CLI plan'))
    )
    const runtimeUxOracleMatches = steps
        .map((step, index) => ({ step, index }))
        .filter(({ step }) => step.args.some((argument) => argument.endsWith('contracts/runtime-ux-oracles.spec.ts')))
    assert.equal(runtimeUxOracleMatches.length, 1, 'the generic runtime UX oracle must run exactly once in the gate')
    const { step: runtimeUxOracleStep, index: runtimeUxOracleIndex } = runtimeUxOracleMatches[0]
    assert.equal(runtimeUxOracleStep.command, process.execPath)
    assert.equal(runtimeUxOracleStep.args[runtimeUxOracleStep.args.indexOf('--project') + 1], 'chromium')
    assert.equal(runtimeUxOracleStep.env.UNIVERSO_ENV_FILE, '.env.e2e.local-supabase')
    assert.equal(runtimeUxOracleStep.env.UNIVERSO_FRONTEND_ENV_FILE, 'packages/universo-react-core-frontend/.env.e2e.local-supabase')
    const editorBuildIndex = steps.findIndex((step) => step.args.includes('editor:build'))
    const parserIndex = steps.findIndex((step) =>
        step.args.some((argument) => argument.endsWith('mmoomm-playcanvas-script-parser.spec.ts'))
    )
    assert.ok(parserIndex > editorBuildIndex, 'the extracted MMOOMM script parser journey must run after the Editor build')
    assert.ok(parserIndex < generatorIndex, 'script parser acceptance must run before the canonical product snapshot is generated')
    assert.equal(steps[parserIndex].args[steps[parserIndex].args.indexOf('--project') + 1], 'generators')
    assert.equal(steps[parserIndex].env.UNIVERSO_ENV_FILE, '.env.e2e.local-supabase')
    assert.ok(runtimeUxOracleIndex > editorBuildIndex, 'the runtime UX oracle must run after E2E and Editor builds')
    assert.ok(runtimeUxOracleIndex < generatorIndex, 'the runtime UX oracle must run before MMOOMM journeys')
    const journeyIndices = [
        'snapshot-import-mmoomm-app-economy.spec.ts',
        'snapshot-import-mmoomm-app-mining.spec.ts',
        'mmoomm-full-window-runtime.spec.ts',
        'snapshot-import-mmoomm-app-editor-roundtrip.spec.ts'
    ].map((filename) => steps.findIndex((step) => step.args.some((argument) => argument.endsWith(filename))))
    assert.ok(generatorIndex > 0)
    assert.ok(journeyIndices.every((index) => index > generatorIndex))
    const firefoxFullWindowIndex = steps.findIndex(
        (step) =>
            step.args.some((argument) => argument.endsWith('mmoomm-full-window-runtime.spec.ts')) &&
            step.args[step.args.indexOf('--project') + 1] === 'firefox'
    )
    assert.ok(firefoxFullWindowIndex > generatorIndex, 'the imported MMOOMM full-window surface must run in Firefox')
    assert.equal(steps[firefoxFullWindowIndex].env.UNIVERSO_ENV_FILE, '.env.e2e.local-supabase')
    assert.equal(
        steps[firefoxFullWindowIndex].env.MMOOMM_ROLLBACK_FIXTURE_PATH,
        'tools/testing/e2e/.artifacts/generated-mmoomm-shadow-snapshot.json'
    )
    const conflictIndex = steps.findIndex(
        (step) =>
            step.args.some((argument) => argument.endsWith('playcanvas-editor-scene-save-conflict.spec.ts')) &&
            step.args.includes('PlayCanvas Editor two-session stale checksum save conflict')
    )
    assert.ok(conflictIndex > generatorIndex, 'the real two-session PlayCanvas Editor conflict must run in the extraction gate')
    assert.equal(steps[conflictIndex].args[steps[conflictIndex].args.indexOf('--project') + 1], 'chromium')
    assert.equal(steps[conflictIndex].env.UNIVERSO_ENV_FILE, '.env.e2e.local-supabase')
    assert.equal(steps[conflictIndex].env.UNIVERSO_FRONTEND_ENV_FILE, 'packages/universo-react-core-frontend/.env.e2e.local-supabase')
    // Each journey runs in its own wrapper invocation so the dedicated database
    // is reset between specs instead of leaking the previous fixture state.
    assert.equal(new Set(journeyIndices).size, journeyIndices.length)
    const generatedFixturePath = 'tools/testing/e2e/.artifacts/generated-mmoomm-shadow-snapshot.json'
    const generatedPlanPath = 'tools/testing/e2e/.artifacts/mmoomm-shadow-plan.json'
    const planPreparationIndex = steps.findIndex((step) => step.args.includes('prepare:mmoomm-shadow-plan'))
    const generatorStepIndex = steps.findIndex((step) => step.args.some((argument) => argument.includes('executes the product CLI plan')))
    const fixtureDriftIndex = steps.findIndex((step) => step.args.includes('check:mmoomm-app-fixture-drift'))
    const suiteGeneratorIndex = steps.findIndex((step) =>
        step.args.some((argument) => argument.endsWith('mmoomm-mvp-plus-suite-generator.spec.ts'))
    )
    const suiteImportIndex = steps.findIndex((step) =>
        step.args.some((argument) => argument.endsWith('mmoomm-mvp-plus-suite-import.spec.ts'))
    )
    const generatorStep = steps[generatorStepIndex]
    assert.ok(planPreparationIndex > 0 && planPreparationIndex < generatorStepIndex)
    assert.equal(generatorStep.env.MMOOMM_SHADOW_GENERATED_FIXTURE_PATH, generatedFixturePath)
    assert.ok(fixtureDriftIndex > generatorStepIndex)
    assert.ok(steps[fixtureDriftIndex].args.includes(generatedFixturePath))
    assert.ok(suiteGeneratorIndex > planPreparationIndex, 'suite source authoring requires the prepared product plan')
    assert.ok(suiteGeneratorIndex < suiteImportIndex, 'the ZIP source run must complete before the clean target import run')
    assert.ok(suiteImportIndex < generatorStepIndex, 'both suite runs must finish before canonical fixture generation')
    assert.equal(steps[suiteGeneratorIndex].command, process.execPath)
    assert.equal(steps[suiteGeneratorIndex].args[steps[suiteGeneratorIndex].args.indexOf('--project') + 1], 'generators')
    assert.equal(steps[suiteGeneratorIndex].env.MMOOMM_SHADOW_PLAN_PATH, generatedPlanPath)
    assert.equal(steps[suiteGeneratorIndex].env.MMOOMM_MVP_PLUS_SUITE_RUN_ID, suiteRunId)
    assert.equal(
        steps[suiteGeneratorIndex].env.MMOOMM_SHADOW_GENERATED_FIXTURE_PATH,
        undefined,
        'suite source authoring must not overwrite the canonical generated fixture'
    )
    assert.equal(steps[suiteImportIndex].command, process.execPath)
    assert.equal(steps[suiteImportIndex].args[steps[suiteImportIndex].args.indexOf('--project') + 1], 'generators')
    assert.equal(steps[suiteImportIndex].env.MMOOMM_MVP_PLUS_SUITE_RUN_ID, suiteRunId)
    assert.equal(steps[suiteImportIndex].env.MMOOMM_SHADOW_PLAN_PATH, undefined)
    assert.equal(steps[suiteImportIndex].env.MMOOMM_SHADOW_GENERATED_FIXTURE_PATH, undefined)
    assert.ok(
        steps[suiteGeneratorIndex].args.some((argument) => argument.endsWith('run-playwright-suite.mjs')) &&
            steps[suiteImportIndex].args.some((argument) => argument.endsWith('run-playwright-suite.mjs')),
        'suite authoring and import must run in separate wrappers, each with its own guarded database reset'
    )

    const editorAssetSteps = steps.filter((step) => step.args.some((argument) => argument.endsWith('playcanvas-editor-assets.spec.ts')))
    assert.equal(editorAssetSteps.length, 2)
    assert.ok(editorAssetSteps.some((step) => step.args.includes('creates, renames, opens, and deletes')))
    const authorizationStep = editorAssetSteps.find((step) =>
        step.args.includes('PlayCanvas asset authorization isolates owner, admin, editor, member, and non-member access')
    )
    assert.ok(authorizationStep, 'the owner/admin/editor/member/non-member authorization owner must be included')
    assert.equal(authorizationStep.env.UNIVERSO_ENV_FILE, '.env.e2e.local-supabase')
    assert.equal(authorizationStep.env.UNIVERSO_FRONTEND_ENV_FILE, 'packages/universo-react-core-frontend/.env.e2e.local-supabase')
    const sourcefilesStep = steps.find((step) => step.args.includes('PlayCanvas sourcefiles'))
    assert.ok(sourcefilesStep, 'the focused PlayCanvas sourcefiles browser journey must run in the gate')
    assert.equal(sourcefilesStep.command, process.execPath)
    assert.equal(sourcefilesStep.args[sourcefilesStep.args.indexOf('--project') + 1], 'chromium')
    assert.equal(sourcefilesStep.env.UNIVERSO_ENV_FILE, '.env.e2e.local-supabase')
    assert.equal(sourcefilesStep.env.UNIVERSO_FRONTEND_ENV_FILE, 'packages/universo-react-core-frontend/.env.e2e.local-supabase')
    const generatedFixtureConsumerIndices = steps
        .map((step, index) => ({ step, index }))
        .filter(({ step }) => step.env?.MMOOMM_ROLLBACK_FIXTURE_PATH !== undefined)
        .map(({ index }) => index)
    assert.ok(generatedFixtureConsumerIndices.length > 0)
    assert.ok(generatedFixtureConsumerIndices.every((index) => index > fixtureDriftIndex))
    for (const step of generatedFixtureConsumerIndices.map((index) => steps[index])) {
        assert.equal(
            step.env.MMOOMM_ROLLBACK_FIXTURE_PATH,
            generatedFixturePath,
            'every post-drift MMOOMM browser consumer must use the generated product fixture'
        )
    }
    for (const [index, step] of steps.entries()) {
        if (index <= fixtureDriftIndex || step.command !== process.execPath) continue
        if (!step.args.some((argument) => argument.includes('run-playwright-suite.mjs'))) continue
        assert.equal(
            step.env.MMOOMM_ROLLBACK_FIXTURE_PATH,
            generatedFixturePath,
            'every downstream Playwright journey must consume the generated product fixture'
        )
    }

    for (const index of journeyIndices) {
        assert.equal(steps[index].args[steps[index].args.indexOf('--project') + 1], 'chromium')
        assert.equal(steps[index].env.UNIVERSO_ENV_FILE, '.env.e2e.local-supabase')
    }
})

test('reuses a pre-existing dedicated E2E Supabase stack and never stops it', async () => {
    const events = []
    await runMmoommAppGate({
        getStackState: async () => {
            events.push('status')
            return 'running'
        },
        runStep: async (step) => events.push(step.args[0])
    })

    assert.equal(events[0], 'status')
    assert.equal(events.includes('supabase:e2e:start:minimal'), false)
    assert.equal(events.includes('supabase:e2e:stop'), false)
    assert.ok(events.includes('env:e2e:local-supabase'))
    assert.ok(events.includes('doctor:e2e:local-supabase'))
})

test('starts and stops only a dedicated E2E stack owned by this gate', async () => {
    const events = []
    const states = ['stopped', 'running', 'stopped']
    await runMmoommAppGate({
        getStackState: async () => {
            events.push('status')
            return states.shift()
        },
        runStep: async (step) => events.push(step.args[0])
    })

    assert.equal(events[0], 'status')
    assert.ok(events.indexOf('supabase:e2e:start:minimal') > 0)
    assert.equal(events.at(-2), 'supabase:e2e:stop')
    assert.equal(events.at(-1), 'status')
})

test('stops a gate-owned E2E stack after a journey fails and preserves the original error', async () => {
    const events = []
    const states = ['stopped', 'running', 'stopped']
    const journeyFailure = new Error('browser journey failed')

    await assert.rejects(
        runMmoommAppGate({
            getStackState: async () => {
                events.push('status')
                return states.shift()
            },
            runStep: async (step) => {
                events.push(step.args[0])
                if (step.args[0] === 'env:e2e:local-supabase') throw journeyFailure
            }
        }),
        (error) => error === journeyFailure
    )

    assert.ok(events.includes('supabase:e2e:start:minimal'))
    assert.ok(events.includes('env:e2e:local-supabase'))
    assert.equal(events.at(-2), 'supabase:e2e:stop')
    assert.equal(events.at(-1), 'status')
})

test('reports cleanup failure without replacing the original journey error', async () => {
    const events = []
    const states = ['stopped', 'running']
    const journeyFailure = new Error('browser journey failed')
    const cleanupFailure = new Error('dedicated E2E stack did not stop')
    const reportedCleanupFailures = []

    await assert.rejects(
        runMmoommAppGate({
            getStackState: async () => {
                events.push('status')
                return states.shift()
            },
            runStep: async (step) => {
                events.push(step.args[0])
                if (step.args[0] === 'env:e2e:local-supabase') throw journeyFailure
                if (step.args[0] === 'supabase:e2e:stop') throw cleanupFailure
            },
            reportCleanupFailure: (error) => reportedCleanupFailures.push(error)
        }),
        (error) => error === journeyFailure
    )

    assert.equal(events.at(-1), 'supabase:e2e:stop')
    assert.deepEqual(reportedCleanupFailures, [cleanupFailure])
})

test('treats only the dedicated E2E database container absence as a stopped stack', () => {
    assert.equal(parseMmoommAppGateSupabaseStatus(0, 'Supabase status'), 'running')
    assert.equal(parseMmoommAppGateSupabaseStatus(1, 'No such container: supabase_db_upstream-universo-platformo-react-e2e'), 'stopped')
    assert.throws(
        () => parseMmoommAppGateSupabaseStatus(1, 'No such container: supabase_db_upstream-universo-platformo-react'),
        /refusing to start or stop a stack/u
    )
    assert.throws(() => parseMmoommAppGateSupabaseStatus(1, 'Docker daemon is unavailable'), /refusing to start or stop a stack/u)
})
