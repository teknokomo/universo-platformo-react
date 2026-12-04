jest.mock('@universo-react/utils', () => ({
    ...jest.requireActual('@universo-react/utils'),
    getRequestDbSession: jest.fn(),
    isAdminPanelEnabled: jest.fn()
}))

jest.mock('../persistence/settingsStore', () => ({
    listSettings: jest.fn(),
    findSetting: jest.fn(),
    upsertSetting: jest.fn(),
    bulkUpsertSettings: jest.fn(),
    deleteSetting: jest.fn(),
    transformSettingRow: jest.fn((row: unknown) => row)
}))

import type { NextFunction, Request, Response } from 'express'
import { getRequestDbSession, isAdminPanelEnabled } from '@universo-react/utils'
import { createEnsureGlobalAccess, type RequestWithGlobalRole } from './ensureGlobalAccess'
import { createAdminSettingsRoutes } from '../routes/adminSettingsRoutes'
import { listSettings } from '../persistence/settingsStore'

const express = require('express') as typeof import('express')
const request = require('supertest') as typeof import('supertest')

const getRequestDbSessionMock = getRequestDbSession as jest.MockedFunction<typeof getRequestDbSession>
const isAdminPanelEnabledMock = isAdminPanelEnabled as jest.MockedFunction<typeof isAdminPanelEnabled>
const listSettingsMock = listSettings as jest.MockedFunction<typeof listSettings>

const createServices = (overrides?: {
    canAccessAdmin?: boolean
    isSuperuser?: boolean
    hasPermission?: boolean
    roleCodename?: string | null
}) => {
    const globalAccessService = {
        canAccessAdmin: jest.fn().mockResolvedValue(overrides?.canAccessAdmin ?? true),
        isSuperuser: jest.fn().mockResolvedValue(overrides?.isSuperuser ?? false),
        getGlobalRoleCodename: jest.fn().mockResolvedValue(overrides?.roleCodename ?? 'administrator')
    }
    const permissionService = {
        hasPermission: jest.fn().mockResolvedValue(overrides?.hasPermission ?? true)
    }

    return { globalAccessService, permissionService }
}

const invokeGuard = async (input: { userId?: string; services?: ReturnType<typeof createServices> } = {}) => {
    const services = input.services ?? createServices()
    const req = { user: input.userId ? { id: input.userId } : undefined } as RequestWithGlobalRole
    const next = jest.fn<ReturnType<NextFunction>, Parameters<NextFunction>>()
    const middleware = createEnsureGlobalAccess(services as never)('settings', 'read')

    await middleware(req, {} as Response, next)
    return { next, req, ...services }
}

const forwardedStatus = (next: jest.Mock): number | undefined => {
    const error = next.mock.calls[0]?.[0] as { status?: number } | undefined
    return error?.status
}

describe('createEnsureGlobalAccess', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        getRequestDbSessionMock.mockReturnValue(undefined)
        isAdminPanelEnabledMock.mockReturnValue(true)
        listSettingsMock.mockResolvedValue([])
    })

    it('denies access when the admin panel is disabled', async () => {
        isAdminPanelEnabledMock.mockReturnValue(false)
        const { next, globalAccessService } = await invokeGuard({ userId: 'user-1' })

        expect(forwardedStatus(next)).toBe(403)
        expect(globalAccessService.canAccessAdmin).not.toHaveBeenCalled()
    })

    it('requires an authenticated user', async () => {
        const { next, globalAccessService } = await invokeGuard()

        expect(forwardedStatus(next)).toBe(401)
        expect(globalAccessService.canAccessAdmin).not.toHaveBeenCalled()
    })

    it('denies users without global admin access', async () => {
        const services = createServices({ canAccessAdmin: false })
        const { next, globalAccessService } = await invokeGuard({ userId: 'user-1', services })

        expect(forwardedStatus(next)).toBe(403)
        expect(globalAccessService.isSuperuser).not.toHaveBeenCalled()
    })

    it('denies users who lack the requested module permission', async () => {
        const services = createServices({ hasPermission: false })
        const { next, globalAccessService, permissionService } = await invokeGuard({ userId: 'user-1', services })

        expect(forwardedStatus(next)).toBe(403)
        expect(permissionService.hasPermission).toHaveBeenCalledWith('user-1', 'settings', 'read', undefined, undefined)
        expect(globalAccessService.getGlobalRoleCodename).not.toHaveBeenCalled()
    })

    it('allows a superuser to bypass module permissions', async () => {
        const services = createServices({ isSuperuser: true, hasPermission: false })
        const { next, permissionService } = await invokeGuard({ userId: 'user-1', services })

        expect(next).toHaveBeenCalledTimes(1)
        expect(next).toHaveBeenCalledWith()
        expect(permissionService.hasPermission).not.toHaveBeenCalled()
    })

    it('allows a permitted administrator and attaches role context', async () => {
        const services = createServices({ roleCodename: 'platform-editor' })
        const { next, req } = await invokeGuard({ userId: 'user-1', services })

        expect(next).toHaveBeenCalledTimes(1)
        expect(next).toHaveBeenCalledWith()
        expect(req.globalRole).toBe('platform-editor')
        expect(req.hasGlobalAccess).toBe(true)
    })

    it('denies a settings route before reading settings when global access is absent', async () => {
        const session = { query: jest.fn(), isReleased: jest.fn(() => false) }
        getRequestDbSessionMock.mockReturnValue(session as never)
        const services = createServices({ canAccessAdmin: false })
        const app = express()

        app.use((req: Request, _res: Response, next: NextFunction) => {
            ;(req as RequestWithGlobalRole).user = { id: 'user-1' }
            next()
        })
        app.use(
            '/settings',
            createAdminSettingsRoutes({
                globalAccessService: services.globalAccessService as never,
                permissionService: services.permissionService as never,
                getDbExecutor: () => ({ query: jest.fn(), transaction: jest.fn(), isReleased: jest.fn(() => false) } as never)
            })
        )
        app.use((error: { status?: number; statusCode?: number; message?: string }, _req: Request, res: Response, _next: NextFunction) => {
            res.status(error.statusCode ?? error.status ?? 500).json({ error: error.message })
        })

        const response = await request(app).get('/settings')

        expect(response.status).toBe(403)
        expect(services.globalAccessService.canAccessAdmin).toHaveBeenCalledWith('user-1', session)
        expect(listSettingsMock).not.toHaveBeenCalled()
    })
})
