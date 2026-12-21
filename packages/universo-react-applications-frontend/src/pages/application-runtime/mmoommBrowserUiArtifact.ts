import { z } from 'zod'
import {
    computeScriptArtifactDigest,
    PLAYCANVAS_HOST_CONTRACT_VERSION,
    type PlayCanvasWidgetController
} from '@universo-react/playcanvas-host'
import type { RuntimePlayCanvasBrowserUiDescriptor } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import type { MmoommBrowserRingoClient } from './ringoClient'
import type { MmoommBrowserExplorationClient } from './explorationClient'
import type { MmoommBrowserNavigationClient } from './navigationClient'
import type { MmoommBrowserShipOperationsClient } from './shipOperationsClient'
import type { MmoommBrowserRemoteFactoryClient } from './remoteFactoryClient'
import type { MmoommBrowserMissionClient } from './missionClient'
import type { MmoommBrowserOnboardingClient } from './onboardingClient'
import type { MmoommBrowserOrganizationClient } from './organizationClient'
import type { MmoommBrowserMarketClient } from './marketClient'
import type { MmoommBrowserLogisticsClient } from './logisticsClient'
import type {
    MmoommBrowserPilotSkillsClient,
    MmoommBrowserShipIntegrityClient,
    MmoommBrowserStructurePlacementClient
} from './supportingSystemsClient'
import type { MmoommBrowserActivityClient } from './activityClient'

export type MmoommBrowserUiLocale = 'en' | 'ru'

export interface MmoommBrowserUiOptions {
    container: HTMLElement
    controller: PlayCanvasWidgetController
    locale: MmoommBrowserUiLocale
    ringoClient?: MmoommBrowserRingoClient
    explorationClient?: MmoommBrowserExplorationClient
    navigationClient?: MmoommBrowserNavigationClient
    shipOperationsClient?: MmoommBrowserShipOperationsClient
    remoteFactoryClient?: MmoommBrowserRemoteFactoryClient
    missionClient?: MmoommBrowserMissionClient
    onboardingClient?: MmoommBrowserOnboardingClient
    organizationClient?: MmoommBrowserOrganizationClient
    marketClient?: MmoommBrowserMarketClient
    logisticsClient?: MmoommBrowserLogisticsClient
    pilotSkillsClient?: MmoommBrowserPilotSkillsClient
    shipIntegrityClient?: MmoommBrowserShipIntegrityClient
    structurePlacementClient?: MmoommBrowserStructurePlacementClient
    activityClient?: MmoommBrowserActivityClient
}

export interface MmoommBrowserUiHandle {
    dispose(): void
}

export interface MmoommBrowserUiModule {
    descriptor: Omit<RuntimePlayCanvasBrowserUiDescriptor, 'artifactHash'>
    createMmoommBrowserUi(options: MmoommBrowserUiOptions): MmoommBrowserUiHandle
}

export type MmoommBrowserUiModuleImport = (source: string) => Promise<Record<string, unknown>>

export class MmoommBrowserUiArtifactError extends Error {
    constructor(readonly code: 'descriptorInvalid' | 'artifactHashMismatch' | 'artifactImportFailed' | 'manifestMismatch') {
        super(`MMOOMM browser UI artifact failed: ${code}`)
        this.name = 'MmoommBrowserUiArtifactError'
    }
}

const moduleDescriptorSchema = z
    .object({
        artifactType: z.literal('mmoomm-browser-ui'),
        browserUiAbiVersion: z.literal(1),
        productId: z.literal('universo-mmoomm'),
        productVersion: z.string().min(1).max(80),
        hostContractVersion: z.literal(PLAYCANVAS_HOST_CONTRACT_VERSION),
        moduleFormat: z.literal('esm')
    })
    .strict()

const importVerifiedModule: MmoommBrowserUiModuleImport = async (source) => {
    let moduleUrl: string
    try {
        moduleUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    } catch {
        throw new MmoommBrowserUiArtifactError('artifactImportFailed')
    }
    try {
        return (await import(/* @vite-ignore */ moduleUrl)) as Record<string, unknown>
    } catch {
        throw new MmoommBrowserUiArtifactError('artifactImportFailed')
    } finally {
        URL.revokeObjectURL(moduleUrl)
    }
}

const matchesDescriptor = (
    moduleDescriptor: unknown,
    artifactDescriptor: RuntimePlayCanvasBrowserUiDescriptor
): moduleDescriptor is MmoommBrowserUiModule['descriptor'] => {
    const parsed = moduleDescriptorSchema.safeParse(moduleDescriptor)
    if (!parsed.success) return false
    return (
        parsed.data.artifactType === artifactDescriptor.artifactType &&
        parsed.data.browserUiAbiVersion === artifactDescriptor.browserUiAbiVersion &&
        parsed.data.productId === artifactDescriptor.productId &&
        parsed.data.productVersion === artifactDescriptor.productVersion &&
        parsed.data.hostContractVersion === artifactDescriptor.hostContractVersion &&
        parsed.data.moduleFormat === artifactDescriptor.moduleFormat
    )
}

/** Verifies the exact host-approved bytes before exposing the product UI factory. */
export const loadMmoommBrowserUiModule = async (options: {
    descriptor: RuntimePlayCanvasBrowserUiDescriptor
    bytes: ArrayBuffer
    importModule?: MmoommBrowserUiModuleImport
}): Promise<MmoommBrowserUiModule> => {
    const { descriptor, bytes } = options
    if (
        !descriptor ||
        typeof descriptor !== 'object' ||
        descriptor.artifactType !== 'mmoomm-browser-ui' ||
        descriptor.productId !== 'universo-mmoomm' ||
        descriptor.browserUiAbiVersion !== 1 ||
        descriptor.hostContractVersion !== PLAYCANVAS_HOST_CONTRACT_VERSION ||
        descriptor.moduleFormat !== 'esm' ||
        typeof descriptor.productVersion !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(descriptor.artifactHash) ||
        !Number.isSafeInteger(descriptor.browserUiAbiVersion) ||
        descriptor.productVersion.trim().length === 0 ||
        !(bytes instanceof ArrayBuffer) ||
        bytes.byteLength === 0
    ) {
        throw new MmoommBrowserUiArtifactError('descriptorInvalid')
    }

    if ((await computeScriptArtifactDigest(bytes)) !== descriptor.artifactHash) {
        throw new MmoommBrowserUiArtifactError('artifactHashMismatch')
    }

    let module: Record<string, unknown>
    try {
        module = await (options.importModule ?? importVerifiedModule)(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch (error) {
        if (error instanceof MmoommBrowserUiArtifactError) throw error
        throw new MmoommBrowserUiArtifactError('artifactImportFailed')
    }

    if (!matchesDescriptor(module.descriptor, descriptor) || typeof module.createMmoommBrowserUi !== 'function') {
        throw new MmoommBrowserUiArtifactError('manifestMismatch')
    }

    return module as unknown as MmoommBrowserUiModule
}
