import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

const RESTART_PATH = '/restart-backend'
const RESTART_TIMEOUT_MS = 180_000

const respond = (response, statusCode, payload) => {
    if (response.destroyed || response.writableEnded) return
    response.writeHead(statusCode, {
        'cache-control': 'no-store',
        'content-type': 'application/json; charset=utf-8'
    })
    response.end(JSON.stringify(payload))
}

const isLoopbackAddress = (address) => address === '127.0.0.1' || address === '::ffff:127.0.0.1'

export const startManagedBackendRestartControl = async (restartBackend) => {
    if (typeof restartBackend !== 'function') throw new TypeError('A backend restart callback is required')

    const token = randomBytes(32).toString('hex')
    const expectedToken = Buffer.from(token)
    let restartConsumed = false
    let activeRestartPromise

    const server = createServer((request, response) => {
        if (!isLoopbackAddress(request.socket.remoteAddress)) {
            respond(response, 403, { error: 'loopback_only' })
            return
        }

        let requestUrl
        try {
            requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1')
        } catch {
            respond(response, 400, { error: 'invalid_request' })
            return
        }

        if (requestUrl.pathname !== RESTART_PATH || requestUrl.search) {
            respond(response, 404, { error: 'not_found' })
            return
        }
        if (request.method !== 'POST') {
            respond(response, 405, { error: 'method_not_allowed' })
            return
        }
        if (request.headers['transfer-encoding'] || (request.headers['content-length'] && request.headers['content-length'] !== '0')) {
            request.resume()
            respond(response, 400, { error: 'request_body_not_supported' })
            return
        }

        const authorization = request.headers.authorization
        const suppliedToken =
            typeof authorization === 'string' && authorization.startsWith('Bearer ')
                ? Buffer.from(authorization.slice('Bearer '.length))
                : Buffer.alloc(0)
        const tokenMatches = suppliedToken.length === expectedToken.length && timingSafeEqual(suppliedToken, expectedToken)
        if (!tokenMatches) {
            respond(response, 401, { error: 'unauthorized' })
            return
        }
        if (restartConsumed) {
            respond(response, 409, { error: 'restart_already_used' })
            return
        }

        restartConsumed = true
        activeRestartPromise = Promise.resolve()
            .then(restartBackend)
            .then(
                () => respond(response, 200, { status: 'restarted' }),
                () => respond(response, 503, { error: 'backend_restart_failed' })
            )
            .finally(() => {
                activeRestartPromise = undefined
            })
    })
    server.requestTimeout = RESTART_TIMEOUT_MS

    await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
    })

    const address = server.address()
    if (!address || typeof address === 'string') {
        await new Promise((resolve) => server.close(resolve))
        throw new Error('Managed backend restart control did not bind to a TCP loopback port')
    }

    return Object.freeze({
        url: `http://127.0.0.1:${address.port}${RESTART_PATH}`,
        token,
        close: async () => {
            if (activeRestartPromise) await activeRestartPromise
            if (!server.listening) return
            await new Promise((resolve, reject) => {
                server.close((error) => (error ? reject(error) : resolve()))
            })
        }
    })
}

export const restartManagedBackendForE2E = async () => {
    const controlUrl = process.env.E2E_MANAGED_BACKEND_RESTART_URL?.trim()
    const token = process.env.E2E_MANAGED_BACKEND_RESTART_TOKEN?.trim()
    if (!controlUrl || !/^[a-f0-9]{64}$/u.test(token ?? '')) {
        throw new Error('This E2E run does not own a managed backend restart control')
    }

    let parsedUrl
    try {
        parsedUrl = new URL(controlUrl)
    } catch {
        throw new Error('The managed backend restart control URL is invalid')
    }
    if (parsedUrl.protocol !== 'http:' || parsedUrl.hostname !== '127.0.0.1' || parsedUrl.pathname !== RESTART_PATH || parsedUrl.search) {
        throw new Error('The managed backend restart control must use its loopback endpoint')
    }

    let response
    try {
        response = await fetch(parsedUrl, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(RESTART_TIMEOUT_MS)
        })
    } catch {
        throw new Error('The managed E2E backend restart request failed')
    }

    let payload
    try {
        payload = await response.json()
    } catch {
        throw new Error('The managed E2E backend restart returned an invalid response')
    }
    if (!response.ok || payload?.status !== 'restarted') {
        throw new Error(`The managed E2E backend restart failed with HTTP ${response.status}`)
    }
    return true
}
