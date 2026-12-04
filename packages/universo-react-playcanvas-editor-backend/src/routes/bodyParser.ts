import express, { type RequestHandler } from 'express'

const MIB = 1024 * 1024

/** Covers the bounded 5 MiB scene document after worst-case JSON escaping. */
export const EDITOR_SCENE_JSON_BODY_LIMIT_BYTES = 16 * MIB

/** Covers the 5 MiB UTF-16 sourcefile limit after worst-case JSON escaping. */
export const EDITOR_SOURCE_FILE_JSON_BODY_LIMIT_BYTES = 32 * MIB

const createJsonAndUrlEncodedBodyParser = (limit: number): RequestHandler => {
    const jsonParser = express.json({ limit, type: ['application/json', 'application/*+json'] })
    const urlEncodedParser = express.urlencoded({ limit, extended: true })

    return (req, res, next) => {
        jsonParser(req, res, (error) => {
            if (error) {
                next(error)
                return
            }
            urlEncodedParser(req, res, next)
        })
    }
}

export const createEditorSceneJsonBodyParser = (limit = EDITOR_SCENE_JSON_BODY_LIMIT_BYTES): RequestHandler =>
    createJsonAndUrlEncodedBodyParser(limit)

export const createEditorSourceFileJsonBodyParser = (limit = EDITOR_SOURCE_FILE_JSON_BODY_LIMIT_BYTES): RequestHandler =>
    createJsonAndUrlEncodedBodyParser(limit)
