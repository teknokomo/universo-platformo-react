import { createHash } from 'node:crypto'
import type { Knex } from 'knex'
import { createKnexExecutor, qSchema, qSchemaTable } from '@universo-react/database'
import { generateUuidV7 } from '@universo-react/utils'
import { acquireAdvisoryXactLock, withTransactionSavepoint } from '@universo-react/utils/database'
import { createMmoommDomainStore } from '../../persistence/runtimeMmoommDomainStore'
import { createRuntimeCommandOutboxStore } from '../../realtime/runtimeCommandOutboxStore'
import { createRuntimeCommandReceiptStore } from '../../realtime/runtimeCommandReceiptStore'
import {
    createRuntimeCommandTransactionService,
    type RuntimeCommandReceiptScope,
    type RuntimeCommandTransactionDependencies
} from '../../services/runtimeCommandTransaction'
import {
    executeMmoommRuntimeCommand,
    parseMmoommRuntimeCommandPayload,
    type ParsedMmoommRuntimeCommand
} from '../../services/runtimeMmoommCommandService'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import {
    createIntegrationKnex,
    createTransactionBoundExecutor,
    deleteCommittedApplicationFixture,
    describeIntegration,
    insertCommittedApplication
} from './applicationBotBindings.integrationSupport'

const schemaName = `app_${generateUuidV7().replaceAll('-', '')}`
const commandName = 'mmoomm.control.acquire'
const nowMs = 1_800_000_000_000

type DomainFieldFixture = readonly [codename: string, columnName: string, dataType: 'BOOLEAN' | 'NUMBER' | 'REF' | 'STRING']

type DomainObjectFixture = Readonly<{
    codename: string
    tableName: string
    fields: readonly DomainFieldFixture[]
}>

const domainObjects: readonly DomainObjectFixture[] = [
    {
        codename: 'GameWorld',
        tableName: 'game_world',
        fields: [
            ['IsDefault', 'is_default', 'BOOLEAN'],
            ['Code', 'code', 'STRING'],
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING']
        ]
    },
    {
        codename: 'FlightGate',
        tableName: 'flight_gate',
        fields: [
            ['Code', 'code', 'STRING'],
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING'],
            ['RouteCode', 'route_code', 'STRING'],
            ['WorldId', 'world_id', 'REF'],
            ['DestinationWorldId', 'destination_world_id', 'REF'],
            ['PositionX', 'position_x', 'NUMBER'],
            ['PositionY', 'position_y', 'NUMBER'],
            ['PositionZ', 'position_z', 'NUMBER'],
            ['InteractionRange', 'interaction_range', 'NUMBER']
        ]
    },
    {
        codename: 'FlightShip',
        tableName: 'flight_ship',
        fields: [
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING'],
            ['OwnerUserId', 'owner_user_id', 'STRING'],
            ['WorldId', 'world_id', 'REF'],
            ['PositionX', 'position_x', 'NUMBER'],
            ['PositionY', 'position_y', 'NUMBER'],
            ['PositionZ', 'position_z', 'NUMBER'],
            ['ActiveTransferId', 'active_transfer_id', 'STRING'],
            ['ControllerId', 'controller_id', 'STRING'],
            ['ControllerFencingToken', 'controller_fencing_token', 'NUMBER'],
            ['ControllerAcquiredAtMs', 'controller_acquired_at_ms', 'NUMBER'],
            ['ControllerExpiresAtMs', 'controller_expires_at_ms', 'NUMBER'],
            ['ControllerRenewedAtMs', 'controller_renewed_at_ms', 'NUMBER']
        ]
    },
    {
        codename: 'FlightGateTransfer',
        tableName: 'flight_gate_transfer',
        fields: [
            ['ShipId', 'ship_id', 'REF'],
            ['OwnerUserId', 'owner_user_id', 'STRING'],
            ['SourceWorldId', 'source_world_id', 'REF'],
            ['SourceGateId', 'source_gate_id', 'REF'],
            ['DestinationWorldId', 'destination_world_id', 'REF'],
            ['DestinationGateId', 'destination_gate_id', 'REF'],
            ['Status', 'status', 'STRING'],
            ['ReservedAtMs', 'reserved_at_ms', 'NUMBER'],
            ['CommittedAtMs', 'committed_at_ms', 'NUMBER'],
            ['RecoveringAtMs', 'recovering_at_ms', 'NUMBER'],
            ['ArrivedAtMs', 'arrived_at_ms', 'NUMBER'],
            ['CancelledAtMs', 'cancelled_at_ms', 'NUMBER']
        ]
    },
    {
        codename: 'ProductionFacility',
        tableName: 'production_facility',
        fields: [
            ['Code', 'code', 'STRING'],
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING'],
            ['OwnerUserId', 'owner_user_id', 'STRING'],
            ['WorldId', 'world_id', 'REF']
        ]
    },
    {
        codename: 'ProductionCatalog',
        tableName: 'production_catalog',
        fields: [
            ['Code', 'code', 'STRING'],
            ['RecipeCatalogJson', 'recipe_catalog_json', 'STRING'],
            ['StarterInventoryJson', 'starter_inventory_json', 'STRING']
        ]
    },
    {
        codename: 'ProductionState',
        tableName: 'production_state',
        fields: [
            ['OwnerUserId', 'owner_user_id', 'STRING'],
            ['FacilityId', 'facility_id', 'REF'],
            ['WorldId', 'world_id', 'REF'],
            ['Revision', 'revision', 'NUMBER'],
            ['StateJson', 'state_json', 'STRING']
        ]
    },
    {
        codename: 'MmoommShipIntegrityPolicy',
        tableName: 'mmoomm_ship_integrity_policy',
        fields: [
            ['Code', 'code', 'STRING'],
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING'],
            ['MaxIntegrity', 'max_integrity', 'NUMBER'],
            ['InitialIntegrity', 'initial_integrity', 'NUMBER'],
            ['DefenseRating', 'defense_rating', 'NUMBER'],
            ['HazardNameEn', 'hazard_name_en', 'STRING'],
            ['HazardNameRu', 'hazard_name_ru', 'STRING'],
            ['HazardDescriptionEn', 'hazard_description_en', 'STRING'],
            ['HazardDescriptionRu', 'hazard_description_ru', 'STRING'],
            ['TestHazardJson', 'test_hazard_json', 'STRING'],
            ['RepairNameEn', 'repair_name_en', 'STRING'],
            ['RepairNameRu', 'repair_name_ru', 'STRING'],
            ['RepairDescriptionEn', 'repair_description_en', 'STRING'],
            ['RepairDescriptionRu', 'repair_description_ru', 'STRING'],
            ['RepairPolicyJson', 'repair_policy_json', 'STRING']
        ]
    },
    {
        codename: 'MmoommShipIntegrityState',
        tableName: 'mmoomm_ship_integrity_state',
        fields: [
            ['ShipId', 'ship_id', 'REF'],
            ['OwnerUserId', 'owner_user_id', 'STRING'],
            ['Revision', 'revision', 'NUMBER'],
            ['StateJson', 'state_json', 'STRING']
        ]
    },
    {
        codename: 'MmoommShipRepairService',
        tableName: 'mmoomm_ship_repair_service',
        fields: [
            ['Code', 'code', 'STRING'],
            ['StationId', 'station_id', 'REF'],
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING'],
            ['IsEnabled', 'is_enabled', 'BOOLEAN']
        ]
    },
    {
        codename: 'MmoommOperationsStation',
        tableName: 'mmoomm_operations_station',
        fields: [
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING'],
            ['WorldId', 'world_id', 'REF'],
            ['PositionX', 'position_x', 'NUMBER'],
            ['PositionY', 'position_y', 'NUMBER'],
            ['PositionZ', 'position_z', 'NUMBER'],
            ['DockingRangeMeters', 'docking_range_meters', 'NUMBER'],
            ['IsPublic', 'is_public', 'BOOLEAN']
        ]
    },
    {
        codename: 'MmoommShipOperationsState',
        tableName: 'mmoomm_ship_operations_state',
        fields: [
            ['ShipId', 'ship_id', 'REF'],
            ['OwnerUserId', 'owner_user_id', 'STRING'],
            ['CargoJson', 'cargo_json', 'STRING'],
            ['UpdatedAtMs', 'updated_at_ms', 'NUMBER']
        ]
    },
    {
        codename: 'MmoommItemDefinition',
        tableName: 'mmoomm_item_definition',
        fields: [
            ['Code', 'code', 'STRING'],
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING']
        ]
    }
]

const codenameJson = (content: string) => ({ _primary: 'en', locales: { en: { content } } })

const createPolicy = (
    onTransition: () => void,
    transitionGate: (...args: unknown[]) => unknown = () => ({ ok: false, changed: false, hostCommands: [], state: {} })
): MmoommCommandPolicy => ({
    createMmoommGateTransferState: () => ({ transfers: [] }),
    transitionMmoommGateTransfer: transitionGate,
    createMmoommControllerLeaseState: (...args: unknown[]) => args[0],
    transitionMmoommControllerLease: (state, input) => {
        onTransition()
        const current = state as { shipId: string; ownerUserId: string; fencingToken: number }
        const request = input as { controllerId: string; nowMs: number; leaseDurationMs: number }
        const nextState = {
            shipId: current.shipId,
            ownerUserId: current.ownerUserId,
            fencingToken: current.fencingToken + 1,
            lease: {
                controllerId: request.controllerId,
                acquiredAtMs: request.nowMs,
                expiresAtMs: request.nowMs + request.leaseDurationMs
            }
        }
        return {
            ok: true,
            changed: true,
            state: nextState,
            hostCommands: [
                {
                    type: 'compare_and_set_controller_lease',
                    expectedState: {
                        shipId: current.shipId,
                        ownerUserId: current.ownerUserId,
                        fencingToken: current.fencingToken
                    },
                    nextState
                }
            ]
        }
    },
    authorizeMmoommControllerWrite: () => true,
    createMmoommShipIntegrityState: (rawSnapshot) => {
        const snapshot = rawSnapshot as {
            shipId: string
            ownerUserId: string
            initialIntegrity: number
            maxIntegrity: number
            defenseRating: number
        }
        return {
            ok: true,
            state: {
                shipId: snapshot.shipId,
                ownerUserId: snapshot.ownerUserId,
                revision: 0,
                integrity: snapshot.initialIntegrity,
                maxIntegrity: snapshot.maxIntegrity,
                defenseRating: snapshot.defenseRating,
                events: [],
                operations: []
            }
        }
    },
    parseMmoommShipIntegrityState: (state) => state,
    transitionMmoommShipIntegrity: () => ({ ok: false, hostCommands: [] }),
    createMmoommProductionState: (snapshot) => snapshot,
    transitionMmoommProductionJob: (rawState, rawCommand) => {
        onTransition()
        const state = rawState as {
            ownerUserId: string
            facilityId: string
            worldId: string
            revision: number
            recipes: unknown[]
            inventory: unknown[]
            jobs: Array<Record<string, unknown>>
            operations: Array<Record<string, unknown>>
        }
        const input = rawCommand as {
            type: string
            operationId: string
            actorUserId: string
            facilityId: string
            worldId: string
            expectedRevision: number
            jobId: string
        }
        if (input.expectedRevision !== state.revision) return { ok: false, code: 'STALE_REVISION', hostCommands: [] }
        const job = {
            jobId: input.jobId,
            ownerUserId: input.actorUserId,
            facilityId: input.facilityId,
            worldId: input.worldId,
            status: 'reserved'
        }
        const nextState = {
            ...state,
            revision: state.revision + 1,
            jobs: [...state.jobs, job],
            operations: [
                ...state.operations,
                {
                    operationId: input.operationId,
                    requestFingerprint: 'integration-fingerprint',
                    jobId: input.jobId,
                    revision: state.revision + 1
                }
            ]
        }
        return {
            ok: true,
            state: nextState,
            job,
            changed: true,
            replayed: false,
            hostCommands: [{ type: 'compare_and_set_production_state', expectedRevision: state.revision, nextState }]
        }
    }
})

const createGateArrivalPolicy = (destinationWorldId: string, onTransition: () => void): MmoommCommandPolicy =>
    createPolicy(
        () => undefined,
        (rawState, rawInput) => {
            onTransition()
            const state = rawState as { transfers?: Array<Record<string, unknown>> }
            const input = rawInput as {
                type: string
                transferId: string
                actorUserId: string
                ship: { shipId: string; ownerUserId: string; worldId: string }
                nowMs: number
            }
            const transfer = state.transfers?.find((candidate) => candidate.transferId === input.transferId)
            if (
                !transfer ||
                input.type !== 'arrive' ||
                transfer.status !== 'committed' ||
                transfer.shipId !== input.ship.shipId ||
                transfer.ownerUserId !== input.actorUserId ||
                input.ship.ownerUserId !== input.actorUserId ||
                input.ship.worldId !== destinationWorldId ||
                typeof transfer.committedAtMs !== 'number' ||
                input.nowMs < transfer.committedAtMs
            ) {
                return { ok: false, state, hostCommands: [] }
            }
            const arrivedTransfer = { ...transfer, status: 'arrived', arrivedAtMs: input.nowMs }
            return {
                ok: true,
                changed: true,
                state: { transfers: [arrivedTransfer] },
                transfer: arrivedTransfer,
                hostCommands: [{ type: 'compare_and_set_transfer', expectedStatus: 'committed', transfer: arrivedTransfer }]
            }
        }
    )

const seedShipIntegrityPolicy = async (knex: Knex, workspaceId: string, actorId: string): Promise<void> => {
    await knex
        .withSchema(schemaName)
        .table('mmoomm_ship_integrity_policy')
        .insert({
            id: generateUuidV7(),
            code: 'standard',
            name_en: 'Standard ship',
            name_ru: 'Стандартный корабль',
            max_integrity: 100_000,
            initial_integrity: 100_000,
            defense_rating: 0,
            hazard_name_en: 'Test hazard',
            hazard_name_ru: 'Тестовая опасность',
            hazard_description_en: 'A controlled test hazard.',
            hazard_description_ru: 'Контролируемая тестовая опасность.',
            test_hazard_json: JSON.stringify({ hazardId: generateUuidV7(), damagePerActivation: 1_000, cooldownMs: 1_000 }),
            repair_name_en: 'Station repair',
            repair_name_ru: 'Ремонт на станции',
            repair_description_en: 'Repair the ship at a station.',
            repair_description_ru: 'Отремонтируйте корабль на станции.',
            repair_policy_json: JSON.stringify({ resourceCostPerIntegrity: { alloy: 1 } }),
            workspace_id: workspaceId,
            _upl_created_by: actorId,
            _upl_updated_by: actorId
        })
}

const createCommand = (
    operationId: string,
    shipId: string,
    controllerId: string
): { command: ParsedMmoommRuntimeCommand; payload: Record<string, unknown> } => {
    const payload = parseMmoommRuntimeCommandPayload(commandName, { shipId, controllerId })
    return {
        command: { contractVersion: 1, operationId, scope: 'runtime', commandName, payload },
        payload
    }
}

const createScope = (
    operationId: string,
    applicationId: string,
    actorId: string,
    workspaceId: string,
    payload: Record<string, unknown>,
    scopedCommandName = commandName
): RuntimeCommandReceiptScope => ({
    operationId,
    applicationId,
    actorId,
    workspaceId,
    commandName: scopedCommandName,
    requestFingerprint: createHash('sha256')
        .update(JSON.stringify({ commandName: scopedCommandName, payload }))
        .digest('hex')
})

describeIntegration('MMOOMM runtime command PostgreSQL transactions', () => {
    jest.setTimeout(30_000)

    let knex: Knex | undefined
    let schemaCreated = false

    beforeAll(async () => {
        knex = await createIntegrationKnex()
        await knex.raw(`CREATE SCHEMA ${qSchema(schemaName)}`)
        schemaCreated = true

        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, '_app_objects')} (
                id UUID PRIMARY KEY,
                kind TEXT NOT NULL,
                codename JSONB NOT NULL,
                table_name TEXT NOT NULL,
                config JSONB NOT NULL DEFAULT '{}'::jsonb,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, '_app_components')} (
                id UUID PRIMARY KEY,
                object_id UUID NOT NULL,
                parent_component_id UUID NULL,
                codename JSONB NOT NULL,
                sort_order INTEGER NOT NULL,
                column_name TEXT NOT NULL,
                data_type TEXT NOT NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'game_world')} (
                id UUID PRIMARY KEY,
                is_default BOOLEAN NOT NULL,
                code TEXT NOT NULL,
                name_en TEXT NOT NULL,
                name_ru TEXT NOT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'flight_gate')} (
                id UUID PRIMARY KEY,
                code TEXT NOT NULL,
                name_en TEXT NOT NULL,
                name_ru TEXT NOT NULL,
                route_code TEXT NOT NULL,
                world_id UUID NOT NULL,
                destination_world_id UUID NOT NULL,
                position_x DOUBLE PRECISION NOT NULL,
                position_y DOUBLE PRECISION NOT NULL,
                position_z DOUBLE PRECISION NOT NULL,
                interaction_range DOUBLE PRECISION NOT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'flight_ship')} (
                id UUID PRIMARY KEY,
                name_en TEXT NOT NULL,
                name_ru TEXT NOT NULL,
                owner_user_id UUID NOT NULL,
                world_id UUID NOT NULL,
                position_x DOUBLE PRECISION NOT NULL DEFAULT 0,
                position_y DOUBLE PRECISION NOT NULL DEFAULT 0,
                position_z DOUBLE PRECISION NOT NULL DEFAULT 0,
                active_transfer_id UUID NULL,
                controller_id TEXT NULL,
                controller_fencing_token BIGINT NOT NULL DEFAULT 0,
                controller_acquired_at_ms BIGINT NULL,
                controller_expires_at_ms BIGINT NULL,
                controller_renewed_at_ms BIGINT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'flight_gate_transfer')} (
                id UUID PRIMARY KEY,
                ship_id UUID NOT NULL,
                owner_user_id TEXT NOT NULL,
                source_world_id UUID NOT NULL,
                source_gate_id UUID NOT NULL,
                destination_world_id UUID NOT NULL,
                destination_gate_id UUID NOT NULL,
                status TEXT NOT NULL,
                reserved_at_ms BIGINT NOT NULL,
                committed_at_ms BIGINT NULL,
                recovering_at_ms BIGINT NULL,
                arrived_at_ms BIGINT NULL,
                cancelled_at_ms BIGINT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'production_facility')} (
                id UUID PRIMARY KEY,
                code TEXT NULL,
                name_en TEXT NULL,
                name_ru TEXT NULL,
                owner_user_id UUID NOT NULL,
                world_id UUID NOT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'production_catalog')} (
                id UUID PRIMARY KEY,
                code TEXT NOT NULL,
                recipe_catalog_json TEXT NOT NULL,
                starter_inventory_json TEXT NOT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'production_state')} (
                id UUID PRIMARY KEY,
                owner_user_id UUID NOT NULL,
                facility_id UUID NOT NULL,
                world_id UUID NOT NULL,
                revision BIGINT NOT NULL,
                state_json TEXT NOT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'mmoomm_ship_integrity_policy')} (
                id UUID PRIMARY KEY,
                code TEXT NOT NULL,
                name_en TEXT NOT NULL,
                name_ru TEXT NOT NULL,
                max_integrity INTEGER NOT NULL,
                initial_integrity INTEGER NOT NULL,
                defense_rating INTEGER NOT NULL,
                hazard_name_en TEXT NOT NULL,
                hazard_name_ru TEXT NOT NULL,
                hazard_description_en TEXT NOT NULL,
                hazard_description_ru TEXT NOT NULL,
                test_hazard_json TEXT NOT NULL,
                repair_name_en TEXT NOT NULL,
                repair_name_ru TEXT NOT NULL,
                repair_description_en TEXT NOT NULL,
                repair_description_ru TEXT NOT NULL,
                repair_policy_json TEXT NOT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, 'mmoomm_ship_integrity_state')} (
                id UUID PRIMARY KEY,
                ship_id UUID NOT NULL,
                owner_user_id UUID NOT NULL,
                revision BIGINT NOT NULL,
                state_json TEXT NOT NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)

        const objectRows = domainObjects.map((object) => ({
            id: generateUuidV7(),
            kind: 'object',
            codename: codenameJson(object.codename),
            table_name: object.tableName,
            config: {},
            _upl_deleted: false,
            _app_deleted: false
        }))
        await knex.withSchema(schemaName).table('_app_objects').insert(objectRows)

        const objectIds = new Map(objectRows.map((row, index) => [domainObjects[index]!.codename, row.id] as const))
        const componentRows = domainObjects.flatMap((object) =>
            object.fields.map(([codename, columnName, dataType], sortOrder) => ({
                id: generateUuidV7(),
                object_id: objectIds.get(object.codename)!,
                parent_component_id: null,
                codename: codenameJson(codename),
                sort_order: sortOrder,
                column_name: columnName,
                data_type: dataType,
                _upl_deleted: false,
                _app_deleted: false
            }))
        )
        await knex.withSchema(schemaName).table('_app_components').insert(componentRows)
    })

    afterAll(async () => {
        if (schemaCreated) await knex?.raw(`DROP SCHEMA IF EXISTS ${qSchema(schemaName)} CASCADE`)
        await knex?.destroy()
    })

    it('commits acquire and replay once, and rolls back ship, receipt, and outbox after an outbox failure', async () => {
        if (!knex) throw new Error('PostgreSQL integration Knex was not initialized')
        const applicationId = await insertCommittedApplication(knex)
        const actorId = generateUuidV7()
        const workspaceId = generateUuidV7()
        const worldId = generateUuidV7()
        const shipId = generateUuidV7()
        const rootExecutor = createKnexExecutor(knex)
        let transitionCount = 0
        const policy = createPolicy(() => {
            transitionCount += 1
        })
        const context = {
            applicationId,
            schemaName,
            actorId,
            workspaceId,
            workspacesEnabled: true,
            runtimeScopeId: 'runtime-acquire-integration'
        }

        try {
            await seedShipIntegrityPolicy(knex, workspaceId, actorId)
            await knex.withSchema(schemaName).table('game_world').insert({
                id: worldId,
                is_default: true,
                code: 'test-world',
                name_en: 'Test World',
                name_ru: 'Тестовый мир',
                workspace_id: workspaceId
            })
            await knex.withSchema(schemaName).table('flight_ship').insert({
                id: shipId,
                name_en: 'Test Ship',
                name_ru: 'Тестовый корабль',
                owner_user_id: actorId,
                world_id: worldId,
                workspace_id: workspaceId,
                _upl_created_by: actorId,
                _upl_updated_by: actorId
            })

            const executeCommand = (
                service: ReturnType<typeof createRuntimeCommandTransactionService>,
                scope: RuntimeCommandReceiptScope,
                command: ParsedMmoommRuntimeCommand,
                payload: Record<string, unknown>,
                commandPolicy: MmoommCommandPolicy = policy
            ) =>
                knex!.transaction(async (trx) => {
                    const executor = await createTransactionBoundExecutor(knex!, trx)
                    return service.execute(executor, scope, (transactionExecutor) =>
                        executeMmoommRuntimeCommand({
                            executor: transactionExecutor,
                            context,
                            policy: commandPolicy,
                            command,
                            payload,
                            nowMs
                        })
                    )
                })

            const operationId = generateUuidV7()
            const acquire = createCommand(operationId, shipId, 'pilot-success')
            const scope = createScope(operationId, applicationId, actorId, workspaceId, acquire.payload)
            const transactionService = createRuntimeCommandTransactionService()
            const completed = await executeCommand(transactionService, scope, acquire.command, acquire.payload)

            expect(completed.kind).toBe('completed')
            const domainStore = createMmoommDomainStore({
                executor: rootExecutor,
                schemaName,
                workspaceId,
                workspacesEnabled: true,
                actorId
            })
            const shipAfterAcquire = await domainStore.findById('FlightShip', shipId, false)
            expect(shipAfterAcquire).toMatchObject({
                version: 2,
                fields: {
                    ControllerId: 'pilot-success',
                    ControllerFencingToken: '1',
                    ControllerAcquiredAtMs: String(nowMs),
                    ControllerExpiresAtMs: String(nowMs + 15_000)
                }
            })

            const receiptsTable = qSchemaTable('applications', 'obj_runtime_command_receipts')
            const outboxTable = qSchemaTable('applications', 'obj_runtime_command_outbox')
            const [receipt] = await rootExecutor.query<{ status: string; result: unknown; actorId: string }>(
                `SELECT status, result, actor_id::text AS "actorId" FROM ${receiptsTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            const events = await rootExecutor.query<{ id: string; payload: Record<string, unknown> }>(
                `SELECT id::text AS id, payload FROM ${outboxTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            expect(receipt).toMatchObject({ status: 'completed', actorId })
            expect(receipt?.result).toEqual(completed.response)
            expect(events).toHaveLength(1)
            expect(events[0]?.payload).toMatchObject({
                shipId,
                shipStateVersion: 2,
                controllerId: 'pilot-success',
                fencingToken: 1,
                expiresAtMs: nowMs + 15_000,
                integrityRevision: 0,
                integrity: 100_000,
                maxIntegrity: 100_000,
                disabled: false,
                position: { x: 0, y: 0, z: 0 },
                runtimeScopeId: context.runtimeScopeId
            })
            expect(events[0]?.payload).not.toHaveProperty('ownerUserId')
            expect(events[0]?.payload).not.toHaveProperty('actorId')
            expect(JSON.stringify(events[0]?.payload)).not.toContain(actorId)

            const replay = await executeCommand(transactionService, scope, acquire.command, acquire.payload)
            expect(replay).toEqual({ kind: 'replayed', response: completed.response })
            expect(transitionCount).toBe(1)
            await expect(domainStore.findById('FlightShip', shipId, false)).resolves.toMatchObject({ version: 2 })
            const [successEventCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${outboxTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            const [successReceiptCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${receiptsTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            expect(successEventCount?.count).toBe(1)
            expect(successReceiptCount?.count).toBe(1)

            const failedOperationId = generateUuidV7()
            const failedAcquire = createCommand(failedOperationId, shipId, 'pilot-rollback')
            const failedScope = createScope(failedOperationId, applicationId, actorId, workspaceId, failedAcquire.payload)
            const injectedOutboxFailure = new Error('injected outbox failure after insert')
            let insertedFailedEventId: string | undefined
            let failureObservedUpdatedShip = false
            let failureObservedProcessingReceipt = false
            const failingDependencies: RuntimeCommandTransactionDependencies = {
                acquireLock: acquireAdvisoryXactLock,
                withSavepoint: withTransactionSavepoint,
                createReceiptStore: createRuntimeCommandReceiptStore,
                createOutboxStore: (executor) => {
                    const outbox = createRuntimeCommandOutboxStore(executor)
                    return {
                        enqueue: async (input) => {
                            const event = await outbox.enqueue(input)
                            insertedFailedEventId = event.id
                            const [persistedShip] = await executor.query<{ version: number; controllerId: string }>(
                                `SELECT _upl_version AS version, controller_id AS "controllerId"
                                   FROM ${qSchemaTable(schemaName, 'flight_ship')} WHERE id = $1::uuid`,
                                [shipId]
                            )
                            const [processingReceipt] = await executor.query<{ status: string }>(
                                `SELECT status FROM ${receiptsTable} WHERE operation_id = $1::uuid`,
                                [failedOperationId]
                            )
                            const [persistedEvent] = await executor.query<{ count: number }>(
                                `SELECT COUNT(*)::int AS count FROM ${outboxTable} WHERE id = $1::uuid`,
                                [event.id]
                            )
                            expect(persistedShip).toMatchObject({ version: 3, controllerId: 'pilot-rollback' })
                            expect(processingReceipt?.status).toBe('processing')
                            expect(persistedEvent?.count).toBe(1)
                            failureObservedUpdatedShip = true
                            failureObservedProcessingReceipt = true
                            throw injectedOutboxFailure
                        }
                    }
                }
            }
            const failingTransactionService = createRuntimeCommandTransactionService(failingDependencies)

            await expect(executeCommand(failingTransactionService, failedScope, failedAcquire.command, failedAcquire.payload)).rejects.toBe(
                injectedOutboxFailure
            )
            expect(insertedFailedEventId).toBeDefined()
            expect(failureObservedUpdatedShip).toBe(true)
            expect(failureObservedProcessingReceipt).toBe(true)

            const shipAfterRollback = await domainStore.findById('FlightShip', shipId, false)
            expect(shipAfterRollback).toMatchObject({
                version: 2,
                fields: { ControllerId: 'pilot-success', ControllerFencingToken: '1' }
            })
            const [failedReceiptCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${receiptsTable} WHERE operation_id = $1::uuid`,
                [failedOperationId]
            )
            const [failedEventCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${outboxTable} WHERE operation_id = $1::uuid`,
                [failedOperationId]
            )
            const [rolledBackEventCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${outboxTable} WHERE id = $1::uuid`,
                [insertedFailedEventId]
            )
            expect(failedReceiptCount?.count).toBe(0)
            expect(failedEventCount?.count).toBe(0)
            expect(rolledBackEventCount?.count).toBe(0)
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('commits gate arrival, destination state, and lease revocation atomically with retry-safe outbox delivery', async () => {
        if (!knex) throw new Error('PostgreSQL integration Knex was not initialized')
        const applicationId = await insertCommittedApplication(knex)
        const actorId = generateUuidV7()
        const workspaceId = generateUuidV7()
        const sourceWorldId = generateUuidV7()
        const destinationWorldId = generateUuidV7()
        const sourceGateId = generateUuidV7()
        const destinationGateId = generateUuidV7()
        const shipId = generateUuidV7()
        const transferId = generateUuidV7()
        const operationId = generateUuidV7()
        const gateCommandName = 'mmoomm.gate.arrive' as const
        const payload = parseMmoommRuntimeCommandPayload(gateCommandName, { shipId, transferId })
        const command: ParsedMmoommRuntimeCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: gateCommandName,
            payload
        }
        const scope = createScope(operationId, applicationId, actorId, workspaceId, payload, gateCommandName)
        const runtimeScopeId = 'runtime-gate-arrival-integration'
        const context = {
            applicationId,
            schemaName,
            actorId,
            workspaceId,
            workspacesEnabled: true,
            runtimeScopeId
        }
        const rootExecutor = createKnexExecutor(knex)
        let transitionCount = 0
        const policy = createGateArrivalPolicy(destinationWorldId, () => {
            transitionCount += 1
        })
        const executeCommand = (service: ReturnType<typeof createRuntimeCommandTransactionService>, commandPolicy: MmoommCommandPolicy) =>
            knex!.transaction(async (trx) => {
                const executor = await createTransactionBoundExecutor(knex!, trx)
                return service.execute(executor, scope, (transactionExecutor) =>
                    executeMmoommRuntimeCommand({
                        executor: transactionExecutor,
                        context,
                        policy: commandPolicy,
                        command,
                        payload,
                        nowMs
                    })
                )
            })

        try {
            await seedShipIntegrityPolicy(knex, workspaceId, actorId)
            await knex
                .withSchema(schemaName)
                .table('game_world')
                .insert([
                    {
                        id: sourceWorldId,
                        is_default: true,
                        code: 'source-world',
                        name_en: 'Source World',
                        name_ru: 'Исходный мир',
                        workspace_id: workspaceId
                    },
                    {
                        id: destinationWorldId,
                        is_default: false,
                        code: 'destination-world',
                        name_en: 'Destination World',
                        name_ru: 'Мир назначения',
                        workspace_id: workspaceId
                    }
                ])
            await knex
                .withSchema(schemaName)
                .table('flight_gate')
                .insert([
                    {
                        id: sourceGateId,
                        code: 'SOURCE-GATE',
                        name_en: 'Source Gate',
                        name_ru: 'Исходные врата',
                        route_code: 'ROUTE-1',
                        world_id: sourceWorldId,
                        destination_world_id: destinationWorldId,
                        position_x: 1,
                        position_y: 2,
                        position_z: 3,
                        interaction_range: 30,
                        workspace_id: workspaceId,
                        _upl_created_by: actorId
                    },
                    {
                        id: destinationGateId,
                        code: 'DESTINATION-GATE',
                        name_en: 'Destination Gate',
                        name_ru: 'Врата назначения',
                        route_code: 'ROUTE-1',
                        world_id: destinationWorldId,
                        destination_world_id: sourceWorldId,
                        position_x: 4,
                        position_y: 5,
                        position_z: 6,
                        interaction_range: 30,
                        workspace_id: workspaceId,
                        _upl_created_by: actorId
                    }
                ])
            await knex
                .withSchema(schemaName)
                .table('flight_ship')
                .insert({
                    id: shipId,
                    name_en: 'Test Ship',
                    name_ru: 'Тестовый корабль',
                    owner_user_id: actorId,
                    world_id: sourceWorldId,
                    active_transfer_id: transferId,
                    controller_id: 'pilot-active',
                    controller_fencing_token: 1,
                    controller_acquired_at_ms: nowMs - 5_000,
                    controller_expires_at_ms: nowMs + 10_000,
                    controller_renewed_at_ms: nowMs - 1_000,
                    workspace_id: workspaceId,
                    _upl_created_by: actorId,
                    _upl_updated_by: actorId
                })
            await knex
                .withSchema(schemaName)
                .table('flight_gate_transfer')
                .insert({
                    id: transferId,
                    ship_id: shipId,
                    owner_user_id: actorId,
                    source_world_id: sourceWorldId,
                    source_gate_id: sourceGateId,
                    destination_world_id: destinationWorldId,
                    destination_gate_id: destinationGateId,
                    status: 'committed',
                    reserved_at_ms: nowMs - 2_000,
                    committed_at_ms: nowMs - 1_000,
                    workspace_id: workspaceId,
                    _upl_created_by: actorId,
                    _upl_updated_by: actorId
                })

            const receiptsTable = qSchemaTable('applications', 'obj_runtime_command_receipts')
            const outboxTable = qSchemaTable('applications', 'obj_runtime_command_outbox')
            const injectedOutboxFailure = new Error('injected gate-arrival outbox failure')
            let failureObservedCommittedState = false
            const failingService = createRuntimeCommandTransactionService({
                acquireLock: acquireAdvisoryXactLock,
                withSavepoint: withTransactionSavepoint,
                createReceiptStore: createRuntimeCommandReceiptStore,
                createOutboxStore: (executor) => {
                    const outbox = createRuntimeCommandOutboxStore(executor)
                    return {
                        enqueue: async (input) => {
                            const event = await outbox.enqueue(input)
                            const [persistedShip] = await executor.query<{
                                version: number
                                worldId: string
                                controllerId: string | null
                                fencingToken: string
                            }>(
                                `SELECT _upl_version AS version,
                                        world_id::text AS "worldId",
                                        controller_id AS "controllerId",
                                        controller_fencing_token::text AS "fencingToken"
                                   FROM ${qSchemaTable(schemaName, 'flight_ship')}
                                  WHERE id = $1::uuid`,
                                [shipId]
                            )
                            const [persistedReceipt] = await executor.query<{ status: string }>(
                                `SELECT status FROM ${receiptsTable} WHERE operation_id = $1::uuid`,
                                [operationId]
                            )
                            const [persistedEvent] = await executor.query<{ count: number }>(
                                `SELECT COUNT(*)::int AS count FROM ${outboxTable} WHERE id = $1::uuid`,
                                [event.id]
                            )
                            expect(persistedShip).toMatchObject({
                                version: 2,
                                worldId: destinationWorldId,
                                controllerId: null,
                                fencingToken: '2'
                            })
                            expect(persistedReceipt?.status).toBe('processing')
                            expect(persistedEvent?.count).toBe(1)
                            failureObservedCommittedState = true
                            throw injectedOutboxFailure
                        }
                    }
                }
            })

            await expect(executeCommand(failingService, policy)).rejects.toBe(injectedOutboxFailure)
            expect(failureObservedCommittedState).toBe(true)
            const store = createMmoommDomainStore({
                executor: rootExecutor,
                schemaName,
                workspaceId,
                workspacesEnabled: true,
                actorId
            })
            await expect(store.findById('FlightShip', shipId, false)).resolves.toMatchObject({
                version: 1,
                fields: {
                    WorldId: sourceWorldId,
                    ActiveTransferId: transferId,
                    ControllerId: 'pilot-active',
                    ControllerFencingToken: '1'
                }
            })
            await expect(store.findById('FlightGateTransfer', transferId, false)).resolves.toMatchObject({
                version: 1,
                fields: { Status: 'committed' }
            })
            const [failedReceiptCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${receiptsTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            const [failedOutboxCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${outboxTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            expect(failedReceiptCount?.count).toBe(0)
            expect(failedOutboxCount?.count).toBe(0)

            const transactionService = createRuntimeCommandTransactionService()
            const completed = await executeCommand(transactionService, policy)
            expect(completed.kind).toBe('completed')
            expect(transitionCount).toBe(2)
            await expect(store.findById('FlightShip', shipId, false)).resolves.toMatchObject({
                version: 2,
                fields: {
                    WorldId: destinationWorldId,
                    PositionX: 4,
                    PositionY: 5,
                    PositionZ: 6,
                    ActiveTransferId: null,
                    ControllerId: null,
                    ControllerFencingToken: '2',
                    ControllerAcquiredAtMs: null,
                    ControllerExpiresAtMs: null,
                    ControllerRenewedAtMs: null
                }
            })
            await expect(store.findById('FlightGateTransfer', transferId, false)).resolves.toMatchObject({
                version: 2,
                fields: { Status: 'arrived', ArrivedAtMs: String(nowMs) }
            })
            const [arrivalReceipt] = await rootExecutor.query<{ status: string; actorId: string }>(
                `SELECT status, actor_id::text AS "actorId" FROM ${receiptsTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            const arrivalEvents = await rootExecutor.query<{ eventType: string; payload: Record<string, unknown> }>(
                `SELECT event_type AS "eventType", payload FROM ${outboxTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            expect(arrivalReceipt).toMatchObject({ status: 'completed', actorId })
            expect(arrivalEvents).toHaveLength(1)
            expect(arrivalEvents[0]?.eventType).toBe('mmoomm.gate-transfer.arrived')
            expect(arrivalEvents[0]?.payload).toMatchObject({
                transferId,
                shipId,
                shipStateVersion: 2,
                status: 'arrived',
                shipWorldId: destinationWorldId,
                positionX: 4,
                positionY: 5,
                positionZ: 6,
                controllerLeaseRevocation: { fencingToken: 2 },
                runtimeScopeId
            })
            expect(JSON.stringify(arrivalEvents[0]?.payload)).not.toContain(actorId)

            const replay = await executeCommand(transactionService, policy)
            expect(replay).toEqual({ kind: 'replayed', response: completed.response })
            expect(transitionCount).toBe(2)
            await expect(store.findById('FlightShip', shipId, false)).resolves.toMatchObject({ version: 2 })
            const [successEventCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${outboxTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            expect(successEventCount?.count).toBe(1)
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('commits production policy state, receipt, and outbox together and rejects cross-owner/workspace/world access', async () => {
        if (!knex) throw new Error('PostgreSQL integration Knex was not initialized')
        const applicationId = await insertCommittedApplication(knex)
        const actorId = generateUuidV7()
        const otherActorId = generateUuidV7()
        const workspaceId = generateUuidV7()
        const otherWorkspaceId = generateUuidV7()
        const worldId = generateUuidV7()
        const otherWorldId = generateUuidV7()
        const facilityId = generateUuidV7()
        const productionStateId = generateUuidV7()
        const operationId = generateUuidV7()
        const productionJobId = generateUuidV7()
        const runtimeScopeId = 'runtime-production-integration'
        const productionCommandName = 'mmoomm.production.reserve' as const
        const productionPayload = {
            productionStateId,
            facilityId,
            worldId,
            expectedRevision: 0,
            jobId: productionJobId,
            plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
        }
        const payload = parseMmoommRuntimeCommandPayload(productionCommandName, productionPayload)
        const command: ParsedMmoommRuntimeCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: productionCommandName,
            payload
        }
        const context = {
            applicationId,
            schemaName,
            actorId,
            workspaceId,
            workspacesEnabled: true,
            runtimeScopeId
        }
        const stateSnapshot = {
            ownerUserId: actorId,
            facilityId,
            worldId,
            revision: 0,
            recipes: [
                {
                    recipeId: 'basic-alloy',
                    ownerUserId: actorId,
                    facilityId,
                    worldId,
                    durationMsPerBatch: 500,
                    inputs: [{ itemId: 'ore', unitId: 'kg', quantity: 2 }],
                    outputs: [{ itemId: 'alloy', unitId: 'kg', quantity: 1 }]
                }
            ],
            inventory: [{ itemId: 'ore', unitId: 'kg', quantity: 10 }],
            jobs: [],
            operations: []
        }
        const rootExecutor = createKnexExecutor(knex)
        let transitionCount = 0
        const policy = createPolicy(() => {
            transitionCount += 1
        })
        const transactionService = createRuntimeCommandTransactionService()
        const makeScope = (id: string, actor: string, workspace: string, commandPayload: Record<string, unknown>) =>
            createScope(id, applicationId, actor, workspace, commandPayload, productionCommandName)
        const execute = (
            requestContext: typeof context,
            requestOperationId: string,
            requestPayload: Record<string, unknown>,
            requestCommand: ParsedMmoommRuntimeCommand
        ) =>
            knex!.transaction(async (trx) => {
                const executor = await createTransactionBoundExecutor(knex!, trx)
                return transactionService.execute(
                    executor,
                    makeScope(requestOperationId, requestContext.actorId, requestContext.workspaceId, requestPayload),
                    (transactionExecutor) =>
                        executeMmoommRuntimeCommand({
                            executor: transactionExecutor,
                            context: requestContext,
                            policy,
                            command: requestCommand,
                            payload: requestPayload,
                            nowMs
                        })
                )
            })

        try {
            await knex
                .withSchema(schemaName)
                .table('game_world')
                .insert([
                    {
                        id: worldId,
                        is_default: true,
                        code: 'production-world',
                        name_en: 'Production World',
                        name_ru: 'Производственный мир',
                        workspace_id: workspaceId
                    },
                    {
                        id: otherWorldId,
                        is_default: false,
                        code: 'other-world',
                        name_en: 'Other World',
                        name_ru: 'Другой мир',
                        workspace_id: workspaceId
                    }
                ])
            await knex.withSchema(schemaName).table('production_facility').insert({
                id: facilityId,
                owner_user_id: actorId,
                world_id: worldId,
                workspace_id: workspaceId,
                _upl_created_by: actorId,
                _upl_updated_by: actorId
            })
            await knex
                .withSchema(schemaName)
                .table('production_state')
                .insert({
                    id: productionStateId,
                    owner_user_id: actorId,
                    facility_id: facilityId,
                    world_id: worldId,
                    revision: 0,
                    state_json: JSON.stringify(stateSnapshot),
                    workspace_id: workspaceId,
                    _upl_created_by: actorId,
                    _upl_updated_by: actorId
                })

            const completed = await execute(context, operationId, payload, command)
            expect(completed.kind).toBe('completed')
            expect(completed.response).toMatchObject({
                result: { productionStateId, facilityId, worldId, jobId: productionJobId, status: 'reserved', revision: 1, changed: true }
            })

            const domainStore = createMmoommDomainStore({
                executor: rootExecutor,
                schemaName,
                workspaceId,
                workspacesEnabled: true,
                actorId
            })
            const persistedState = await domainStore.findById('ProductionState', productionStateId, false)
            expect(persistedState).toMatchObject({
                version: 2,
                fields: { OwnerUserId: actorId, FacilityId: facilityId, WorldId: worldId, Revision: '1' }
            })
            expect(JSON.parse(String(persistedState.fields.StateJson))).toMatchObject({
                revision: 1,
                jobs: [{ jobId: productionJobId, status: 'reserved' }]
            })

            const receiptsTable = qSchemaTable('applications', 'obj_runtime_command_receipts')
            const outboxTable = qSchemaTable('applications', 'obj_runtime_command_outbox')
            const [receipt] = await rootExecutor.query<{ status: string; result: unknown; actorId: string }>(
                `SELECT status, result, actor_id::text AS "actorId" FROM ${receiptsTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            const events = await rootExecutor.query<{ eventType: string; aggregateId: string; payload: Record<string, unknown> }>(
                `SELECT event_type AS "eventType", aggregate_id::text AS "aggregateId", payload
                   FROM ${outboxTable} WHERE operation_id = $1::uuid`,
                [operationId]
            )
            expect(receipt).toMatchObject({ status: 'completed', actorId, result: completed.response })
            expect(events).toHaveLength(1)
            expect(events[0]).toMatchObject({
                eventType: 'mmoomm.production.job.updated',
                aggregateId: productionStateId,
                payload: {
                    productionStateId,
                    facilityId,
                    worldId,
                    jobId: productionJobId,
                    status: 'reserved',
                    revision: 1,
                    runtimeScopeId
                }
            })
            expect(JSON.stringify(events[0]?.payload)).not.toContain(actorId)

            await expect(execute(context, operationId, payload, command)).resolves.toEqual({
                kind: 'replayed',
                response: completed.response
            })
            expect(transitionCount).toBe(1)

            const otherWorkspaceContext = { ...context, workspaceId: otherWorkspaceId }
            const workspaceOperationId = generateUuidV7()
            const workspaceCommand: ParsedMmoommRuntimeCommand = { ...command, operationId: workspaceOperationId }
            await expect(execute(otherWorkspaceContext, workspaceOperationId, payload, workspaceCommand)).rejects.toMatchObject({
                statusCode: 404,
                body: { code: 'RUNTIME_COMMAND_NOT_FOUND' }
            })

            const otherOwnerContext = { ...context, actorId: otherActorId }
            const ownerOperationId = generateUuidV7()
            const ownerCommand: ParsedMmoommRuntimeCommand = { ...command, operationId: ownerOperationId }
            await expect(execute(otherOwnerContext, ownerOperationId, payload, ownerCommand)).rejects.toMatchObject({
                statusCode: 404,
                body: { code: 'RUNTIME_PRODUCTION_NOT_FOUND' }
            })

            const wrongWorldPayload = parseMmoommRuntimeCommandPayload(productionCommandName, {
                ...productionPayload,
                worldId: otherWorldId
            })
            const worldOperationId = generateUuidV7()
            const worldCommand: ParsedMmoommRuntimeCommand = {
                ...command,
                operationId: worldOperationId,
                payload: wrongWorldPayload
            }
            await expect(execute(context, worldOperationId, wrongWorldPayload, worldCommand)).rejects.toMatchObject({
                statusCode: 404,
                body: { code: 'RUNTIME_PRODUCTION_NOT_FOUND' }
            })

            const [outboxCount] = await rootExecutor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM ${outboxTable} WHERE application_id = $1::uuid AND event_type = $2`,
                [applicationId, 'mmoomm.production.job.updated']
            )
            expect(outboxCount?.count).toBe(1)
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })
})
