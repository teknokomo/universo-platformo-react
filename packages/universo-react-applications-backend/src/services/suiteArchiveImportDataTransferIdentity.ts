import { createHash } from 'node:crypto'
import { isUuidV7, isValidUuid } from '@universo-react/utils'

const SHA256_PATTERN = /^[a-f0-9]{64}$/u
const UUID_V7_MAX_TIMESTAMP_MS = 0xffffffffffff

export interface SuiteArchiveDataTransferTargetRecordIdentityInput {
    readonly snapshotId: string
    readonly snapshotCapturedAt: string
    readonly sourceApplicationId: string
    readonly targetApplicationId: string
    readonly datasetKey: string
    readonly importingUserId: string
    readonly sourceRecordSha256: string
    readonly mappingSha256: string
}

/** Derives a stable UUID v7 for one source record and its authenticated target mapping. */
export const createSuiteArchiveDataTransferTargetRecordId = (input: SuiteArchiveDataTransferTargetRecordIdentityInput): string => {
    const timestamp = Date.parse(input.snapshotCapturedAt)
    if (
        !input.snapshotId ||
        !isUuidV7(input.snapshotId) ||
        !Number.isSafeInteger(timestamp) ||
        timestamp < 0 ||
        timestamp > UUID_V7_MAX_TIMESTAMP_MS ||
        !isUuidV7(input.sourceApplicationId) ||
        !isUuidV7(input.targetApplicationId) ||
        !isValidUuid(input.importingUserId) ||
        !/^[a-z0-9][a-z0-9.-]{0,127}$/u.test(input.datasetKey) ||
        !SHA256_PATTERN.test(input.sourceRecordSha256) ||
        !SHA256_PATTERN.test(input.mappingSha256)
    ) {
        throw new TypeError('Suite data-transfer target identity input is invalid')
    }

    const identity = JSON.stringify([
        input.snapshotId,
        input.sourceApplicationId.toLowerCase(),
        input.targetApplicationId.toLowerCase(),
        input.datasetKey,
        input.importingUserId.toLowerCase(),
        input.sourceRecordSha256,
        input.mappingSha256
    ])
    const entropy = createHash('sha256').update(identity, 'utf8').digest('hex')
    const timestampHex = timestamp.toString(16).padStart(12, '0')
    const versionAndRandA = `7${entropy.slice(0, 3)}`
    const clockSequenceHigh = ((Number.parseInt(entropy[3]!, 16) & 0x03) | 0x08).toString(16)
    const clockSequence = `${clockSequenceHigh}${entropy.slice(4, 7)}`
    const node = entropy.slice(7, 19)
    const identifier = `${timestampHex.slice(0, 8)}-${timestampHex.slice(8, 12)}-${versionAndRandA}-${clockSequence}-${node}`
    if (!isUuidV7(identifier)) throw new TypeError('Derived suite data-transfer target identity is invalid')
    return identifier
}
