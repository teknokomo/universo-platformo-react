import type { DbExecutor } from '@universo-react/utils'
import {
    createMmoommDomainStore,
    MmoommDomainStoreError,
    type MmoommDomainField,
    type MmoommDomainObject,
    type MmoommDomainRow
} from '../../persistence/runtimeMmoommDomainStore'
import { executeMmoommOrganizationCommand } from '../../services/runtimeMmoommOrganizationCommandService'
import type { MmoommOrganizationPolicyBridge } from '../../services/runtimeMmoommOrganizationCommandContract'
import type { OrganizationState } from '../../services/runtimeMmoommOrganizationData'
import type { MmoommRuntimeCommandContext } from '../../services/runtimeMmoommCommandTypes'

jest.mock('../../persistence/runtimeMmoommDomainStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeMmoommDomainStore')
    return { ...actual, createMmoommDomainStore: jest.fn() }
})

const ids = {
    actor: '019b0000-0000-7000-8000-000000000101',
    attacker: '019b0000-0000-7000-8000-000000000102',
    workspace: '019b0000-0000-7000-8000-000000000103',
    application: '019b0000-0000-7000-8000-000000000104',
    operation: '019b0000-0000-7000-8000-000000000105',
    rules: '019b0000-0000-7000-8000-000000000106'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'runtime_app',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: 'mmoomm:member:workspace'
}
const executor = { query: jest.fn() } as unknown as DbExecutor

const fieldNames: Record<string, readonly (readonly [string, string])[]> = {
    MmoommOrganization: [
        ['Name', 'STRING'],
        ['Description', 'STRING'],
        ['OwnerUserId', 'STRING'],
        ['Revision', 'NUMBER'],
        ['StorageCapacityUnits', 'NUMBER'],
        ['MaximumMembers', 'NUMBER'],
        ['MaximumPendingInvitations', 'NUMBER'],
        ['InvitationLifetimeMs', 'NUMBER'],
        ['CreatedAtMs', 'NUMBER']
    ],
    MmoommOrganizationMember: [
        ['OrganizationId', 'REF'],
        ['UserId', 'STRING'],
        ['Role', 'STRING'],
        ['Status', 'STRING'],
        ['JoinedAtMs', 'NUMBER'],
        ['RemovedAtMs', 'NUMBER']
    ],
    MmoommOrganizationInvitation: [
        ['OrganizationId', 'REF'],
        ['InvitedUserId', 'STRING'],
        ['InvitedByUserId', 'STRING'],
        ['Role', 'STRING'],
        ['Status', 'STRING'],
        ['CreatedAtMs', 'NUMBER'],
        ['ExpiresAtMs', 'NUMBER'],
        ['AcceptedAtMs', 'NUMBER'],
        ['RevokedAtMs', 'NUMBER']
    ],
    MmoommOrganizationStorageItem: [
        ['OrganizationId', 'REF'],
        ['ItemDefinitionId', 'REF'],
        ['ResourceCode', 'STRING'],
        ['UnitCode', 'STRING'],
        ['Quantity', 'NUMBER'],
        ['Revision', 'NUMBER'],
        ['UpdatedAtMs', 'NUMBER']
    ],
    MmoommOrganizationJournalEntry: [
        ['OrganizationId', 'REF'],
        ['ActorUserId', 'STRING'],
        ['OperationId', 'STRING'],
        ['RequestFingerprint', 'STRING'],
        ['EventType', 'STRING'],
        ['TargetUserId', 'STRING'],
        ['ItemDefinitionId', 'REF'],
        ['ResourceCode', 'STRING'],
        ['UnitCode', 'STRING'],
        ['Quantity', 'NUMBER'],
        ['ResultJson', 'STRING'],
        ['OccurredAtMs', 'NUMBER']
    ],
    MmoommOrganizationRules: [
        ['Code', 'STRING'],
        ['DefaultStorageCapacityUnits', 'NUMBER'],
        ['MaximumStorageCapacityUnits', 'NUMBER'],
        ['MaximumMembers', 'NUMBER'],
        ['MaximumPendingInvitations', 'NUMBER'],
        ['InvitationLifetimeMs', 'NUMBER']
    ],
    MmoommItemDefinition: [
        ['Code', 'STRING'],
        ['NameEn', 'STRING'],
        ['NameRu', 'STRING'],
        ['UnitCode', 'STRING']
    ]
}

const domainRows = new Map<string, MmoommDomainRow[]>()
const operationLocks = new Map<string, { promise: Promise<void>; release: () => void }>()
const row = (id: string, fields: Record<string, unknown>, version = 1): MmoommDomainRow => ({ id, fields, version })
const objectFor = (codename: string): MmoommDomainObject => {
    const fields = new Map<string, MmoommDomainField>()
    for (const [name, dataType] of fieldNames[codename] ?? []) fields.set(name, { codename: name, columnName: name, dataType })
    return { id: ids.rules, codename, tableName: `obj_${codename.toLowerCase()}`, fields }
}

const domain = {
    resolveObject: jest.fn(async (codename: string) => objectFor(codename)),
    findById: jest.fn(async (codename: string, rowId: string) => {
        const found = domainRows.get(codename)?.find((candidate) => candidate.id === rowId)
        if (!found) throw new MmoommDomainStoreError('ROW_NOT_FOUND')
        if (codename === 'MmoommOrganizationJournalEntry') {
            operationLocks.get(`mmoomm-organization-operation:${ids.application}:${rowId}`)?.release()
        }
        return found
    }),
    findByField: jest.fn(
        async (codename: string, field: string, value: unknown) =>
            domainRows.get(codename)?.find((candidate) => candidate.fields[field] === value) ?? null
    ),
    listByField: jest.fn(async (params: { codename: string; fieldCodename: string; fieldValue: unknown; limit: number }) =>
        (domainRows.get(params.codename) ?? [])
            .filter((candidate) => candidate.fields[params.fieldCodename] === params.fieldValue)
            .slice(0, params.limit)
    ),
    list: jest.fn(async (params: { codename: string; limit: number }) => (domainRows.get(params.codename) ?? []).slice(0, params.limit)),
    insert: jest.fn(async (params: { codename: string; rowId?: string; values: Readonly<Record<string, unknown>> }) => {
        const id = params.rowId
        if (!id) throw new Error('Test fixture requires explicit UUID v7 row IDs')
        const stored = row(id, { ...params.values })
        const rows = domainRows.get(params.codename) ?? []
        rows.push(stored)
        domainRows.set(params.codename, rows)
        if (params.codename === 'MmoommOrganizationJournalEntry') {
            const key = `mmoomm-organization-operation:${ids.application}:${id}`
            operationLocks.get(key)?.release()
        }
        return stored
    }),
    update: jest.fn(),
    lockAdvisory: jest.fn(async (key: string) => {
        if (!key.startsWith('mmoomm-organization-operation:')) return
        while (operationLocks.has(key)) await operationLocks.get(key)?.promise
        let release: () => void = () => undefined
        const promise = new Promise<void>((resolve) => {
            release = resolve
        })
        operationLocks.set(key, {
            promise,
            release: () => {
                operationLocks.delete(key)
                release()
            }
        })
    })
} as unknown as ReturnType<typeof createMmoommDomainStore>

const mockedCreateDomain = createMmoommDomainStore as jest.MockedFunction<typeof createMmoommDomainStore>
const policy = {
    createMmoommOrganizationState: jest.fn((input: unknown) => {
        const values = input as Record<string, unknown>
        const snapshot: OrganizationState = {
            organizationId: String(values.organizationId),
            ownerUserId: String(values.ownerUserId),
            name: String(values.name),
            description: String(values.description),
            revision: 0,
            storageCapacityUnits: Number(values.storageCapacityUnits),
            maximumMembers: Number(values.maximumMembers),
            maximumPendingInvitations: Number(values.maximumPendingInvitations),
            invitationLifetimeMs: Number(values.invitationLifetimeMs),
            members: [
                {
                    membershipId: String(values.ownerMembershipId),
                    userId: String(values.ownerUserId),
                    role: 'owner',
                    status: 'active',
                    joinedAtMs: Number(values.nowMs),
                    removedAtMs: null
                }
            ],
            invitations: [],
            storage: []
        }
        return { ok: true, snapshot, eventType: 'organization.created', eventData: {} }
    }),
    transitionMmoommOrganizationState: jest.fn(),
    calculateMmoommShipOperationsCargo: jest.fn(),
    transferMmoommShipInventory: jest.fn(),
    validateMmoommShipFitting: jest.fn(),
    saveMmoommShipFittingPreset: jest.fn(),
    applyMmoommShipFittingPreset: jest.fn()
} as unknown as MmoommOrganizationPolicyBridge

const runCreate = (payload: Record<string, unknown> = { name: 'Wayfarers', description: 'Shared exploration crew' }) =>
    executeMmoommOrganizationCommand({
        executor,
        context,
        policy,
        commandName: 'mmoomm.organization.create',
        operationId: ids.operation,
        payload,
        nowMs: 1_800_000_000_000
    })

describe('MMOOMM organization command service', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        domainRows.clear()
        operationLocks.clear()
        domainRows.set('MmoommOrganizationRules', [
            row(ids.rules, {
                Code: 'baseline',
                DefaultStorageCapacityUnits: 10000,
                MaximumStorageCapacityUnits: 100000,
                MaximumMembers: 100,
                MaximumPendingInvitations: 100,
                InvitationLifetimeMs: 604800000
            })
        ])
        mockedCreateDomain.mockReturnValue(domain)
    })

    it('uses only the trusted actor and rejects client supplied identity fields', async () => {
        await expect(runCreate({ name: 'Wayfarers', ownerUserId: ids.attacker })).rejects.toThrow()
        expect(mockedCreateDomain).not.toHaveBeenCalled()

        await runCreate()
        expect(policy.createMmoommOrganizationState).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: context.actorId }))
        expect(domain.insert).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'MmoommOrganization',
                values: expect.objectContaining({ OwnerUserId: context.actorId })
            })
        )
        expect(mockedCreateDomain).toHaveBeenCalledWith(
            expect.objectContaining({
                executor,
                actorId: context.actorId,
                workspaceId: context.workspaceId
            })
        )
    })

    it('serializes duplicate operation IDs and writes one organization audit receipt', async () => {
        const [first, retry] = await Promise.all([runCreate(), runCreate()])

        expect(first.response).toEqual(retry.response)
        expect(policy.createMmoommOrganizationState).toHaveBeenCalledTimes(1)
        expect(domain.insert).toHaveBeenCalledTimes(3)
        expect(domainRows.get('MmoommOrganization')).toHaveLength(1)
        expect(domainRows.get('MmoommOrganizationMember')).toHaveLength(1)
        expect(domainRows.get('MmoommOrganizationJournalEntry')).toHaveLength(1)
        expect(domainRows.get('MmoommOrganizationJournalEntry')?.[0]?.fields).toEqual(
            expect.objectContaining({
                ActorUserId: context.actorId,
                OperationId: ids.operation,
                EventType: 'organization.created'
            })
        )
    })
})
