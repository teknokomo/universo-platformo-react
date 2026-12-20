import assert from 'node:assert/strict'
import test from 'node:test'
import { restartManagedBackendForE2E, startManagedBackendRestartControl } from './managedBackendRestart.mjs'

const withRestartEnvironment = async (control, work) => {
    const previousUrl = process.env.E2E_MANAGED_BACKEND_RESTART_URL
    const previousToken = process.env.E2E_MANAGED_BACKEND_RESTART_TOKEN
    process.env.E2E_MANAGED_BACKEND_RESTART_URL = control.url
    process.env.E2E_MANAGED_BACKEND_RESTART_TOKEN = control.token
    try {
        return await work()
    } finally {
        if (previousUrl === undefined) delete process.env.E2E_MANAGED_BACKEND_RESTART_URL
        else process.env.E2E_MANAGED_BACKEND_RESTART_URL = previousUrl
        if (previousToken === undefined) delete process.env.E2E_MANAGED_BACKEND_RESTART_TOKEN
        else process.env.E2E_MANAGED_BACKEND_RESTART_TOKEN = previousToken
    }
}

test('managed backend restart control is loopback-only, authenticated, and one-shot', async () => {
    let restartCount = 0
    const control = await startManagedBackendRestartControl(async () => {
        restartCount += 1
    })

    try {
        assert.equal(new URL(control.url).hostname, '127.0.0.1')

        const unauthorized = await fetch(control.url, { method: 'POST' })
        assert.equal(unauthorized.status, 401)
        assert.equal(restartCount, 0)

        await withRestartEnvironment(control, async () => {
            assert.equal(await restartManagedBackendForE2E(), true)
        })
        assert.equal(restartCount, 1)

        const duplicate = await fetch(control.url, {
            method: 'POST',
            headers: { authorization: `Bearer ${control.token}` }
        })
        assert.equal(duplicate.status, 409)
        assert.equal(restartCount, 1)
    } finally {
        await control.close()
    }
})

test('managed backend restart helper fails when this runner did not expose a control', async () => {
    const previousUrl = process.env.E2E_MANAGED_BACKEND_RESTART_URL
    const previousToken = process.env.E2E_MANAGED_BACKEND_RESTART_TOKEN
    delete process.env.E2E_MANAGED_BACKEND_RESTART_URL
    delete process.env.E2E_MANAGED_BACKEND_RESTART_TOKEN
    try {
        await assert.rejects(restartManagedBackendForE2E(), /does not own a managed backend restart control/u)
    } finally {
        if (previousUrl !== undefined) process.env.E2E_MANAGED_BACKEND_RESTART_URL = previousUrl
        if (previousToken !== undefined) process.env.E2E_MANAGED_BACKEND_RESTART_TOKEN = previousToken
    }
})
