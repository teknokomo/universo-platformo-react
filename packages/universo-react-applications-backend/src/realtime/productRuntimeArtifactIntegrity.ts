import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { constants, lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile, type FileHandle } from 'fs/promises'
import os from 'os'
import path from 'path'
import { ProductRuntimeAdapterError } from './productRuntimeAdapterRegistry'
import { recordVerifiedProductRuntimeArtifactAttestation } from './productRuntimeArtifactAttestation'

export type ProductRuntimeAdapterSource =
    | { kind: 'git'; repositoryUrl: string; revision: string; artifactPath: string; integrity: string }
    | { kind: 'file'; artifactPath: string; integrity: string }

export interface VerifiedProductRuntimeArtifact {
    source: ProductRuntimeAdapterSource
    artifactRoot: string
    snapshotRoot: string
    snapshotDevice: number
    snapshotInode: number
    entryPath: string
    integrity: string
    sizeBytes: number
    packageName: string
    packageVersion: string
    packageType: 'commonjs' | 'module'
    hasFile(relativePath: string): boolean
    readFileSync(relativePath: string): Buffer
    readFile(relativePath: string): Promise<Buffer>
    assertSnapshotIdentity(): Promise<void>
    cleanup(): Promise<void>
}

const MAX_ARTIFACT_FILES = 10_000
const MAX_ARTIFACT_FILE_BYTES = 50 * 1024 * 1024
// The verified files and immutable snapshot coexist during loading; keep their
// combined peak bounded to roughly 128 MiB for one adapter initialization.
export const MAX_ARTIFACT_TOTAL_BYTES = 64 * 1024 * 1024
const ROOT_ADAPTER_FILES = ['adapter.cjs', 'adapter.mjs', 'adapter.d.ts']
const compareCodeUnits = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)
const sha256 = (value: Buffer): string => createHash('sha256').update(value).digest('hex')
const normalizeGitUrl = (value: string): string => value.replace(/\/+$/u, '').replace(/\.git$/u, '')
const isWithinPath = (root: string, candidate: string): boolean => {
    const relativePath = path.relative(path.resolve(root), path.resolve(candidate))
    return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath))
}

export const PRODUCT_ADAPTER_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u

export const isAllowedProductAdapterGitRepositoryUrl = (value: string): boolean => {
    let url: URL
    try {
        url = new URL(value)
    } catch {
        return false
    }
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
}

const integrityError = (): ProductRuntimeAdapterError => new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')

class ArtifactByteBudget {
    private reservedBytes = 0

    reserve(fileBytes: number): number {
        if (
            !Number.isSafeInteger(fileBytes) ||
            fileBytes < 0 ||
            fileBytes > MAX_ARTIFACT_FILE_BYTES ||
            fileBytes > MAX_ARTIFACT_TOTAL_BYTES - this.reservedBytes
        ) {
            throw integrityError()
        }
        this.reservedBytes += fileBytes
        return fileBytes
    }
}

const assertAnchoredReadSupport = (): void => {
    if (process.platform !== 'linux' || !constants.O_NOFOLLOW || !constants.O_DIRECTORY || !constants.O_NONBLOCK) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
}

const openAbsoluteRoot = async (absolutePath: string): Promise<FileHandle> => {
    const normalized = path.resolve(absolutePath)
    const components = normalized.split('/').filter(Boolean)
    if (normalized === '/' || components.some((component) => component === '.' || component === '..')) throw integrityError()
    let current = await open('/', constants.O_RDONLY | constants.O_DIRECTORY)
    try {
        for (const component of components) {
            const next = await open(
                `/proc/self/fd/${current.fd}/${component}`,
                constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
            )
            await current.close()
            current = next
        }
        return current
    } catch (error) {
        await current.close()
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ELOOP' || code === 'ENOTDIR') throw integrityError()
        throw error
    }
}

const openAnchoredPath = async (root: FileHandle, relativePath: string, directory: boolean): Promise<FileHandle> => {
    const components = relativePath.split('/')
    if (path.isAbsolute(relativePath) || components.some((component) => !component || component === '.' || component === '..')) {
        throw integrityError()
    }
    const rootPath = `/proc/self/fd/${root.fd}`
    // /proc/self/fd is itself a symlink; following it duplicates the already anchored root.
    let current = await open(rootPath, constants.O_RDONLY | constants.O_DIRECTORY)
    try {
        for (let index = 0; index < components.length; index += 1) {
            const isLast = index === components.length - 1
            const flags =
                constants.O_RDONLY |
                constants.O_NOFOLLOW |
                (isLast && !directory ? constants.O_NONBLOCK : 0) |
                (isLast && !directory ? 0 : constants.O_DIRECTORY)
            const parentPath = `/proc/self/fd/${current.fd}`
            const next = await open(`${parentPath}/${components[index]}`, flags)
            await current.close()
            current = next
        }
        return current
    } catch (error) {
        await current.close()
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ELOOP' || code === 'ENOTDIR') throw integrityError()
        throw error
    }
}

const readBoundedFile = async (handle: FileHandle, maxBytes: number): Promise<Buffer> => {
    const chunks: Buffer[] = []
    let total = 0
    while (total <= maxBytes) {
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1 - total))
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, total)
        if (!bytesRead) return Buffer.concat(chunks, total)
        chunks.push(chunk.subarray(0, bytesRead))
        total += bytesRead
    }
    throw integrityError()
}

const readAnchoredFile = async (
    root: FileHandle,
    relativePath: string,
    byteBudget: ArtifactByteBudget,
    optional = false
): Promise<Buffer | null> => {
    let handle: FileHandle | null = null
    try {
        handle = await openAnchoredPath(root, relativePath, false)
        const stats = await handle.stat()
        if (!stats.isFile()) throw integrityError()
        return await readBoundedFile(handle, byteBudget.reserve(stats.size))
    } catch (error) {
        if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
    } finally {
        await handle?.close()
    }
}

const readArtifactFiles = async (root: FileHandle): Promise<Map<string, Buffer>> => {
    const files = new Map<string, Buffer>()
    const byteBudget = new ArtifactByteBudget()
    const manifestBytes = await readAnchoredFile(root, 'package.json', byteBudget)
    if (!manifestBytes) throw integrityError()
    let manifest: { files?: unknown }
    try {
        manifest = JSON.parse(manifestBytes.toString('utf8')) as { files?: unknown }
    } catch {
        throw integrityError()
    }
    const artifactEntries: string[] = Array.isArray(manifest.files) ? [] : ['dist']
    if (Array.isArray(manifest.files)) {
        for (const entry of manifest.files) {
            if (
                typeof entry !== 'string' ||
                !entry ||
                path.isAbsolute(entry) ||
                entry.split('/').some((component) => !component || component === '.' || component === '..') ||
                /[*?[\]{}]/u.test(entry)
            ) {
                throw integrityError()
            }
            artifactEntries.push(entry)
        }
    }
    const visitedEntries = new Set(['package.json'])
    const visitDirectory = async (relativePath: string): Promise<void> => {
        const directory = await openAnchoredPath(root, relativePath, true)
        try {
            const entries = await readdir(`/proc/self/fd/${directory.fd}`, { withFileTypes: true })
            for (const entry of entries.sort((left, right) => compareCodeUnits(left.name, right.name))) {
                if (entry.name === '.' || entry.name === '..') throw integrityError()
                const childPath = relativePath ? `${relativePath}/${entry.name}` : entry.name
                await visitEntry(childPath)
                if (files.size > MAX_ARTIFACT_FILES) throw integrityError()
            }
        } finally {
            await directory.close()
        }
    }
    const visitEntry = async (relativePath: string): Promise<void> => {
        if (visitedEntries.has(relativePath)) return
        visitedEntries.add(relativePath)
        const handle = await openAnchoredPath(root, relativePath, false)
        try {
            const stats = await handle.stat()
            if (stats.isDirectory()) {
                await visitDirectory(relativePath)
            } else if (stats.isFile()) {
                if (files.size >= MAX_ARTIFACT_FILES) throw integrityError()
                files.set(relativePath, await readBoundedFile(handle, byteBudget.reserve(stats.size)))
            } else {
                throw integrityError()
            }
        } finally {
            await handle.close()
        }
    }
    for (const entry of [...new Set(artifactEntries)].sort(compareCodeUnits)) await visitEntry(entry)
    files.set('package.json', manifestBytes)
    for (const filename of ROOT_ADAPTER_FILES) {
        if (files.has(filename)) continue
        const bytes = await readAnchoredFile(root, filename, byteBudget, true)
        if (bytes) files.set(filename, bytes)
    }
    return files
}

const digestArtifactFiles = (files: Map<string, Buffer>): string => {
    const digest = createHash('sha256')
        .update('package.json\0')
        .update(files.get('package.json') as Buffer)
    for (const relativePath of [...files.keys()].filter((name) => name !== 'package.json').sort(compareCodeUnits)) {
        digest.update(`\0${relativePath}\0`).update(sha256(files.get(relativePath) as Buffer))
    }
    return digest.digest('hex')
}

const readGit = (artifactRoot: string, args: string[]): string =>
    execFileSync('git', ['-C', artifactRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const verifyGitProvenance = (source: Extract<ProductRuntimeAdapterSource, { kind: 'git' }>, artifactRoot: string): void => {
    if (!/^[a-f0-9]{40}$/u.test(source.revision)) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    if (!isAllowedProductAdapterGitRepositoryUrl(source.repositoryUrl)) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    try {
        const actualRepositoryUrl = readGit(artifactRoot, ['remote', 'get-url', 'origin'])
        const revision = readGit(artifactRoot, ['rev-parse', 'HEAD'])
        const dirtySources = readGit(artifactRoot, ['status', '--porcelain', '--untracked-files=no'])
        if (
            normalizeGitUrl(actualRepositoryUrl) !== normalizeGitUrl(source.repositoryUrl) ||
            revision !== source.revision ||
            dirtySources
        ) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_PROVENANCE_MISMATCH')
        }
    } catch (error) {
        if (error instanceof ProductRuntimeAdapterError) throw error
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_PROVENANCE_MISMATCH')
    }
}

const writeSnapshotFile = async (snapshotRoot: string, relativePath: string, bytes: Buffer): Promise<void> => {
    const target = path.join(snapshotRoot, ...relativePath.split('/'))
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await writeFile(target, bytes, { flag: 'wx', mode: 0o600 })
}

/** Deterministic digest over package.json, root adapter files and every declared package file. */
export const computeProductRuntimeArtifactIntegrity = async (artifactPath: string): Promise<string> => {
    assertAnchoredReadSupport()
    const root = await openAbsoluteRoot(artifactPath)
    try {
        return digestArtifactFiles(await readArtifactFiles(root))
    } finally {
        await root.close()
    }
}

/**
 * Reads every byte through anchored descriptors, writes a private snapshot
 * outside the source dependency scope, rehashes that snapshot, and only then
 * exposes its entry point for import. Replacing the source after this point
 * cannot alter the code loaded by Node.
 */
export const verifyProductRuntimeArtifact = async (
    source: ProductRuntimeAdapterSource,
    createRequireFromFile: (filename: string) => NodeRequire
): Promise<VerifiedProductRuntimeArtifact> => {
    assertAnchoredReadSupport()
    if (!path.isAbsolute(source.artifactPath) || !/^[a-f0-9]{64}$/u.test(source.integrity)) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    const resolvedRoot = path.resolve(source.artifactPath)
    const root = await openAbsoluteRoot(resolvedRoot)
    let snapshotRoot: string | null = null
    let snapshot: FileHandle | null = null
    try {
        // Git runs in a child process, where /proc/self is the child, not this process.
        if (source.kind === 'git') verifyGitProvenance(source, `/proc/${process.pid}/fd/${root.fd}`)
        const files = await readArtifactFiles(root)
        const packageIntegritySha256 = digestArtifactFiles(files)
        if (packageIntegritySha256 !== source.integrity) throw integrityError()
        // Keep the verified snapshot outside the source dependency scope.
        const createdSnapshotRoot = await mkdtemp(path.join(os.tmpdir(), 'universo-product-adapter-'))
        snapshotRoot = createdSnapshotRoot
        for (const [relativePath, bytes] of files) await writeSnapshotFile(createdSnapshotRoot, relativePath, bytes)

        snapshot = await open(createdSnapshotRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
        const snapshotIntegrity = digestArtifactFiles(await readArtifactFiles(snapshot))
        if (snapshotIntegrity !== packageIntegritySha256) throw integrityError()
        const snapshotStats = await snapshot.stat()
        if (!snapshotStats.isDirectory()) throw integrityError()
        const assertSnapshotRootIdentity = async (): Promise<void> => {
            const currentPathStats = await lstat(createdSnapshotRoot)
            if (
                !currentPathStats.isDirectory() ||
                currentPathStats.dev !== snapshotStats.dev ||
                currentPathStats.ino !== snapshotStats.ino
            ) {
                throw integrityError()
            }
        }
        await assertSnapshotRootIdentity()

        const manifest = JSON.parse((files.get('package.json') as Buffer).toString('utf8')) as {
            name?: unknown
            version?: unknown
            type?: unknown
        }
        if (
            typeof manifest.name !== 'string' ||
            typeof manifest.version !== 'string' ||
            (manifest.type !== undefined && manifest.type !== 'commonjs' && manifest.type !== 'module')
        ) {
            throw integrityError()
        }
        const requireFromSnapshot = createRequireFromFile(path.join(createdSnapshotRoot, 'package.json'))
        await assertSnapshotRootIdentity()
        let entryPath: string
        try {
            entryPath = requireFromSnapshot.resolve(createdSnapshotRoot)
        } catch {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
        }
        await assertSnapshotRootIdentity()
        const entryRealPath = await realpath(entryPath)
        await assertSnapshotRootIdentity()
        if (!isWithinPath(createdSnapshotRoot, entryRealPath)) throw integrityError()
        const entryRelativePath = path.relative(createdSnapshotRoot, entryRealPath)
        const isHashedEntry =
            entryRelativePath === 'adapter.cjs' ||
            entryRelativePath === 'adapter.mjs' ||
            entryRelativePath === 'dist' ||
            entryRelativePath.startsWith('dist/')
        if (entryRelativePath.startsWith('..') || path.isAbsolute(entryRelativePath) || !isHashedEntry || !files.has(entryRelativePath)) {
            throw integrityError()
        }
        const ownedSnapshotRoot = snapshotRoot
        let bytesUnavailable = false
        let snapshotRemoved = false
        let snapshotHandleClosed = false
        let sourceHandleClosed = false
        let cleanupPromise: Promise<void> | null = null
        const assertSnapshotIdentity = async (): Promise<void> => {
            if (bytesUnavailable || !snapshot) throw integrityError()
            await assertSnapshotRootIdentity()
        }
        const assertRelativePath = (relativePath: string): void => {
            if (
                typeof relativePath !== 'string' ||
                !relativePath ||
                relativePath.includes('\\') ||
                relativePath.includes('\0') ||
                relativePath.startsWith('/') ||
                relativePath.split('/').some((component) => !component || component === '.' || component === '..')
            ) {
                throw integrityError()
            }
        }
        const hasVerifiedFile = (relativePath: string): boolean => {
            assertRelativePath(relativePath)
            if (bytesUnavailable) throw integrityError()
            return files.has(relativePath)
        }
        const readVerifiedFile = (relativePath: string): Buffer => {
            assertRelativePath(relativePath)
            if (bytesUnavailable) throw integrityError()
            const bytes = files.get(relativePath)
            if (!bytes) throw integrityError()
            return Buffer.from(bytes)
        }
        const verifiedArtifact: VerifiedProductRuntimeArtifact = {
            source,
            artifactRoot: resolvedRoot,
            snapshotRoot: createdSnapshotRoot,
            snapshotDevice: snapshotStats.dev,
            snapshotInode: snapshotStats.ino,
            entryPath: path.join(createdSnapshotRoot, entryRelativePath),
            integrity: packageIntegritySha256,
            sizeBytes: [...files.values()].reduce((total, bytes) => total + bytes.length, 0),
            packageName: manifest.name,
            packageVersion: manifest.version,
            packageType: manifest.type ?? 'commonjs',
            hasFile: hasVerifiedFile,
            readFileSync: readVerifiedFile,
            readFile: async (relativePath: string): Promise<Buffer> => readVerifiedFile(relativePath),
            assertSnapshotIdentity,
            cleanup: async () => {
                if (snapshotRemoved && snapshotHandleClosed && sourceHandleClosed) return
                if (cleanupPromise) return cleanupPromise
                cleanupPromise = (async () => {
                    bytesUnavailable = true
                    files.clear()
                    let cleanupError: unknown
                    if (!snapshotRemoved) {
                        try {
                            await rm(ownedSnapshotRoot, { recursive: true, force: true })
                            snapshotRemoved = true
                        } catch (error) {
                            cleanupError = error
                        }
                    }
                    if (!snapshotHandleClosed && snapshot) {
                        try {
                            await snapshot.close()
                            snapshotHandleClosed = true
                        } catch (error) {
                            cleanupError ??= error
                        }
                    }
                    if (!sourceHandleClosed) {
                        try {
                            await root.close()
                            sourceHandleClosed = true
                        } catch (error) {
                            cleanupError ??= error
                        }
                    }
                    if (cleanupError) throw cleanupError
                })()
                try {
                    await cleanupPromise
                } finally {
                    cleanupPromise = null
                }
            }
        }
        recordVerifiedProductRuntimeArtifactAttestation(verifiedArtifact, {
            sourceKind: source.kind,
            sourceRevision: source.kind === 'git' ? source.revision : null,
            sourceRepositoryUrl: source.kind === 'git' ? source.repositoryUrl : null,
            packageName: manifest.name,
            packageVersion: manifest.version,
            packageIntegritySha256
        })
        return verifiedArtifact
    } catch (error) {
        let cleanupError: unknown
        try {
            await snapshot?.close()
        } catch (closeError) {
            cleanupError = closeError
        }
        try {
            await root.close()
        } catch (closeError) {
            cleanupError ??= closeError
        }
        if (snapshotRoot) {
            try {
                await rm(snapshotRoot, { recursive: true, force: true })
            } catch (removeError) {
                cleanupError ??= removeError
            }
        }
        if (cleanupError) throw cleanupError
        throw error
    }
}
