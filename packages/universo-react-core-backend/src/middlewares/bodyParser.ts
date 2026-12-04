import express, { type Application, type Request, type RequestHandler } from 'express'

type RequestBodyParserOptions = {
    standardBodySizeLimit: string
    matchmakingBodySizeLimit?: number
    isMatchmakingRequest: (request: Request) => boolean
    shouldDeferStandardBodyParsing?: (request: Request) => boolean
}

/**
 * Leaves matchmaking bodies untouched for its dedicated, size-limited parser.
 * Other requests retain the Express parser's built-in Content-Type checks.
 */
export const applyBodyParserWhen =
    (shouldParse: (request: Request) => boolean, bodyParser: RequestHandler): RequestHandler =>
    (req, res, next) => {
        if (!shouldParse(req)) {
            next()
            return
        }

        bodyParser(req, res, next)
    }

/**
 * Registers bounded shared parsers before CSRF. Exact large API write routes
 * are left unread until their authenticated, rate-limited route-local parsers.
 * Express skips unsupported media types, including multipart uploads.
 */
export const installRequestBodyParsers = (
    app: Application,
    { standardBodySizeLimit, matchmakingBodySizeLimit, isMatchmakingRequest, shouldDeferStandardBodyParsing }: RequestBodyParserOptions
): void => {
    const isStandardJsonRequest = (request: Request): boolean =>
        !isMatchmakingRequest(request) && !(shouldDeferStandardBodyParsing?.(request) ?? false)
    const isStandardUrlEncodedRequest = (request: Request): boolean =>
        !isMatchmakingRequest(request) && !(shouldDeferStandardBodyParsing?.(request) ?? false)
    app.use(applyBodyParserWhen(isStandardJsonRequest, express.json({ limit: standardBodySizeLimit })))
    app.use(applyBodyParserWhen(isStandardUrlEncodedRequest, express.urlencoded({ limit: standardBodySizeLimit, extended: true })))

    if (matchmakingBodySizeLimit === undefined) return

    app.use(applyBodyParserWhen(isMatchmakingRequest, express.json({ limit: matchmakingBodySizeLimit })))
    app.use(applyBodyParserWhen(isMatchmakingRequest, express.urlencoded({ limit: matchmakingBodySizeLimit, extended: true })))
}
