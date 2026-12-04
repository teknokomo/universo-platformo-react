type JsonPathPart = string | number

type Json0Component = {
    p: JsonPathPart[]
    od?: unknown
    oi?: unknown
    ld?: unknown
    li?: unknown
}

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Creates a JSON0 operation that changes only the portions of a scene snapshot
 * that differ. Keeping object paths granular lets concurrent scene edits to
 * unrelated entities and fields survive a canonical REST snapshot refresh.
 */
export const createJson0SnapshotDiff = (current: Record<string, unknown>, next: Record<string, unknown>): Json0Component[] => {
    const operation: Json0Component[] = []

    const diff = (previous: unknown, value: unknown, path: JsonPathPart[], parentIsArray = false): void => {
        if (Object.is(previous, value)) return

        if (Array.isArray(previous) && Array.isArray(value)) {
            const sharedLength = Math.min(previous.length, value.length)
            for (let index = 0; index < sharedLength; index += 1) {
                diff(previous[index], value[index], [...path, index], true)
            }
            for (let index = previous.length - 1; index >= value.length; index -= 1) {
                operation.push({ p: [...path, index], ld: previous[index] })
            }
            for (let index = sharedLength; index < value.length; index += 1) {
                operation.push({ p: [...path, index], li: value[index] })
            }
            return
        }

        if (isJsonObject(previous) && isJsonObject(value)) {
            const previousKeys = Object.keys(previous).sort()
            const nextKeys = Object.keys(value).sort()
            for (const key of previousKeys) {
                if (!Object.hasOwn(value, key)) {
                    operation.push({ p: [...path, key], od: previous[key] })
                }
            }
            for (const key of nextKeys) {
                if (!Object.hasOwn(previous, key)) {
                    operation.push({ p: [...path, key], oi: value[key] })
                } else {
                    diff(previous[key], value[key], [...path, key])
                }
            }
            return
        }

        operation.push(parentIsArray ? { p: path, ld: previous, li: value } : { p: path, od: previous, oi: value })
    }

    diff(current, next, [])
    return operation
}
