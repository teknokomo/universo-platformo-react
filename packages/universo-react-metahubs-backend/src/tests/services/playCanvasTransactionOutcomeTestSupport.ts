import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import type { DbExecutor, DbTransactionOutcome, DbTransactionOutcomeHook } from '@universo-react/utils/database'

const hookScopes = new AsyncLocalStorage<DbTransactionOutcomeHook[]>()
const wrappedExecutors = new WeakSet<object>()
const wrappedFileServices = new WeakSet<object>()

type TrackedFile = { content: Buffer; checksum: string; sourcePath: string; mime: string | null }
type MutableFileService = Record<string, unknown>
type FileServiceMockImplementation = (...args: never[]) => unknown

const getImplementation = (method: unknown, owner: object): FileServiceMockImplementation | undefined => {
    if (typeof method !== 'function') return undefined
    if (jest.isMockFunction(method)) return method.getMockImplementation() as FileServiceMockImplementation | undefined
    return method.bind(owner) as FileServiceMockImplementation
}

const setImplementation = (mutable: MutableFileService, key: string, original: unknown, implementation: (...args: never[]) => unknown) => {
    if (jest.isMockFunction(original)) {
        original.mockImplementation(implementation)
    } else {
        mutable[key] = implementation
    }
}

const finalize = async (hooks: readonly DbTransactionOutcomeHook[], outcome: DbTransactionOutcome): Promise<void> => {
    for (const hook of hooks) await hook(outcome)
}

export const installPlayCanvasTransactionOutcomeTestSupport = (
    executor: DbExecutor,
    options: { ensureTransaction?: boolean } = {}
): void => {
    if (wrappedExecutors.has(executor)) return
    wrappedExecutors.add(executor)

    const mutable = executor as DbExecutor & {
        transaction?: DbExecutor['transaction']
        registerTransactionOutcomeHook?: DbExecutor['registerTransactionOutcomeHook']
        query: DbExecutor['query']
    }
    const originalQuery = mutable.query
    const originalQueryImplementation = jest.isMockFunction(originalQuery)
        ? originalQuery.getMockImplementation()
        : originalQuery.bind(mutable)
    const queryImplementation = async (sql: string, ...params: unknown[]) => {
        try {
            if (!originalQueryImplementation) return []
            return await originalQueryImplementation(sql, ...params)
        } catch (error) {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.includes('COALESCE(s.status') && sql.includes('UNION ALL')) return []
            if (sql.includes('_mhb_playcanvas_scenes') && sql.includes('WHERE project_id = $1 AND id = $2')) return []
            if (sql.includes('COUNT(*)::text')) {
                return [{ sceneCount: '0', assetCount: '0', scriptCount: '0', generatedArtifactCount: '0', blockingCount: '0' }]
            }
            throw error
        }
    }
    if (jest.isMockFunction(originalQuery)) originalQuery.mockImplementation(queryImplementation)
    else mutable.query = queryImplementation as DbExecutor['query']

    const originalRegister = mutable.registerTransactionOutcomeHook
    const originalRegisterImplementation =
        originalRegister && jest.isMockFunction(originalRegister) ? originalRegister.getMockImplementation() : originalRegister
    const registerImplementation = (hook: DbTransactionOutcomeHook, key?: string) => {
        hookScopes.getStore()?.push(hook)
        originalRegisterImplementation?.call(mutable, hook, key)
    }
    if (originalRegister && jest.isMockFunction(originalRegister)) originalRegister.mockImplementation(registerImplementation)
    else mutable.registerTransactionOutcomeHook = registerImplementation

    if (!mutable.transaction && options.ensureTransaction) {
        mutable.transaction = async (callback) => callback(executor)
    }
    const originalTransaction = mutable.transaction
    if (!originalTransaction) return
    const originalTransactionImplementation = jest.isMockFunction(originalTransaction)
        ? originalTransaction.getMockImplementation()
        : originalTransaction.bind(mutable)
    const transactionImplementation = async (callback: (transactionExecutor: DbExecutor) => Promise<unknown>) => {
        const parentHooks = hookScopes.getStore()
        const transactionHooks: DbTransactionOutcomeHook[] = []
        try {
            const result = await hookScopes.run(transactionHooks, () =>
                originalTransactionImplementation!.call(mutable, async (transactionExecutor: DbExecutor) => {
                    installPlayCanvasTransactionOutcomeTestSupport(transactionExecutor)
                    return callback(transactionExecutor)
                })
            )
            if (parentHooks) parentHooks.push(...transactionHooks)
            else await finalize(transactionHooks, { status: 'committed' })
            return result
        } catch (error) {
            await finalize(transactionHooks, { status: 'rolled_back', error })
            throw error
        }
    }
    if (jest.isMockFunction(originalTransaction)) originalTransaction.mockImplementation(transactionImplementation)
    else mutable.transaction = transactionImplementation
}

export const installPlayCanvasFileServiceOutcomeTestSupport = (fileService: object): void => {
    if (wrappedFileServices.has(fileService)) return
    wrappedFileServices.add(fileService)

    const mutable = fileService as MutableFileService
    if (typeof mutable.stageDeleteIfCurrentChecksum === 'function' && typeof mutable.stageDeleteProjectTree === 'function') {
        return
    }

    const files = new Map<string, TrackedFile>()
    const inactivePaths = new Set<string>()
    const staged = new Map<object, TrackedFile>()
    const checksum = (content: Buffer | string): string => createHash('sha256').update(content).digest('hex')
    const record = (sourcePath: string, content: Buffer | string, mime: string | null = null, checksumOverride?: string): TrackedFile => {
        const bytes = Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(content, 'utf8')
        const file = { content: bytes, checksum: checksumOverride ?? checksum(bytes), sourcePath, mime }
        files.set(sourcePath, file)
        return file
    }
    const originalRead = getImplementation(mutable.read, fileService)
    const originalStat = getImplementation(mutable.stat, fileService)
    const originalWrite = getImplementation(mutable.write, fileService)
    const originalRename = getImplementation(mutable.rename, fileService)
    const originalDeleteIfCurrentChecksum = getImplementation(mutable.deleteIfCurrentChecksum, fileService)
    const originalDeleteProjectTree = mutable.deleteProjectTree

    setImplementation(mutable, 'read', mutable.read, async (scope: unknown, sourcePath: string) => {
        if (inactivePaths.has(sourcePath)) {
            throw Object.assign(new Error('Mock PlayCanvas file does not exist'), { code: 'ENOENT' })
        }
        const current = files.get(sourcePath)
        if (current) return { ...current, size: current.content.byteLength, absolutePath: '' }
        if (originalRead) {
            const result = await originalRead(scope, sourcePath)
            if (result && typeof result === 'object') {
                const read = result as { content?: Buffer | string; checksum?: string; mime?: string | null }
                if (read.content !== undefined) {
                    const file = record(sourcePath, read.content, read.mime ?? null, read.checksum)
                    return { ...result, checksum: read.checksum ?? file.checksum }
                }
            }
        }
        if (originalStat) {
            const stat = (await originalStat(scope, sourcePath)) as { exists?: boolean; checksum?: string | null; size?: number | null }
            if (stat.exists && stat.checksum) {
                const file = record(sourcePath, Buffer.alloc(Math.max(0, stat.size ?? 0)), null, stat.checksum)
                return { ...file, size: file.content.byteLength, absolutePath: '' }
            }
        }
        throw Object.assign(new Error('Mock PlayCanvas file does not exist'), { code: 'ENOENT' })
    })
    setImplementation(mutable, 'stat', mutable.stat, async (scope: unknown, sourcePath: string) => {
        if (inactivePaths.has(sourcePath)) return { exists: false, checksum: null, size: null }
        const current = files.get(sourcePath)
        if (current) return { exists: true, checksum: current.checksum, size: current.content.byteLength }
        if (originalStat) return originalStat(scope, sourcePath)
        return { exists: false, checksum: null, size: null }
    })
    if (originalWrite) {
        setImplementation(
            mutable,
            'write',
            mutable.write,
            async (scope: unknown, sourcePath: string, content: Buffer | string, options?: { mime?: string | null }) => {
                const result = await originalWrite(scope, sourcePath, content, options)
                const file = record(sourcePath, content, options?.mime ?? null)
                inactivePaths.delete(sourcePath)
                return result && typeof result === 'object'
                    ? { ...result, checksum: (result as { checksum?: string }).checksum ?? file.checksum }
                    : result
            }
        )
    }
    if (originalRename) {
        setImplementation(
            mutable,
            'rename',
            mutable.rename,
            async (scope: unknown, sourcePath: string, targetPath: string, options?: { mime?: string | null }) => {
                const result = await originalRename(scope, sourcePath, targetPath, options)
                const source = files.get(sourcePath)
                if (source) {
                    files.delete(sourcePath)
                    files.set(targetPath, { ...source, sourcePath: targetPath, mime: options?.mime ?? source.mime })
                    inactivePaths.add(sourcePath)
                    inactivePaths.delete(targetPath)
                }
                return result
            }
        )
    }
    if (originalDeleteIfCurrentChecksum) {
        setImplementation(
            mutable,
            'deleteIfCurrentChecksum',
            mutable.deleteIfCurrentChecksum,
            async (scope: unknown, sourcePath: string, expectedChecksum: string) => {
                const result = await originalDeleteIfCurrentChecksum(scope, sourcePath, expectedChecksum)
                if (result) {
                    files.delete(sourcePath)
                    inactivePaths.add(sourcePath)
                }
                return result
            }
        )
    }

    mutable.stageDeleteIfCurrentChecksum ??= async (scope: unknown, sourcePath: string, expectedChecksum: string) => {
        const read = (await (mutable.read as (scope: unknown, sourcePath: string) => Promise<TrackedFile>)(
            scope,
            sourcePath
        )) as TrackedFile
        if (read.checksum !== expectedChecksum) return null
        files.delete(sourcePath)
        inactivePaths.add(sourcePath)
        const receipt = { scope, sourcePath, stagedPath: `.test-trash/${sourcePath}`, checksum: read.checksum }
        staged.set(receipt, read)
        return receipt
    }
    mutable.restoreStagedDelete ??= async (receipt: object) => {
        const file = staged.get(receipt)
        const sourcePath = (receipt as { sourcePath?: string }).sourcePath
        if (file && sourcePath && !files.has(sourcePath)) {
            files.set(sourcePath, file)
            inactivePaths.delete(sourcePath)
        }
        staged.delete(receipt)
    }
    mutable.finalizeStagedDelete ??= async (receipt: object) => {
        const {
            scope,
            sourcePath,
            checksum: expectedChecksum
        } = receipt as {
            scope: unknown
            sourcePath: string
            checksum: string
        }
        if (typeof mutable.deleteIfCurrentChecksum !== 'function') {
            staged.delete(receipt)
            return
        }
        const deleted = await (
            mutable.deleteIfCurrentChecksum as (scope: unknown, sourcePath: string, checksum: string) => Promise<boolean>
        )(scope, sourcePath, expectedChecksum)
        if (deleted !== false) staged.delete(receipt)
    }
    mutable.stageDeleteProjectTree ??= async (scope: unknown, projectId: string) => ({
        scope,
        projectId,
        activeRoot: `.test/${projectId}`,
        stagedRoot: `.test-trash/${projectId}`
    })
    mutable.restoreStagedProjectTreeDelete ??= async () => undefined
    mutable.finalizeStagedProjectTreeDelete ??= async (receipt: object) => {
        if (typeof originalDeleteProjectTree === 'function') {
            const { scope, projectId } = receipt as { scope: unknown; projectId: string }
            await (originalDeleteProjectTree as (scope: unknown, projectId: string) => Promise<void>).call(fileService, scope, projectId)
        }
    }
}
