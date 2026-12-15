import path from 'node:path'
import type { DbExecutor } from '@universo-react/utils'
import { createLocalizedContent } from '@universo-react/utils'
import { upsertPackageRegistryItem } from '../../../persistence'
import { MetahubValidationError } from '../../shared/domainErrors'

export interface GitPackageIngestionInput {
    packageName: string
    version: string
    repositoryUrl: string
    revision: string
    integrity: string
    artifactPath: string
    productId: string
    protocolVersion: number
    schemaFingerprint: string
    runtimeTargets: Array<'server' | 'client'>
    userId?: string | null
}

export const validateGitPackageRepositoryUrl = (value: string): void => {
    let url: URL
    try {
        url = new URL(value)
    } catch {
        throw new MetahubValidationError('Package repository URL is invalid', {
            messageCode: 'packages.source.invalid'
        })
    }
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.search || url.hash) {
        throw new MetahubValidationError('Only credential-free approved HTTPS GitHub package sources are allowed', {
            messageCode: 'packages.source.invalid'
        })
    }
}

export const ingestGitPackage = async (executor: DbExecutor, input: GitPackageIngestionInput) => {
    validateGitPackageRepositoryUrl(input.repositoryUrl)
    if (!/^[a-f0-9]{40}$/u.test(input.revision)) {
        throw new MetahubValidationError('Package Git revision must be a full commit SHA', {
            messageCode: 'packages.source.invalid'
        })
    }
    if (!/^[a-f0-9]{64}$/u.test(input.integrity)) {
        throw new MetahubValidationError('Package integrity must be a SHA-256 digest', {
            messageCode: 'packages.source.invalid'
        })
    }
    if (input.runtimeTargets.length === 0) {
        throw new MetahubValidationError('Package runtime targets are required', {
            messageCode: 'packages.source.invalid'
        })
    }
    if (
        !path.isAbsolute(input.artifactPath) ||
        !input.productId.trim() ||
        !Number.isInteger(input.protocolVersion) ||
        input.protocolVersion <= 0
    ) {
        throw new MetahubValidationError('Verified package artifact metadata is incomplete', {
            messageCode: 'packages.source.invalid'
        })
    }
    if (!input.schemaFingerprint.trim()) {
        throw new MetahubValidationError('Package schema fingerprint is required', {
            messageCode: 'packages.source.invalid'
        })
    }

    return upsertPackageRegistryItem(executor, {
        packageName: input.packageName,
        version: input.version,
        displayName: createLocalizedContent('en', input.packageName),
        source: {
            kind: 'git',
            packageName: input.packageName,
            importName: input.packageName,
            upstreamPackageName: input.packageName,
            upstreamVersion: input.version,
            runtimeTargets: input.runtimeTargets,
            repositoryUrl: input.repositoryUrl,
            revision: input.revision,
            integrity: input.integrity,
            artifactPath: input.artifactPath,
            productId: input.productId,
            protocolVersion: input.protocolVersion,
            schemaFingerprint: input.schemaFingerprint
        },
        userId: input.userId
    })
}
