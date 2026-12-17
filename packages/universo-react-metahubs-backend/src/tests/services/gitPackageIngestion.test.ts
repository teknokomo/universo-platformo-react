import type { DbExecutor } from '@universo-react/utils'
import { ingestGitPackage } from '../../domains/packages/services/gitPackageIngestion'

jest.mock('../../persistence', () => ({
    upsertPackageRegistryItem: jest.fn(async (_executor, input) => input)
}))

const baseInput = {
    packageName: '@teknokomo/mmoomm-playcanvas',
    version: '0.1.0',
    repositoryUrl: 'https://github.com/teknokomo/universo-mmoomm-playcanvas',
    revision: 'a'.repeat(40),
    integrity: 'b'.repeat(64),
    artifactPath: '/opt/universo/products/mmoomm-playcanvas',
    productId: 'universo-mmoomm',
    protocolVersion: 1,
    schemaFingerprint: 'mmoomm:schema-v1',
    runtimeTargets: ['server'] as Array<'server' | 'client'>,
    userId: '019e8afa-0000-7000-8000-000000000009'
}

describe('ingestGitPackage', () => {
    it('registers an exact Git revision and integrity without a registry', async () => {
        const result = await ingestGitPackage({} as DbExecutor, baseInput)
        expect(result).toMatchObject({
            packageName: baseInput.packageName,
            version: baseInput.version,
            source: {
                kind: 'git',
                repositoryUrl: baseInput.repositoryUrl,
                revision: baseInput.revision,
                integrity: baseInput.integrity,
                artifactPath: baseInput.artifactPath,
                productId: baseInput.productId,
                protocolVersion: baseInput.protocolVersion,
                schemaFingerprint: baseInput.schemaFingerprint,
                runtimeTargets: ['server']
            }
        })
    })

    it('allows system startup registration without impersonating an administrator user', async () => {
        const result = await ingestGitPackage({} as DbExecutor, { ...baseInput, userId: null })

        expect(result).toMatchObject({ packageName: baseInput.packageName, version: baseInput.version })
    })

    it('rejects moving refs, weak integrity and unapproved hosts', async () => {
        await expect(ingestGitPackage({} as DbExecutor, { ...baseInput, revision: 'main' })).rejects.toThrow()
        await expect(ingestGitPackage({} as DbExecutor, { ...baseInput, integrity: 'sha256:short' })).rejects.toThrow()
        await expect(
            ingestGitPackage({} as DbExecutor, { ...baseInput, repositoryUrl: 'https://evilgithub.com/teknokomo/repo' })
        ).rejects.toThrow()
    })

    it('rejects credential-bearing or ambiguous GitHub URLs', async () => {
        for (const repositoryUrl of [
            'https://user:secret@github.com/teknokomo/repo',
            'https://github.com/teknokomo/repo?access_token=secret',
            'https://github.com/teknokomo/repo#fragment'
        ]) {
            await expect(ingestGitPackage({} as DbExecutor, { ...baseInput, repositoryUrl })).rejects.toThrow()
        }
    })
})
