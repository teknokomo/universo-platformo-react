import { createHash } from 'node:crypto'
import stableStringify from 'json-stable-stringify'
import type { SuiteArchiveImportBlocker } from './suiteArchiveImportSchema'
import { SuiteArchiveImportValidationError, type JsonRecord } from './suiteArchiveImportContracts'

export const asRecord = (value: unknown): JsonRecord | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null

export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

export const stableJson = (value: unknown): string => {
    const serialized = stableStringify(value)
    if (typeof serialized !== 'string') throw new SuiteArchiveImportValidationError(422, 'INVALID_ARCHIVE_JSON')
    return serialized
}

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

export const addBlocker = (blockers: SuiteArchiveImportBlocker[], code: string, message: string): void => {
    if (!blockers.some((blocker) => blocker.code === code)) blockers.push({ code, message })
}
