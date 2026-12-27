import { waitForRlsRequestTransactionCleanup } from '@universo-react/auth-backend'
import type { RequestHandler, Response } from 'express'

type RlsCleanupWaiter = (response: Response) => Promise<void>

/** Create one process-wide admission gate for suite archive apply requests. */
export const createSuiteArchiveImportAdmission = (
    waitForCleanup: RlsCleanupWaiter = waitForRlsRequestTransactionCleanup
): RequestHandler => {
    let importInProgress = false

    return (req, res, next) => {
        if (req.query.mode !== 'apply') {
            next()
            return
        }

        if (importInProgress) {
            res.status(409).json({ error: 'SUITE_ARCHIVE_IMPORT_ALREADY_IN_PROGRESS' })
            return
        }

        importInProgress = true
        let released = false
        let cleanupWaitStarted = false
        const releaseAdmission = () => {
            if (released) return
            released = true
            importInProgress = false
        }
        const releaseAfterRlsCleanup = () => {
            if (cleanupWaitStarted) return
            cleanupWaitStarted = true
            void waitForCleanup(res)
                .catch(() => undefined)
                .finally(releaseAdmission)
        }

        res.once('finish', releaseAfterRlsCleanup)
        res.once('close', releaseAfterRlsCleanup)
        next()
    }
}

/** Fail fast before request-scoped RLS acquires a pool connection for a competing apply request. */
export const suiteArchiveImportAdmission: RequestHandler = createSuiteArchiveImportAdmission()
