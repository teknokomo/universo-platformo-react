import { uuidV7Schema } from '@universo-react/types'
import { z } from 'zod'

export const MMOOMM_ACTIVITY_FILTERS = [
    'all',
    'missions',
    'navigation',
    'exploration',
    'logistics',
    'production',
    'remoteFactories',
    'onboarding',
    'organizations',
    'pilotSkills',
    'structures',
    'shipIntegrity',
    'shipOperations'
] as const

export type MmoommActivityFilter = (typeof MMOOMM_ACTIVITY_FILTERS)[number]

export const MMOOMM_ACTIVITY_NAVIGATION_HINTS = [
    'missions',
    'navigation',
    'exploration',
    'logistics',
    'production',
    'remoteFactories',
    'onboarding',
    'organization',
    'pilotSkills',
    'structures',
    'shipIntegrity',
    'shipOperations'
] as const

export type MmoommActivityNavigationHint = (typeof MMOOMM_ACTIVITY_NAVIGATION_HINTS)[number]

const ACTIVITY_COMMANDS = {
    'mmoomm.control.acquire': { type: 'shipControlAcquired', filter: 'shipOperations', navigationHint: 'shipOperations' },
    'mmoomm.control.revoke': { type: 'shipControlReleased', filter: 'shipOperations', navigationHint: 'shipOperations' },
    'mmoomm.gate.commit': { type: 'gateTravelStarted', filter: 'navigation', navigationHint: 'navigation' },
    'mmoomm.gate.recover': { type: 'gateTransferRecovered', filter: 'navigation', navigationHint: 'navigation' },
    'mmoomm.gate.cancel': { type: 'gateTransferCancelled', filter: 'navigation', navigationHint: 'navigation' },
    'mmoomm.production.initialize': { type: 'productionInitialized', filter: 'production', navigationHint: 'production' },
    'mmoomm.production.reserve': { type: 'productionResourcesReserved', filter: 'production', navigationHint: 'production' },
    'mmoomm.production.start': { type: 'productionStarted', filter: 'production', navigationHint: 'production' },
    'mmoomm.production.complete': { type: 'productionCompleted', filter: 'production', navigationHint: 'production' },
    'mmoomm.production.cancel': { type: 'productionCancelled', filter: 'production', navigationHint: 'production' },
    'mmoomm.production.recover': { type: 'productionRecovered', filter: 'production', navigationHint: 'production' },
    'mmoomm.remote-factory.initialize': { type: 'remoteFactoryConfigured', filter: 'remoteFactories', navigationHint: 'remoteFactories' },
    'mmoomm.remote-factory.operate': { type: 'remoteFactoryOperated', filter: 'remoteFactories', navigationHint: 'remoteFactories' },
    'mmoomm.onboarding.update': { type: 'onboardingUpdated', filter: 'onboarding', navigationHint: 'onboarding' },
    'mmoomm.mission.accept': { type: 'missionAccepted', filter: 'missions', navigationHint: 'missions' },
    'mmoomm.mission.refresh': { type: 'missionProgressRefreshed', filter: 'missions', navigationHint: 'missions' },
    'mmoomm.mission.claim': { type: 'missionRewardClaimed', filter: 'missions', navigationHint: 'missions' },
    'mmoomm.exploration.scan': { type: 'explorationScanned', filter: 'exploration', navigationHint: 'exploration' },
    'mmoomm.gate.arrive': { type: 'gateArrival', filter: 'navigation', navigationHint: 'navigation' },
    'mmoomm.logistics.update': { type: 'logisticsUpdated', filter: 'logistics', navigationHint: 'logistics' },
    'mmoomm.pilot-skills.training.start': { type: 'pilotTrainingStarted', filter: 'pilotSkills', navigationHint: 'pilotSkills' },
    'mmoomm.pilot-skills.training.complete': { type: 'pilotTrainingCompleted', filter: 'pilotSkills', navigationHint: 'pilotSkills' },
    'mmoomm.pilot-skills.training.cancel': { type: 'pilotTrainingCancelled', filter: 'pilotSkills', navigationHint: 'pilotSkills' },
    'mmoomm.structure-placement.place': { type: 'structurePlaced', filter: 'structures', navigationHint: 'structures' },
    'mmoomm.ship-integrity.trigger-hazard': { type: 'shipHazardTriggered', filter: 'shipIntegrity', navigationHint: 'shipIntegrity' },
    'mmoomm.ship-integrity.repair': { type: 'shipRepaired', filter: 'shipIntegrity', navigationHint: 'shipIntegrity' },
    'mmoomm.organization.create': { type: 'organizationCreated', filter: 'organizations', navigationHint: 'organization' },
    'mmoomm.organization.invite': { type: 'organizationMembershipChanged', filter: 'organizations', navigationHint: 'organization' },
    'mmoomm.organization.invitation.accept': {
        type: 'organizationMembershipChanged',
        filter: 'organizations',
        navigationHint: 'organization'
    },
    'mmoomm.organization.member.role.update': {
        type: 'organizationMembershipChanged',
        filter: 'organizations',
        navigationHint: 'organization'
    },
    'mmoomm.organization.member.remove': { type: 'organizationMembershipChanged', filter: 'organizations', navigationHint: 'organization' },
    'mmoomm.organization.storage.deposit': { type: 'organizationStorageChanged', filter: 'organizations', navigationHint: 'organization' },
    'mmoomm.organization.storage.withdraw': { type: 'organizationStorageChanged', filter: 'organizations', navigationHint: 'organization' },
    'mmoomm.ship.inventory.transfer': { type: 'shipInventoryTransferred', filter: 'shipOperations', navigationHint: 'shipOperations' },
    'mmoomm.ship.fitting.apply': { type: 'shipFittingApplied', filter: 'shipOperations', navigationHint: 'shipOperations' },
    'mmoomm.ship.fitting.preset.save': { type: 'shipFittingPresetSaved', filter: 'shipOperations', navigationHint: 'shipOperations' },
    'mmoomm.ship.fitting.preset.apply': { type: 'shipFittingPresetApplied', filter: 'shipOperations', navigationHint: 'shipOperations' }
} as const

export type MmoommActivityCommandName = keyof typeof ACTIVITY_COMMANDS
export type MmoommActivityEventType = (typeof ACTIVITY_COMMANDS)[MmoommActivityCommandName]['type']

export const MMOOMM_ACTIVITY_EVENT_TYPES = [
    'shipControlAcquired',
    'shipControlReleased',
    'gateTravelStarted',
    'gateTransferRecovered',
    'gateTransferCancelled',
    'productionInitialized',
    'productionResourcesReserved',
    'productionStarted',
    'productionCompleted',
    'productionCancelled',
    'productionRecovered',
    'remoteFactoryConfigured',
    'remoteFactoryOperated',
    'onboardingUpdated',
    'missionAccepted',
    'missionProgressRefreshed',
    'missionRewardClaimed',
    'explorationScanned',
    'gateArrival',
    'logisticsUpdated',
    'pilotTrainingStarted',
    'pilotTrainingCompleted',
    'pilotTrainingCancelled',
    'structurePlaced',
    'shipHazardTriggered',
    'shipRepaired',
    'organizationCreated',
    'organizationMembershipChanged',
    'organizationStorageChanged',
    'shipInventoryTransferred',
    'shipFittingApplied',
    'shipFittingPresetSaved',
    'shipFittingPresetApplied'
] as const satisfies readonly MmoommActivityEventType[]

export const mmoommActivityEventForCommand = (commandName: string) =>
    Object.prototype.hasOwnProperty.call(ACTIVITY_COMMANDS, commandName)
        ? ACTIVITY_COMMANDS[commandName as MmoommActivityCommandName]
        : null

export const mmoommActivityCommandNames = (filter: MmoommActivityFilter): readonly MmoommActivityCommandName[] =>
    (Object.keys(ACTIVITY_COMMANDS) as MmoommActivityCommandName[]).filter(
        (commandName) => filter === 'all' || ACTIVITY_COMMANDS[commandName].filter === filter
    )

const CURSOR_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u
const cursorSchema = z
    .object({
        version: z.literal(1),
        filter: z.enum(MMOOMM_ACTIVITY_FILTERS),
        completedAt: z.string().regex(CURSOR_TIMESTAMP_PATTERN),
        operationId: uuidV7Schema
    })
    .strict()

export type MmoommActivityCursor = z.infer<typeof cursorSchema>

export const encodeMmoommActivityCursor = (cursor: MmoommActivityCursor): string =>
    Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')

export const decodeMmoommActivityCursor = (input: string, expectedFilter: MmoommActivityFilter): MmoommActivityCursor => {
    if (!/^[A-Za-z0-9_-]{1,256}$/u.test(input)) throw new TypeError('Invalid activity cursor')
    const decoded = Buffer.from(input, 'base64url')
    if (decoded.toString('base64url') !== input) throw new TypeError('Invalid activity cursor')

    let value: unknown
    try {
        value = JSON.parse(decoded.toString('utf8'))
    } catch {
        throw new TypeError('Invalid activity cursor')
    }
    const cursor = cursorSchema.parse(value)
    if (cursor.filter !== expectedFilter || !Number.isFinite(activityTimestampMs(cursor.completedAt))) {
        throw new TypeError('Invalid activity cursor')
    }
    return cursor
}

export const activityTimestampMs = (completedAt: string): number => Date.parse(`${completedAt.slice(0, 23)}Z`)
