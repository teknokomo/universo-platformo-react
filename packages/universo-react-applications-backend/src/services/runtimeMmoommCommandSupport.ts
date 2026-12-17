import { UpdateFailure } from '../shared/runtimeHelpers'
import type { MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'

export const OBJECTS = Object.freeze({
    world: 'GameWorld',
    gate: 'FlightGate',
    ship: 'FlightShip',
    transfer: 'FlightGateTransfer',
    productionFacility: 'ProductionFacility',
    productionCatalog: 'ProductionCatalog',
    productionState: 'ProductionState',
    planetarySite: 'PlanetarySite',
    remoteFactoryState: 'RemoteFactoryState',
    logisticsState: 'MmoommLogisticsState',
    logisticsInventoryState: 'MmoommLogisticsInventoryState',
    shipOperationsState: 'MmoommShipOperationsState',
    playerProfile: 'MmoommPlayerProfile',
    pilotSkillCatalog: 'MmoommPilotSkillCatalog',
    pilotSkillsState: 'MmoommPilotSkillsState',
    structurePlacementRules: 'MmoommStructurePlacementRules',
    structurePlacementState: 'MmoommStructurePlacementState',
    itemDefinition: 'MmoommItemDefinition',
    shipModel: 'MmoommShipModel',
    missionCatalog: 'MissionCatalog',
    playerMission: 'PlayerMission',
    missionJournalEntry: 'MissionJournalEntry',
    operation: 'Operation',
    nomenclature: 'Nomenclature'
})

export type PlainRecord = Record<string, unknown>

export const isPlainRecord = (value: unknown): value is PlainRecord => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

export const readString = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null)

export const readFiniteNumber = (value: unknown): number | null => {
    const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
    return Number.isFinite(number) ? number : null
}

export const readOptionalNumber = (value: unknown): number | undefined => {
    if (value === null || value === undefined) return undefined
    const number = readFiniteNumber(value)
    return number === null ? undefined : number
}

export const commandConflict = (): never => {
    throw new UpdateFailure(409, {
        error: 'The runtime command conflicts with the current ship or gate state',
        code: 'RUNTIME_COMMAND_CONFLICT'
    })
}

export const commandUnavailable = (): never => {
    throw new UpdateFailure(409, {
        error: 'MMOOMM command storage is unavailable for this application',
        code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE'
    })
}

export const requireField = (row: MmoommDomainRow, field: string): unknown => {
    const value = row.fields[field]
    if (value === undefined) commandUnavailable()
    return value
}

export const readFieldString = (row: MmoommDomainRow, field: string): string => {
    const value = readString(requireField(row, field))
    if (!value) return commandUnavailable()
    return value
}

export const readFieldNumber = (row: MmoommDomainRow, field: string, fallback?: number): number => {
    const raw = requireField(row, field)
    if ((raw === null || raw === undefined) && fallback !== undefined) return fallback
    const value = readFiniteNumber(raw)
    if (value === null) return commandUnavailable()
    return value
}

export const commandResponse = (operationId: string, result: PlainRecord): PlainRecord => ({
    contractVersion: 1,
    operationId,
    status: 'completed',
    result
})
