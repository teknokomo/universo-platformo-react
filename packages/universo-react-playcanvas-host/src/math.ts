import type { Vector3Like } from '@universo-react/playcanvas-engine'

const EPSILON = 0.000001

/** Return the Euclidean length of a vector. */
export const vectorLength = (value: Vector3Like): number => Math.hypot(value.x, value.y, value.z)

/** Normalize a vector, using +X for a zero-length vector. */
export const normalizeVector = (value: Vector3Like): Vector3Like => {
    const length = vectorLength(value)
    if (length <= EPSILON) {
        return { x: 1, y: 0, z: 0 }
    }
    return { x: value.x / length, y: value.y / length, z: value.z / length }
}

/** Normalize a direction with a normalized fallback. */
export const normalizeForward = (value: Vector3Like, fallback: Vector3Like = { x: 1, y: 0, z: 0 }): Vector3Like => {
    const length = vectorLength(value)
    if (length > EPSILON) {
        return { x: value.x / length, y: value.y / length, z: value.z / length }
    }
    const fallbackLength = vectorLength(fallback)
    return fallbackLength > EPSILON
        ? { x: fallback.x / fallbackLength, y: fallback.y / fallbackLength, z: fallback.z / fallbackLength }
        : { x: 1, y: 0, z: 0 }
}

/** Add two vectors without mutating either input. */
export const addVector = (a: Vector3Like, b: Vector3Like): Vector3Like => ({
    x: a.x + b.x,
    y: a.y + b.y,
    z: a.z + b.z
})

/** Scale a vector without mutating it. */
export const scaleVector = (value: Vector3Like, scale: number): Vector3Like => ({
    x: value.x * scale,
    y: value.y * scale,
    z: value.z * scale
})

/** Return the dot product of two vectors. */
export const dotVector = (a: Vector3Like, b: Vector3Like): number => a.x * b.x + a.y * b.y + a.z * b.z

/** Return the cross product of two vectors. */
export const crossVector = (a: Vector3Like, b: Vector3Like): Vector3Like => ({
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
})

/** Resolve an entity script instance without exposing PlayCanvas internals. */
export const getEntityScriptInstance = <T>(entity: { script?: unknown } | undefined, scriptName: string): T | null => {
    if (!entity) {
        return null
    }
    const component = entity.script
    if (!component || typeof component !== 'object') {
        return null
    }
    return ((component as Record<string, unknown>)[scriptName] as T | undefined) ?? null
}
