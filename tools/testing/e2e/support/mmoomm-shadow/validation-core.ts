import { createHash } from 'node:crypto'
import type { LocalizedText, ProjectManifest, SourceDescriptor } from './types'

export const SHADOW_PLAN_LIMITS = {
    maxBytes: 32 * 1024 * 1024,
    maxDepth: 64,
    maxNodes: 200_000,
    maxArrayItems: 10_000,
    maxStringLength: 2 * 1024 * 1024
} as const

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SHA256_PATTERN = /^[a-f0-9]{64}$/i
export const ID_PATTERN = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/
export const CODENAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/
export const SCRIPT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/

export type JsonRecord = Record<string, unknown>
export type SourceInventory = ReadonlyMap<string, string>

export class ShadowPlanValidationError extends Error {
    constructor(path: string, message: string) {
        super(`Invalid MMOOMM shadow plan at ${path}: ${message}`)
        this.name = 'ShadowPlanValidationError'
    }
}

export function fail(path: string, message: string): never {
    throw new ShadowPlanValidationError(path, message)
}

export const record = (value: unknown, path: string): JsonRecord => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'expected an object')
    return value as JsonRecord
}

export const assertKeys = (item: JsonRecord, path: string, allowed: readonly string[], required: readonly string[] = allowed): void => {
    const unknownKey = Object.keys(item).find((key) => !allowed.includes(key))
    if (unknownKey) fail(`${path}.${unknownKey}`, 'unknown field is not accepted by the shadow adapter')
    const missingKey = required.find((key) => !Object.prototype.hasOwnProperty.call(item, key))
    if (missingKey) fail(`${path}.${missingKey}`, 'required field is missing')
}

export const array = (value: unknown, path: string, nonEmpty = false): unknown[] => {
    if (!Array.isArray(value)) return fail(path, 'expected an array')
    if (nonEmpty && value.length === 0) return fail(path, 'must not be empty')
    return value
}

export const text = (value: unknown, path: string, options: { max?: number; pattern?: RegExp; patternLabel?: string } = {}): string => {
    if (typeof value !== 'string' || value.length === 0) return fail(path, 'expected a non-empty string')
    if (value.length > (options.max ?? SHADOW_PLAN_LIMITS.maxStringLength)) return fail(path, 'string exceeds the local size limit')
    if (options.pattern && !options.pattern.test(value)) return fail(path, options.patternLabel ?? 'has an invalid format')
    return value
}

export const integer = (value: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number => {
    if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
        fail(path, `expected a safe integer between ${min} and ${max}`)
    }
    return value as number
}

export const boolean = (value: unknown, path: string): boolean => {
    if (typeof value !== 'boolean') return fail(path, 'expected a boolean')
    return value
}

export const literal = <T extends string | number | boolean>(value: unknown, expected: T, path: string): T => {
    if (value !== expected) fail(path, `expected ${JSON.stringify(expected)}`)
    return expected
}

export const localized = (value: unknown, path: string): LocalizedText => {
    const item = record(value, path)
    assertKeys(item, path, ['en', 'ru'])
    return { en: text(item.en, `${path}.en`, { max: 4096 }), ru: text(item.ru, `${path}.ru`, { max: 4096 }) }
}

export const codename = (value: unknown, path: string): string => text(value, path, { pattern: CODENAME_PATTERN })

export const stringArray = (
    value: unknown,
    path: string,
    options: { nonEmpty?: boolean; pattern?: RegExp; max?: number } = {}
): string[] => {
    const values = array(value, path, options.nonEmpty).map((entry, index) =>
        text(entry, `${path}[${index}]`, { max: options.max ?? 4096, pattern: options.pattern })
    )
    unique(values, path)
    return values
}

export const numberValue = (value: unknown, path: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'expected a finite number')
    return value as number
}

export const safeRelativeFile = (value: unknown, path: string): string => {
    const file = text(value, path, { max: 1024 })
    if (file.includes('\\') || file.includes('\0') || file.startsWith('/') || /^[A-Za-z]:/.test(file)) {
        fail(path, 'expected a portable relative source path')
    }
    if (file.split('/').some((segment) => !segment || segment === '.' || segment === '..')) fail(path, 'path traversal is not allowed')
    return file
}

export const sha256 = (value: unknown, path: string): string =>
    text(value, path, { pattern: SHA256_PATTERN, patternLabel: 'expected SHA-256 hex' })

const assertInventoryHash = (descriptor: SourceDescriptor, inventory: SourceInventory, path: string): void => {
    if (inventory.get(descriptor.file) !== descriptor.sha256) fail(path, 'does not match sourceBundle.files')
}

export const source = (value: unknown, path: string, requireText: boolean, inventory?: SourceInventory): SourceDescriptor => {
    const item = record(value, path)
    assertKeys(item, path, ['file', 'sha256', 'text'], requireText ? ['file', 'sha256', 'text'] : ['file', 'sha256'])
    const descriptor: SourceDescriptor = {
        file: safeRelativeFile(item.file, `${path}.file`),
        sha256: sha256(item.sha256, `${path}.sha256`)
    }
    if (inventory) assertInventoryHash(descriptor, inventory, `${path}.sha256`)
    if (requireText) {
        const sourceText = text(item.text, `${path}.text`, { max: SHADOW_PLAN_LIMITS.maxStringLength })
        if (createHash('sha256').update(sourceText, 'utf8').digest('hex') !== descriptor.sha256) {
            fail(`${path}.sha256`, 'does not match source.text')
        }
        Object.assign(descriptor, { text: sourceText })
    } else if (Object.prototype.hasOwnProperty.call(item, 'text')) {
        text(item.text, `${path}.text`)
    }
    return descriptor
}

export const manifest = (value: unknown, path: string, inventory?: SourceInventory): ProjectManifest => {
    const item = record(value, path)
    assertKeys(item, path, ['file', 'sha256'])
    const descriptor = { file: safeRelativeFile(item.file, `${path}.file`), sha256: sha256(item.sha256, `${path}.sha256`) }
    if (inventory) assertInventoryHash(descriptor, inventory, `${path}.sha256`)
    return descriptor
}

export const unique = (values: string[], path: string): void => {
    if (new Set(values).size !== values.length) fail(path, 'contains duplicate identities')
}

/** Compact deterministic JSON used by the product plan's canonical content hashes. */
export const canonicalizeShadowJson = (value: unknown): string => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) return `[${value.map(canonicalizeShadowJson).join(',')}]`
    const item = value as JsonRecord
    return `{${Object.keys(item)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalizeShadowJson(item[key])}`)
        .join(',')}}`
}

/** SHA-256 of compact, recursively key-sorted JSON. */
export const sha256ShadowJson = (value: unknown): string => createHash('sha256').update(canonicalizeShadowJson(value), 'utf8').digest('hex')

/** Rejects non-JSON values, pollution keys and unbounded structures before schema checks. */
export const assertSafeShadowJson = (value: unknown, path = '$'): void => {
    let nodes = 0
    const visit = (current: unknown, currentPath: string, depth: number): void => {
        nodes += 1
        if (nodes > SHADOW_PLAN_LIMITS.maxNodes) fail(path, 'JSON node count exceeds the local limit')
        if (depth > SHADOW_PLAN_LIMITS.maxDepth) fail(currentPath, 'JSON nesting exceeds the local limit')
        if (current === null || typeof current === 'boolean') return
        if (typeof current === 'string') {
            if (current.length > SHADOW_PLAN_LIMITS.maxStringLength) fail(currentPath, 'JSON string exceeds the local limit')
            return
        }
        if (typeof current === 'number') {
            if (!Number.isFinite(current)) fail(currentPath, 'non-finite JSON numbers are not allowed')
            return
        }
        if (typeof current !== 'object') fail(currentPath, 'value is not JSON-safe')
        if (Array.isArray(current)) {
            if (current.length > SHADOW_PLAN_LIMITS.maxArrayItems) fail(currentPath, 'JSON array exceeds the local limit')
            current.forEach((entry, index) => visit(entry, `${currentPath}[${index}]`, depth + 1))
            return
        }
        const prototype = Object.getPrototypeOf(current)
        if (prototype !== Object.prototype && prototype !== null) fail(currentPath, 'non-plain objects are not allowed')
        for (const [key, entry] of Object.entries(current as JsonRecord)) {
            if (DANGEROUS_KEYS.has(key)) fail(`${currentPath}.${key}`, 'dangerous object keys are not allowed')
            visit(entry, `${currentPath}.${key}`, depth + 1)
        }
    }
    visit(value, path, 0)
}
