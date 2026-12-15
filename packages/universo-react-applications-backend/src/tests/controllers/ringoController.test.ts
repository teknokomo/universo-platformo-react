import { Readable } from 'node:stream'
import type { Request, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'
import {
    createRingoController,
    ringoMarkConversationReadRequestSchema,
    ringoProviderLinkRequestSchema,
    ringoSendMessageRequestSchema
} from '../../controllers/ringoController'
import * as ringoStore from '../../persistence/ringoStore'
import * as applicationsStore from '../../persistence/applicationsStore'
import * as applicationWorkspaces from '../../services/applicationWorkspaces'
import * as ringoService from '../../services/ringoService'
import { MAX_RINGO_ATTACHMENT_BYTES } from '../../services/ringoMultipart'
import * as runtimeHelpers from '../../shared/runtimeHelpers'
import * as routeGuards from '../../routes/guards'

describe('Ringo attachment upload route limits', () => {
    const applicationId = '019b0000-0000-7000-8000-000000000301'
    const conversationId = '019b0000-0000-7000-8000-000000000302'
    const actorId = '019b0000-0000-7000-8000-000000000303'
    const executor = { query: jest.fn() } as unknown as DbExecutor

    afterEach(() => {
        jest.restoreAllMocks()
    })

    const makeMultipartRequest = (fileName: string, fileContent: Buffer): Request => {
        const boundary = 'ringo-upload-test-boundary'
        const body = Buffer.concat([
            Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="content"\r\n\r\nBounded upload test\r\n--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
                'utf8'
            ),
            fileContent,
            Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
        ])
        const request = Object.assign(Readable.from([body]), {
            headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
            params: { applicationId, conversationId },
            query: {},
            get: jest.fn((name: string) => (name === 'Idempotency-Key' ? '019b0000-0000-7000-8000-000000000304' : undefined)),
            is: jest.fn(() => true)
        })

        return request as unknown as Request
    }

    const makeResponse = (): Response =>
        ({
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis()
        } as unknown as Response)

    it('accepts one content field and one valid attachment', async () => {
        jest.spyOn(runtimeHelpers, 'resolveRuntimeSchema').mockResolvedValue({
            manager: executor,
            userId: actorId,
            schemaName: 'app_019b0000000070008000000000000301',
            currentWorkspaceId: null,
            workspacesEnabled: false
        } as never)
        const attachmentId = '019b0000-0000-7000-8000-000000000305'
        const sendMessage = jest.spyOn(ringoService.RingoService.prototype, 'sendMessage').mockResolvedValue({
            id: '019b0000-0000-7000-8000-000000000306',
            conversationId,
            sequence: '1',
            messageType: 'user',
            sender: 'self',
            content: 'Bounded upload test',
            createdAt: '2026-12-12T00:00:00.000Z',
            systemEvent: null,
            attachments: [
                {
                    id: attachmentId,
                    fileName: 'valid.txt',
                    mediaType: 'text/plain',
                    byteSize: Buffer.byteLength('safe attachment'),
                    sha256: 'a'.repeat(64)
                }
            ],
            idempotentReplay: false
        } as never)
        const controller = createRingoController(() => executor)
        const req = makeMultipartRequest('valid.txt', Buffer.from('safe attachment'))
        const res = makeResponse()

        await controller.sendMessage(req, res)

        expect(res.status).toHaveBeenCalledWith(201)
        expect(sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                content: 'Bounded upload test',
                attachment: expect.objectContaining({
                    fileName: 'valid.txt',
                    mediaType: 'text/plain',
                    content: Buffer.from('safe attachment')
                })
            })
        )
    })

    it.each([
        {
            label: 'unsupported binary content',
            fileName: 'unsupported.bin',
            fileContent: Buffer.from([0, 1, 2]),
            expectedStatus: 400,
            expectedCode: 'RINGO_INVALID_UPLOAD'
        },
        {
            label: 'an attachment larger than 5 MiB',
            fileName: 'oversized.txt',
            fileContent: Buffer.alloc(MAX_RINGO_ATTACHMENT_BYTES + 1, 0x61),
            expectedStatus: 413,
            expectedCode: 'RINGO_ATTACHMENT_TOO_LARGE'
        }
    ])('rejects $label before message persistence', async ({ fileName, fileContent, expectedStatus, expectedCode }) => {
        jest.spyOn(runtimeHelpers, 'resolveRuntimeSchema').mockResolvedValue({
            manager: executor,
            userId: actorId,
            schemaName: 'app_019b0000000070008000000000000301',
            currentWorkspaceId: null,
            workspacesEnabled: false
        } as never)
        const sendMessage = jest.spyOn(ringoService.RingoService.prototype, 'sendMessage')
        const controller = createRingoController(() => executor)
        const req = makeMultipartRequest(fileName, fileContent)
        const res = makeResponse()

        await controller.sendMessage(req, res)

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: expectedCode }))
        expect(res.status).toHaveBeenCalledWith(expectedStatus)
        expect(sendMessage).not.toHaveBeenCalled()
    })
})

describe('Ringo request identity boundary', () => {
    it('rejects client-supplied actor and workspace values', () => {
        expect(
            ringoProviderLinkRequestSchema.safeParse({
                providerApplicationId: '019b0000-0000-7000-8000-000000000001',
                actorId: '019b0000-0000-7000-8000-000000000002',
                workspaceId: '019b0000-0000-7000-8000-000000000003'
            }).success
        ).toBe(false)
        expect(
            ringoSendMessageRequestSchema.safeParse({
                content: 'hello',
                idempotencyKey: '019b0000-0000-7000-8000-000000000004',
                senderId: '019b0000-0000-7000-8000-000000000002',
                workspaceId: '019b0000-0000-7000-8000-000000000003'
            }).success
        ).toBe(false)
    })

    it('keeps idempotency keys in the request header instead of the strict message body', () => {
        expect(
            ringoSendMessageRequestSchema.safeParse({
                content: 'hello'
            }).success
        ).toBe(true)
        expect(
            ringoSendMessageRequestSchema.safeParse({
                content: 'hello',
                idempotencyKey: '019b0000-0000-7000-8000-000000000004'
            }).success
        ).toBe(false)
    })

    it('accepts only a positive PostgreSQL BIGINT visible sequence for read state', () => {
        expect(ringoMarkConversationReadRequestSchema.safeParse({ sequence: '1' }).success).toBe(true)
        expect(ringoMarkConversationReadRequestSchema.safeParse({ sequence: '0' }).success).toBe(false)
        expect(ringoMarkConversationReadRequestSchema.safeParse({ sequence: '9223372036854775808' }).success).toBe(false)
        expect(ringoMarkConversationReadRequestSchema.safeParse({ sequence: '1', actorId: 'forged' }).success).toBe(false)
    })
})

describe('Ringo available provider discovery', () => {
    const applicationId = '019b0000-0000-7000-8000-000000000002'
    const actorId = '019b0000-0000-7000-8000-000000000001'
    const consumerWorkspaceId = '019b0000-0000-7000-8000-000000000003'
    const providerApplicationId = '019b0000-0000-7000-8000-000000000004'
    const providerWorkspaceId = '019b0000-0000-7000-8000-000000000005'
    const secondProviderApplicationId = '019b0000-0000-7000-8000-000000000006'
    const consumerSchemaName = 'app_019b0000000070008000000000000001'
    const providerSchemaName = 'app_019b0000000070008000000000000002'

    afterEach(() => {
        jest.restoreAllMocks()
    })

    const makeRequestAndResponse = (query: Record<string, unknown>) => {
        const req = {
            params: { applicationId },
            query,
            get: jest.fn(() => undefined)
        } as unknown as Request
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis()
        } as unknown as Response
        return { req, res }
    }

    it('requires consumer manager access and returns only safe names with accessible provider workspaces', async () => {
        const query = jest.fn().mockResolvedValue([{ id: providerWorkspaceId, name: 'Workspace North' }])
        const transaction = jest.fn()
        const executor = { query, transaction } as unknown as DbExecutor
        transaction.mockImplementation((callback: (tx: DbExecutor) => Promise<unknown>) => callback(executor))
        jest.spyOn(runtimeHelpers, 'resolveRuntimeSchema').mockResolvedValue({
            manager: executor,
            userId: actorId,
            schemaName: consumerSchemaName,
            currentWorkspaceId: consumerWorkspaceId,
            workspacesEnabled: true
        } as never)
        const ensureManager = jest.spyOn(routeGuards, 'ensureApplicationAccess').mockResolvedValue({
            applicationId,
            isSynthetic: false,
            membership: { role: 'admin' }
        } as never)
        const listCandidates = jest.spyOn(ringoStore, 'listRingoProviderCandidateApplications').mockResolvedValue([
            {
                providerApplicationId,
                providerNameContent: 'Северная станция',
                schemaName: providerSchemaName,
                workspacesEnabled: true
            },
            {
                providerApplicationId: secondProviderApplicationId,
                providerNameContent: secondProviderApplicationId,
                schemaName: null,
                workspacesEnabled: false
            }
        ])
        const resolveWorkspaceAccess = jest.spyOn(applicationWorkspaces, 'resolveRuntimeWorkspaceAccess').mockResolvedValue({
            defaultWorkspaceId: providerWorkspaceId,
            allowedWorkspaceIds: [providerWorkspaceId]
        } as never)
        const controller = createRingoController(() => executor)
        const { req, res } = makeRequestAndResponse({
            workspaceId: consumerWorkspaceId,
            locale: 'ru',
            search: ' Север ',
            limit: '10'
        })

        await controller.listAvailableProviders(req, res)

        expect(ensureManager).toHaveBeenCalledWith(executor, actorId, applicationId, ['owner', 'admin'])
        expect(listCandidates).toHaveBeenCalledWith(executor, {
            applicationId,
            actorId,
            workspaceId: consumerWorkspaceId,
            locale: 'ru',
            search: 'Север',
            limit: 10,
            includeAllApplications: false
        })
        expect(resolveWorkspaceAccess).toHaveBeenCalledWith(executor, {
            schemaName: providerSchemaName,
            workspacesEnabled: true,
            userId: actorId,
            ensurePersonalWorkspace: false,
            allowUnassigned: false
        })
        expect(query).toHaveBeenCalledWith(expect.stringContaining('id = ANY($1::uuid[])'), [[providerWorkspaceId], 50])
        expect(res.json).toHaveBeenCalledWith([
            {
                providerApplicationId,
                providerName: 'Северная станция',
                providerWorkspaces: [{ workspaceId: providerWorkspaceId, workspaceName: 'Workspace North' }]
            },
            {
                providerApplicationId: secondProviderApplicationId,
                providerName: 'Приложение',
                providerWorkspaces: []
            }
        ])
    })

    it('does not query provider candidates when the actor cannot manage the consumer application', async () => {
        const executor = { query: jest.fn(), transaction: jest.fn() } as unknown as DbExecutor
        ;(executor.transaction as jest.Mock).mockImplementation((callback: (tx: DbExecutor) => Promise<unknown>) => callback(executor))
        jest.spyOn(runtimeHelpers, 'resolveRuntimeSchema').mockResolvedValue({
            manager: executor,
            userId: actorId,
            schemaName: consumerSchemaName,
            currentWorkspaceId: null,
            workspacesEnabled: false
        } as never)
        jest.spyOn(routeGuards, 'ensureApplicationAccess').mockRejectedValue(new Error('Access denied'))
        const listCandidates = jest.spyOn(ringoStore, 'listRingoProviderCandidateApplications')
        const controller = createRingoController(() => executor)
        const { req, res } = makeRequestAndResponse({ search: '', limit: '20' })

        await expect(controller.listAvailableProviders(req, res)).rejects.toThrow('Access denied')

        expect(listCandidates).not.toHaveBeenCalled()
        expect(res.json).not.toHaveBeenCalled()
    })

    it('rejects overlong searches and limits before resolving application access', async () => {
        const getExecutor = jest.fn(() => ({ query: jest.fn() } as unknown as DbExecutor))
        const ensureManager = jest.spyOn(routeGuards, 'ensureApplicationAccess')
        const controller = createRingoController(getExecutor)
        const { req, res } = makeRequestAndResponse({ search: 'x'.repeat(121), limit: '51' })

        await controller.listAvailableProviders(req, res)

        expect(res.status).toHaveBeenCalledWith(400)
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'RINGO_INVALID_REQUEST' }))
        expect(getExecutor).not.toHaveBeenCalled()
        expect(ensureManager).not.toHaveBeenCalled()
    })
})

describe('Ringo conversation display names', () => {
    afterEach(() => {
        jest.restoreAllMocks()
    })

    it('replaces UUID-like provider names with a localized fallback', async () => {
        const applicationId = '019b0000-0000-7000-8000-000000000202'
        const actorId = '019b0000-0000-7000-8000-000000000201'
        const conversationId = '019b0000-0000-7000-8000-000000000203'
        const providerApplicationId = '019b0000-0000-7000-8000-000000000204'
        const staleProviderName = '019b0000-0000-7000-8000-000000000299'
        const executor = {
            query: jest.fn().mockResolvedValue([
                {
                    id: conversationId,
                    providerApplicationId,
                    providerName: staleProviderName,
                    workspaceName: null,
                    lastSequence: '0',
                    unreadCount: 0,
                    isSystemEventStream: false,
                    createdAt: '2026-12-11T00:00:00.000Z'
                }
            ])
        } as unknown as DbExecutor
        jest.spyOn(runtimeHelpers, 'resolveRuntimeSchema').mockResolvedValue({
            manager: executor,
            userId: actorId,
            schemaName: 'app_019b0000000070008000000000000202',
            currentWorkspaceId: null,
            workspacesEnabled: false
        } as never)

        const controller = createRingoController(() => executor)
        const req = {
            params: { applicationId },
            query: { locale: 'en', limit: '20' },
            get: jest.fn(() => undefined)
        } as unknown as Request
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis()
        } as unknown as Response

        await controller.listConversations(req, res)

        const responsePayload = (res.json as jest.Mock).mock.calls[0]?.[0]

        expect(responsePayload).toEqual({
            items: [
                expect.objectContaining({
                    id: conversationId,
                    providerApplicationId,
                    providerName: 'Application'
                })
            ],
            nextCursor: null
        })
        expect(JSON.stringify(responsePayload)).not.toContain(staleProviderName)
    })

    it('keeps conversation listing usable when a provider workspace is no longer active', async () => {
        const applicationId = '019b0000-0000-7000-8000-000000000212'
        const actorId = '019b0000-0000-7000-8000-000000000211'
        const conversationId = '019b0000-0000-7000-8000-000000000213'
        const providerApplicationId = '019b0000-0000-7000-8000-000000000214'
        const providerWorkspaceId = '019b0000-0000-7000-8000-000000000215'
        const executor = { query: jest.fn() } as unknown as DbExecutor
        jest.spyOn(runtimeHelpers, 'resolveRuntimeSchema').mockResolvedValue({
            manager: executor,
            userId: actorId,
            schemaName: 'app_019b0000000070008000000000000212',
            currentWorkspaceId: null,
            workspacesEnabled: false
        } as never)
        jest.spyOn(ringoService.RingoService.prototype, 'listConversations').mockResolvedValue({
            items: [
                {
                    id: conversationId,
                    providerApplicationId,
                    providerName: 'Provider',
                    workspaceId: providerWorkspaceId,
                    workspaceName: null,
                    lastSequence: '0',
                    unreadCount: 0,
                    isSystemEventStream: false,
                    createdAt: '2026-12-15T00:00:00.000Z'
                }
            ],
            nextCursor: null
        } as never)
        jest.spyOn(applicationsStore, 'findApplicationSchemaInfo').mockResolvedValue({
            schemaName: 'app_019b0000000070008000000000000214',
            workspacesEnabled: true
        } as never)
        jest.spyOn(ringoStore, 'findActiveRingoWorkspaceName').mockResolvedValue(null)
        const controller = createRingoController(() => executor)
        const req = {
            params: { applicationId },
            query: { locale: 'en', limit: '20' },
            get: jest.fn(() => undefined)
        } as unknown as Request
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis()
        } as unknown as Response

        await controller.listConversations(req, res)

        expect(res.status).not.toHaveBeenCalledWith(404)
        expect(res.json).toHaveBeenCalledWith({
            items: [expect.objectContaining({ id: conversationId, workspaceName: 'Workspace' })],
            nextCursor: null
        })
    })
})

describe('Ringo eligible participant authorization pagination', () => {
    const applicationId = '019b0000-0000-7000-8000-000000000102'
    const actorId = '019b0000-0000-7000-8000-000000000101'
    const conversationId = '019b0000-0000-7000-8000-000000000103'
    const participantOnLaterPageId = '019b0000-0000-7000-8000-000000000104'
    const eligibleUserId = '019b0000-0000-7000-8000-000000000105'

    afterEach(() => {
        jest.restoreAllMocks()
    })

    it('checks every participant page before authorizing the eligibility list', async () => {
        const executor = { query: jest.fn() } as unknown as DbExecutor
        jest.spyOn(runtimeHelpers, 'resolveRuntimeSchema').mockResolvedValue({
            manager: executor,
            userId: actorId,
            schemaName: 'app_019b0000000070008000000000000003',
            currentWorkspaceId: null,
            workspacesEnabled: false
        } as never)
        const listMembers = jest.spyOn(applicationsStore, 'listApplicationMembers').mockResolvedValue({
            items: [
                { userId: participantOnLaterPageId, nickname: 'Already here' },
                { userId: eligibleUserId, nickname: 'New participant' }
            ] as never,
            total: 2
        })
        const listParticipants = jest
            .spyOn(ringoService.RingoService.prototype, 'listParticipants')
            .mockResolvedValueOnce({
                items: [{ userId: '019b0000-0000-7000-8000-000000000106' }],
                nextCursor: 'participants-page-2'
            } as never)
            .mockResolvedValueOnce({
                items: [{ userId: actorId }, { userId: participantOnLaterPageId }],
                nextCursor: null
            } as never)
        const controller = createRingoController(() => executor)
        const req = {
            params: { applicationId, conversationId },
            query: { search: 'new', limit: '20' },
            get: jest.fn(() => undefined)
        } as unknown as Request
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis()
        } as unknown as Response

        await controller.listEligibleParticipants(req, res)

        expect(res.status).not.toHaveBeenCalled()
        expect(listParticipants.mock.calls.map(([input]) => input.cursor)).toEqual([null, 'participants-page-2'])
        expect(listMembers).toHaveBeenCalledWith(executor, {
            applicationId,
            limit: 20,
            offset: 0,
            sortBy: 'created',
            sortOrder: 'asc',
            search: 'new'
        })
        expect(res.json).toHaveBeenCalledWith([{ userId: eligibleUserId, displayName: 'New participant' }])
    })
})
