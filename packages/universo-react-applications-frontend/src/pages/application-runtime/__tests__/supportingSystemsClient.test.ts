import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserShipIntegrityClient } from '../supportingSystemsClient'

const applicationId = '018f0000-0000-7000-8000-000000000101'
const widgetId = '018f0000-0000-7000-8000-000000000103'
const operationId = '018f0000-0000-7000-8000-000000000104'

afterEach(() => requestMock.mockReset())

describe('MMOOMM ship integrity host capability', () => {
    it('accepts the server localized ship name in a snapshot response', async () => {
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId,
            status: 'completed',
            result: {
                kind: 'snapshot',
                snapshot: {
                    shipName: { en: 'Rookie Ship', ru: 'Стартовый корабль' },
                    systemName: { en: 'Sol', ru: 'Солнце' },
                    revision: 0,
                    serverNowMs: 1_000,
                    integrity: 100,
                    maxIntegrity: 100,
                    defenseRating: 8,
                    disabled: false,
                    assetRetained: true,
                    hazard: {
                        name: { en: 'Dust storm', ru: 'Пылевая буря' },
                        description: { en: 'Controlled test hazard.', ru: 'Контролируемая тестовая опасность.' },
                        damagePerActivation: 5,
                        cooldownMs: 30_000,
                        lastActivatedAtMs: null
                    },
                    repair: {
                        available: false,
                        name: { en: 'Hull service', ru: 'Ремонт корпуса' },
                        description: { en: 'Repairs ship integrity.', ru: 'Восстанавливает целостность корабля.' },
                        stationName: null,
                        maximumRestorableIntegrity: 0,
                        materials: [{ name: { en: 'Alloy', ru: 'Сплав' }, costPerIntegrity: 1, availableQuantity: 0 }]
                    },
                    history: []
                }
            }
        })
        const client = createMmoommBrowserShipIntegrityClient({ applicationId, workspaceId: null, widgetId })

        await expect(
            client.execute({
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.ship-integrity.snapshot',
                payload: {}
            })
        ).resolves.toMatchObject({
            operationId,
            status: 'completed',
            result: { kind: 'snapshot', snapshot: { shipName: { en: 'Rookie Ship', ru: 'Стартовый корабль' } } }
        })
        client.dispose()
    })
})
