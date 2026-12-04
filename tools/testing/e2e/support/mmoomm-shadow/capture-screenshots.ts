import path from 'node:path'
import type { Page, TestInfo } from '@playwright/test'
import { captureRuntimeUxScreenshot, type RuntimeUxScreenshotEvidence } from '../browser/captureRuntimeUxScreenshot'
import type { RuntimeUxViewport } from '../browser/runtimeUx'
import { resolvePathInsideRepository } from '../fixtureOutputPath'

export const createMmoommShadowScreenshotCapture = (input: {
    page: Page
    testInfo: TestInfo
    runId: string
    label: string
    locale: string
    theme: string
}): ((viewport: RuntimeUxViewport) => Promise<RuntimeUxScreenshotEvidence>) => {
    const relativeDirectory = path.join('tools', 'testing', 'e2e', '.artifacts', 'mmoomm-shadow', input.runId, 'screenshots')
    const outputDirectory = resolvePathInsideRepository(relativeDirectory, 'MMOOMM shadow screenshot directory')
    return (viewport) =>
        captureRuntimeUxScreenshot({
            page: input.page,
            testInfo: input.testInfo,
            outputDirectory,
            label: input.label,
            locale: input.locale,
            theme: input.theme,
            viewport
        })
}
