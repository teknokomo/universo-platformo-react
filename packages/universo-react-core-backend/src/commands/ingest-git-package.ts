import { createHash } from 'node:crypto'
import path from 'node:path'
import { Flags } from '@oclif/core'
import {
    computeProductRuntimeArtifactIntegrity,
    loadProductRuntimeAdapter,
    ProductRuntimeAdapterRegistry,
    type ProductRuntimeAdapterSource
} from '@universo-react/applications-backend'
import { destroyKnex, getPoolExecutor, initKnex } from '@universo-react/database'
import { ingestGitPackage, validateGitPackageRepositoryUrl } from '@universo-react/metahubs-backend'
import logger from '../utils/logger'
import { BaseCommand } from './baseCommand'

export default class IngestGitPackage extends BaseCommand {
    static description = 'Verify a deployed fixed-revision Git product artifact and register it in the internal package catalog'

    static flags = {
        ...BaseCommand.flags,
        repositoryUrl: Flags.string({ required: true, description: 'Approved HTTPS GitHub repository URL' }),
        revision: Flags.string({ required: true, description: 'Exact full commit SHA' }),
        artifactPath: Flags.string({ required: true, description: 'Durable absolute path to the approved Git checkout' }),
        packageName: Flags.string({ required: true, description: 'Expected package name' }),
        version: Flags.string({ required: true, description: 'Expected package version' }),
        productId: Flags.string({ required: true, description: 'Expected product identifier' }),
        protocolVersion: Flags.string({ required: true, description: 'Expected product protocol version' }),
        schemaFingerprint: Flags.string({ required: true, description: 'Expected product Schema fingerprint' }),
        runtimeTargets: Flags.string({ required: true, description: 'Comma-separated server/client runtime targets' }),
        userId: Flags.string({ required: true, description: 'Administrator user UUID recorded as catalog owner' }),
        approvedSha256: Flags.string({
            description: 'Independently approved artifact SHA-256 (64 hex characters); omit to print a digest-only report'
        })
    }

    async run(): Promise<void> {
        const { flags } = await this.parse(IngestGitPackage)
        const protocolVersion = Number(flags.protocolVersion)
        const runtimeTargets = flags.runtimeTargets
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean)
        if (!/^[a-f0-9]{40}$/u.test(flags.revision)) throw new Error('revision must be a full commit SHA')
        if (!path.isAbsolute(flags.artifactPath)) throw new Error('artifactPath must be absolute')
        if (!Number.isInteger(protocolVersion) || protocolVersion <= 0) throw new Error('protocolVersion must be a positive integer')
        if (runtimeTargets.length === 0 || runtimeTargets.some((value) => value !== 'server' && value !== 'client')) {
            throw new Error('runtimeTargets must contain only server and/or client')
        }
        const approvedSha256 = flags.approvedSha256?.trim()
        const approvedDigest = approvedSha256?.replace(/^sha256:/iu, '').toLowerCase()
        if (approvedSha256 !== undefined && !/^[a-f0-9]{64}$/u.test(approvedDigest ?? '')) {
            throw new Error('approvedSha256 must be a 64-character SHA-256 hex digest')
        }

        try {
            validateGitPackageRepositoryUrl(flags.repositoryUrl)
            const integrity = await computeProductRuntimeArtifactIntegrity(flags.artifactPath)
            if (approvedDigest === undefined) {
                this.log(
                    JSON.stringify(
                        {
                            packageName: flags.packageName,
                            version: flags.version,
                            revision: flags.revision,
                            integrity,
                            mode: 'digest-report',
                            artifactModuleImported: false,
                            databaseWritePerformed: false,
                            nextStep: 'Rerun with --approved-sha256 set to this integrity digest to authorize ingestion'
                        },
                        null,
                        2
                    )
                )
                return
            }
            if (approvedDigest !== integrity.toLowerCase()) {
                throw new Error('artifact SHA-256 does not match the independently approved digest')
            }

            const source: ProductRuntimeAdapterSource = {
                kind: 'git',
                repositoryUrl: flags.repositoryUrl,
                revision: flags.revision,
                artifactPath: flags.artifactPath,
                integrity
            }
            const registry = new ProductRuntimeAdapterRegistry()
            await loadProductRuntimeAdapter(registry, {
                packageName: flags.packageName,
                expectedProductId: flags.productId,
                expectedProductVersion: flags.version,
                expectedProtocolVersion: protocolVersion,
                expectedSchemaFingerprint: flags.schemaFingerprint,
                source
            })
            try {
                initKnex()
                const item = await ingestGitPackage(getPoolExecutor(), {
                    packageName: flags.packageName,
                    version: flags.version,
                    repositoryUrl: flags.repositoryUrl,
                    revision: flags.revision,
                    integrity,
                    artifactPath: flags.artifactPath,
                    productId: flags.productId,
                    protocolVersion,
                    schemaFingerprint: flags.schemaFingerprint,
                    runtimeTargets: runtimeTargets as Array<'server' | 'client'>,
                    userId: flags.userId
                })
                this.log(
                    JSON.stringify(
                        {
                            packageName: item.packageName,
                            version: item.version,
                            revision: flags.revision,
                            integrity,
                            evidenceDigest: createHash('sha256')
                                .update(`${flags.packageName}@${flags.version}:${flags.revision}:${integrity}`)
                                .digest('hex')
                        },
                        null,
                        2
                    )
                )
            } finally {
                await destroyKnex()
            }
        } catch (error) {
            logger.error('[ingest-git-package] Command failed', error as Error)
            throw error
        }
    }
}
