import { createRequire } from 'module'
import { isBuiltin, register } from 'module'
import { realpathSync } from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { compileFunction, constants as vmConstants } from 'vm'
import { MessageChannel, type MessagePort } from 'worker_threads'
import { z } from 'zod'
import { createHash } from 'crypto'
import { BROWSER_ADAPTER_ABI_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import {
    ProductRuntimeAdapterError,
    ProductRuntimeAdapterRegistry,
    type ProductRuntimeAdapter,
    type ProductRuntimeBrowserAdapterArtifact,
    type ProductRuntimeBrowserUiArtifact
} from './productRuntimeAdapterRegistry'
import {
    MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES,
    productRuntimeBrowserUiArtifactDescriptorSchema
} from './productRuntimeAdapterTypes'
import { bindVerifiedProductRuntimeAdapterAttestation } from './productRuntimeArtifactAttestation'
import {
    isAllowedProductAdapterGitRepositoryUrl,
    PRODUCT_ADAPTER_PACKAGE_NAME_PATTERN,
    verifyProductRuntimeArtifact,
    type ProductRuntimeAdapterSource,
    type VerifiedProductRuntimeArtifact
} from './productRuntimeArtifactIntegrity'

export type { ProductRuntimeAdapterSource } from './productRuntimeArtifactIntegrity'

export interface LoadProductRuntimeAdapterOptions {
    packageName: string
    expectedProductId: string
    expectedProductVersion: string
    expectedProtocolVersion: number
    expectedSchemaFingerprint: string
    source: ProductRuntimeAdapterSource
    createRequireFromFile?: (filename: string) => NodeRequire
}

export interface ProductRuntimeAdapterEnvironment {
    PRODUCT_RUNTIME_ADAPTER_PACKAGE?: string
    PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID?: string
    PRODUCT_RUNTIME_ADAPTER_VERSION?: string
    PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION?: string
    PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT?: string
    PRODUCT_RUNTIME_ADAPTER_ALLOWLIST?: string
}

const PRODUCT_ADAPTER_SNAPSHOT_PREFIX = 'universo-product-adapter-'
const MAX_RETAINED_PRODUCT_ADAPTERS = 2
interface ProductRuntimeWeakReferenceHandle<T extends object> {
    deref(): T | undefined
}

interface ProductRuntimeFinalizationRegistryHandle<T> {
    register(target: object, heldValue: T, unregisterToken?: object): void
    unregister(unregisterToken: object): boolean
}

type ProductRuntimeWeakReferenceConstructor = new <T extends object>(target: T) => ProductRuntimeWeakReferenceHandle<T>
type ProductRuntimeFinalizationRegistryConstructor = new <T>(
    cleanupCallback: (heldValue: T, heldTarget: object) => void
) => ProductRuntimeFinalizationRegistryHandle<T>

const runtimeWeakReference = (globalThis as typeof globalThis & { WeakRef: ProductRuntimeWeakReferenceConstructor }).WeakRef
const runtimeFinalizationRegistry = (
    globalThis as typeof globalThis & { FinalizationRegistry: ProductRuntimeFinalizationRegistryConstructor }
).FinalizationRegistry
const esmArtifactsBySnapshotRoot = new Map<string, ProductRuntimeWeakReferenceHandle<VerifiedProductRuntimeArtifact>>()
let activeProductAdapterArtifactLeases = 0

interface ProductAdapterArtifactLease {
    artifact: VerifiedProductRuntimeArtifact
    registryLeases: Set<ProductAdapterArtifactLease>
    active: boolean
    cleanupPromise?: Promise<void>
}

const artifactLeasesByRegistry = new WeakMap<ProductRuntimeAdapterRegistry, Set<ProductAdapterArtifactLease>>()
const disposedRegistries = new WeakSet<ProductRuntimeAdapterRegistry>()
const pendingFinalizerCleanup = new Set<Set<ProductAdapterArtifactLease>>()

const esmResolutionHookSource = `
import { isBuiltin } from 'node:module'
import { realpath } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const snapshotPrefix = ${JSON.stringify(PRODUCT_ADAPTER_SNAPSHOT_PREFIX)}
let requestPort
let nextRequestId = 0
const pendingRequests = new Map()
const isWithin = (root, candidate) => {
  const relative = path.relative(root, candidate)
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
}
const snapshotRootFor = (parentURL) => {
  if (!parentURL || !parentURL.startsWith('file:')) return null
  let parentPath
  try {
    parentPath = fileURLToPath(parentURL)
  } catch {
    return null
  }
  const filesystemRoot = path.parse(parentPath).root
  const components = path.resolve(parentPath).slice(filesystemRoot.length).split(path.sep)
  const prefixIndex = components.findIndex((component) => component.startsWith(snapshotPrefix))
  if (prefixIndex === -1) return null
  return path.join(filesystemRoot, ...components.slice(0, prefixIndex + 1))
}
const blocked = (specifier) => {
  const error = new Error("Cannot find module '" + specifier + "'")
  error.code = 'ERR_MODULE_NOT_FOUND'
  return error
}

export function initialize({ port }) {
  requestPort = port
  const rejectPendingRequests = () => {
    for (const pending of pendingRequests.values()) pending.reject(blocked('verified product adapter source'))
    pendingRequests.clear()
  }
  requestPort.on('close', rejectPendingRequests)
  requestPort.on('message', (message) => {
    if (!message || typeof message !== 'object' || !Number.isSafeInteger(message.id)) {
      rejectPendingRequests()
      return
    }
    const { id, format, source, error } = message
    const pending = pendingRequests.get(id)
    if (!pending) {
      rejectPendingRequests()
      return
    }
    pendingRequests.delete(id)
    if (
      error ||
      !['module', 'commonjs', 'json'].includes(format) ||
      !(source instanceof Uint8Array)
    ) {
      pending.reject(blocked('verified product adapter source'))
    }
    else pending.resolve({ format, source, shortCircuit: true })
  })
  requestPort.start()
}

const loadVerifiedSource = (snapshotRoot, url) => new Promise((resolve, reject) => {
  const id = ++nextRequestId
  pendingRequests.set(id, { resolve, reject })
  requestPort.postMessage({ id, snapshotRoot, url })
})

export async function resolve(specifier, context, nextResolve) {
  const parentRoot = snapshotRootFor(context.parentURL)
  const specifierRoot = snapshotRootFor(specifier)
  const snapshotRoot = parentRoot || specifierRoot
  if (!snapshotRoot || isBuiltin(specifier)) return nextResolve(specifier, context)
  if (parentRoot && specifierRoot && parentRoot !== specifierRoot) throw blocked(specifier)
  const resolved = await nextResolve(specifier, context)
  if (!resolved.url.startsWith('file:')) throw blocked(specifier)
  let realPath
  try {
    realPath = await realpath(fileURLToPath(resolved.url))
  } catch {
    throw blocked(specifier)
  }
  if (!isWithin(snapshotRoot, realPath)) throw blocked(specifier)
  const relativePath = path.relative(snapshotRoot, realPath)
  const confinedURL = new URL(pathToFileURL(path.join(snapshotRoot, relativePath)))
  const resolvedURL = new URL(resolved.url)
  if (resolvedURL.search || resolvedURL.hash) throw blocked(specifier)
  return { ...resolved, url: confinedURL.href }
}

export async function load(url, context, nextLoad) {
  const snapshotRoot = snapshotRootFor(url)
  if (!snapshotRoot) return nextLoad(url, context)
  return loadVerifiedSource(snapshotRoot, url)
}
`

let esmResolutionHookRegistered = false
let esmResolutionHookPort: MessagePort | null = null

const getVerifiedPackageType = (artifact: VerifiedProductRuntimeArtifact, relativePath: string): 'commonjs' | 'module' => {
    let packageDirectory = path.posix.dirname(relativePath)
    while (packageDirectory !== '.') {
        const packageManifestPath = path.posix.join(packageDirectory, 'package.json')
        if (artifact.hasFile(packageManifestPath)) {
            let manifest: { type?: unknown }
            try {
                const parsedManifest = JSON.parse(artifact.readFileSync(packageManifestPath).toString('utf8')) as unknown
                if (!parsedManifest || typeof parsedManifest !== 'object' || Array.isArray(parsedManifest)) {
                    throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
                }
                manifest = parsedManifest as { type?: unknown }
            } catch {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
            }
            if (manifest.type === undefined || manifest.type === 'commonjs') return 'commonjs'
            if (manifest.type === 'module') return 'module'
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        const parentDirectory = path.posix.dirname(packageDirectory)
        if (parentDirectory === packageDirectory) break
        packageDirectory = parentDirectory
    }
    return artifact.packageType
}

const getVerifiedEsmModuleFormat = (artifact: VerifiedProductRuntimeArtifact, relativePath: string): string => {
    const extension = path.extname(relativePath)
    if (extension === '.mjs') return 'module'
    if (extension === '.cjs') return 'commonjs'
    if (extension === '.json') return 'json'
    if (extension === '.js') return getVerifiedPackageType(artifact, relativePath)
    throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
}

const rejectMalformedEsmSourceRequest = (port: MessagePort): void => {
    try {
        port.postMessage({ id: null, error: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH' })
    } catch {
        port.close()
    }
}

const cleanupProductAdapterLease = async (lease: ProductAdapterArtifactLease): Promise<void> => {
    if (!lease.active) return
    if (lease.cleanupPromise) return lease.cleanupPromise
    lease.cleanupPromise = (async () => {
        const { artifact } = lease
        const currentReference = esmArtifactsBySnapshotRoot.get(artifact.snapshotRoot)
        if (currentReference?.deref() === artifact) esmArtifactsBySnapshotRoot.delete(artifact.snapshotRoot)
        await artifact.cleanup()
        lease.active = false
        lease.registryLeases.delete(lease)
        activeProductAdapterArtifactLeases -= 1
    })()
    try {
        await lease.cleanupPromise
    } finally {
        lease.cleanupPromise = undefined
    }
}

const cleanupProductAdapterLeaseSet = async (leases: Set<ProductAdapterArtifactLease>): Promise<void> => {
    let cleanupError: unknown
    for (const lease of [...leases]) {
        try {
            await cleanupProductAdapterLease(lease)
        } catch (error) {
            cleanupError ??= error
        }
    }
    if (cleanupError) throw cleanupError
}

const registryArtifactFinalizer = new runtimeFinalizationRegistry<Set<ProductAdapterArtifactLease>>((leases) => {
    void cleanupProductAdapterLeaseSet(leases).catch(() => {
        pendingFinalizerCleanup.add(leases)
    })
})

const reserveProductAdapterArtifactSlot = async (): Promise<void> => {
    for (const leases of [...pendingFinalizerCleanup]) {
        try {
            await cleanupProductAdapterLeaseSet(leases)
            pendingFinalizerCleanup.delete(leases)
        } catch {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
        }
    }
    if (activeProductAdapterArtifactLeases >= MAX_RETAINED_PRODUCT_ADAPTERS) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    activeProductAdapterArtifactLeases += 1
}

const getRegistryArtifactLeases = (registry: ProductRuntimeAdapterRegistry): Set<ProductAdapterArtifactLease> => {
    if (disposedRegistries.has(registry)) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    let leases = artifactLeasesByRegistry.get(registry)
    if (!leases) {
        leases = new Set<ProductAdapterArtifactLease>()
        artifactLeasesByRegistry.set(registry, leases)
        registryArtifactFinalizer.register(registry, leases, registry)
    }
    return leases
}

/**
 * Retires a registry's verified artifacts after its consumers have stopped.
 * Each load is bounded to 64 MiB and the process retains at most two leases;
 * the registry finalizer is a fallback for callers that do not dispose it.
 */
export const disposeProductRuntimeAdapterArtifacts = async (registry: ProductRuntimeAdapterRegistry): Promise<void> => {
    disposedRegistries.add(registry)
    registryArtifactFinalizer.unregister(registry)
    const leases = artifactLeasesByRegistry.get(registry)
    if (!leases) return
    await cleanupProductAdapterLeaseSet(leases)
    artifactLeasesByRegistry.delete(registry)
    pendingFinalizerCleanup.delete(leases)
}

const handleVerifiedEsmSourceRequest = async (message: unknown, port: MessagePort): Promise<void> => {
    if (!message || typeof message !== 'object') {
        rejectMalformedEsmSourceRequest(port)
        return
    }
    const request = message as { id?: unknown; snapshotRoot?: unknown; url?: unknown }
    if (!Number.isSafeInteger(request.id)) {
        rejectMalformedEsmSourceRequest(port)
        return
    }
    const id = request.id as number
    try {
        if (typeof request.snapshotRoot !== 'string' || typeof request.url !== 'string') {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        const artifactReference = esmArtifactsBySnapshotRoot.get(request.snapshotRoot)
        const artifact = artifactReference?.deref()
        if (!artifact || request.snapshotRoot !== artifact.snapshotRoot) {
            esmArtifactsBySnapshotRoot.delete(request.snapshotRoot)
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        await artifact.assertSnapshotIdentity()
        const requestedPath = new URL(request.url)
        if (requestedPath.protocol !== 'file:') throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        requestedPath.search = ''
        requestedPath.hash = ''
        const filename = path.resolve(fileURLToPath(requestedPath))
        const relativePath = path.relative(artifact.snapshotRoot, filename)
        if (!relativePath || path.isAbsolute(relativePath) || !isWithinSnapshot(artifact.snapshotRoot, filename)) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        const normalizedRelativePath = relativePath.split(path.sep).join('/')
        const bytes = artifact.readFileSync(normalizedRelativePath)
        const format = getVerifiedEsmModuleFormat(artifact, normalizedRelativePath)
        const hasExactTransferableBuffer =
            bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        const source = hasExactTransferableBuffer ? new Uint8Array(bytes.buffer as ArrayBuffer) : Uint8Array.from(bytes)
        port.postMessage({ id, format, source }, [source.buffer as ArrayBuffer])
    } catch {
        try {
            port.postMessage({ id, error: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH' })
        } catch {
            port.close()
        }
    }
}

const registerEsmResolutionHook = (): void => {
    if (esmResolutionHookRegistered && esmResolutionHookPort) return
    const { port1, port2 } = new MessageChannel()
    port1.on('message', (message: unknown) => {
        void handleVerifiedEsmSourceRequest(message, port1)
    })
    port1.start()
    port1.unref()
    register(`data:text/javascript,${encodeURIComponent(esmResolutionHookSource)}`, pathToFileURL(__filename).href, {
        data: { port: port2 },
        transferList: [port2]
    })
    esmResolutionHookPort = port1
    esmResolutionHookRegistered = true
}

const isWithinSnapshot = (snapshotRoot: string, candidatePath: string): boolean => {
    const relativePath = path.relative(path.resolve(snapshotRoot), path.resolve(candidatePath))
    return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath))
}

const importEsmModule = compileFunction('return import(specifier)', ['specifier'], {
    importModuleDynamically: vmConstants.USE_MAIN_CONTEXT_DEFAULT_LOADER
}) as (specifier: string) => Promise<Record<string, unknown>>

const createModuleNotFoundError = (specifier: string): NodeJS.ErrnoException => {
    const error = new Error(`Cannot find module '${specifier}'`) as NodeJS.ErrnoException
    error.code = 'MODULE_NOT_FOUND'
    return error
}

const resolveSnapshotFile = (snapshotRoot: string, candidatePath: string, specifier: string): string => {
    let realPath: string
    try {
        realPath = realpathSync(candidatePath)
    } catch {
        throw createModuleNotFoundError(specifier)
    }
    if (!isWithinSnapshot(snapshotRoot, realPath)) throw createModuleNotFoundError(specifier)
    return realPath
}

interface SnapshotCommonJsModule {
    id: string
    filename: string
    exports: unknown
    loaded: boolean
    parent: SnapshotCommonJsModule | null
    children: SnapshotCommonJsModule[]
    paths: string[]
    require: NodeRequire
}

const createSnapshotCommonJsLoader = (
    artifact: VerifiedProductRuntimeArtifact,
    createRequireFromFile: (filename: string) => NodeRequire
): ((entryPath: string) => Record<string, unknown>) => {
    const moduleCache = new Map<string, SnapshotCommonJsModule>()
    const { snapshotRoot, readFileSync: readVerifiedFile } = artifact

    const loadFile = (candidatePath: string, specifier: string): unknown => {
        const filename = resolveSnapshotFile(snapshotRoot, candidatePath, specifier)
        const cachedModule = moduleCache.get(filename)
        if (cachedModule) return cachedModule.exports

        const extension = path.extname(filename)
        const relativePath = path.relative(snapshotRoot, filename).split(path.sep).join('/')
        const format = getVerifiedEsmModuleFormat(artifact, relativePath)
        if (extension === '.json') {
            const value = JSON.parse(
                readVerifiedFile(relativePath)
                    .toString('utf8')
                    .replace(/^\uFEFF/u, '')
            ) as unknown
            moduleCache.set(filename, {
                id: filename,
                filename,
                exports: value,
                loaded: true,
                parent: null,
                children: [],
                paths: [],
                require: createRequireFromFile(filename)
            })
            return value
        }
        if (format !== 'commonjs') {
            throw createModuleNotFoundError(specifier)
        }

        const moduleRequire = createRequireFromFile(filename)
        const moduleRecord: SnapshotCommonJsModule = {
            id: filename,
            filename,
            exports: {},
            loaded: false,
            parent: null,
            children: [],
            paths: [],
            require: moduleRequire
        }
        moduleCache.set(filename, moduleRecord)

        const snapshotRequire = ((request: string): unknown => {
            if (isBuiltin(request)) return moduleRequire(request)
            const resolved = moduleRequire.resolve(request)
            return loadFile(resolveSnapshotFile(snapshotRoot, resolved, request), request)
        }) as NodeRequire
        const snapshotResolve = ((request: string): string => {
            if (isBuiltin(request)) return moduleRequire.resolve(request)
            return resolveSnapshotFile(snapshotRoot, moduleRequire.resolve(request), request)
        }) as NodeRequire['resolve']
        snapshotResolve.paths = (request: string): string[] | null => {
            if (isBuiltin(request)) return null
            return moduleRequire.resolve.paths(request)?.filter((candidate) => isWithinSnapshot(snapshotRoot, candidate)) ?? null
        }
        snapshotRequire.resolve = snapshotResolve
        moduleRecord.require = snapshotRequire

        let source = readVerifiedFile(relativePath)
            .toString('utf8')
            .replace(/^\uFEFF/u, '')
        source = source.replace(/^#![^\n]*(?:\n|$)/u, '\n')
        try {
            const wrapper = compileFunction(source, ['exports', 'require', 'module', '__filename', '__dirname'], {
                filename,
                importModuleDynamically: vmConstants.USE_MAIN_CONTEXT_DEFAULT_LOADER
            })
            wrapper.call(moduleRecord.exports, moduleRecord.exports, snapshotRequire, moduleRecord, filename, path.dirname(filename))
            moduleRecord.loaded = true
            return moduleRecord.exports
        } catch (error) {
            moduleCache.delete(filename)
            throw error
        }
    }

    return (entryPath: string): Record<string, unknown> => loadFile(entryPath, entryPath) as Record<string, unknown>
}

const sourceSchema = z.discriminatedUnion('kind', [
    z
        .object({
            kind: z.literal('git'),
            repositoryUrl: z.string().url().max(2048),
            revision: z.string().regex(/^[a-f0-9]{40}$/u),
            artifactPath: z.string().min(1).max(4096),
            integrity: z.string().regex(/^[a-f0-9]{64}$/u)
        })
        .strict(),
    z
        .object({
            kind: z.literal('file'),
            artifactPath: z.string().min(1).max(4096),
            integrity: z.string().regex(/^[a-f0-9]{64}$/u)
        })
        .strict()
])

const parseSource = (value: unknown): ProductRuntimeAdapterSource => {
    try {
        return sourceSchema.parse(value) as ProductRuntimeAdapterSource
    } catch {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
}

const parseAllowlistEntry = (value: string): ProductRuntimeAdapterSource => {
    try {
        return parseSource(JSON.parse(value))
    } catch {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
}

/** Reads the owner-approved Node deployment allowlist; no registry lookup occurs. */
export const readProductRuntimeAdapterEnvironment = (
    environment: ProductRuntimeAdapterEnvironment
): LoadProductRuntimeAdapterOptions | null => {
    const values = [
        environment.PRODUCT_RUNTIME_ADAPTER_PACKAGE,
        environment.PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID,
        environment.PRODUCT_RUNTIME_ADAPTER_VERSION,
        environment.PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION,
        environment.PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT,
        environment.PRODUCT_RUNTIME_ADAPTER_ALLOWLIST
    ]
    if (values.every((value) => !value?.trim())) return null
    if (values.some((value) => !value?.trim())) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    const protocolVersion = Number(environment.PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION)
    if (!Number.isInteger(protocolVersion) || protocolVersion <= 0) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_PROTOCOL_MISMATCH')
    }
    const packageName = environment.PRODUCT_RUNTIME_ADAPTER_PACKAGE as string
    if (!PRODUCT_ADAPTER_PACKAGE_NAME_PATTERN.test(packageName)) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    const source = parseAllowlistEntry(environment.PRODUCT_RUNTIME_ADAPTER_ALLOWLIST as string)
    if (source.kind === 'git' && !isAllowedProductAdapterGitRepositoryUrl(source.repositoryUrl)) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    if (!path.isAbsolute(source.artifactPath)) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    return {
        packageName,
        expectedProductId: environment.PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID as string,
        expectedProductVersion: environment.PRODUCT_RUNTIME_ADAPTER_VERSION as string,
        expectedProtocolVersion: protocolVersion,
        expectedSchemaFingerprint: environment.PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT as string,
        source
    }
}

const assertCompatibility = (
    adapter: ProductRuntimeAdapter | undefined,
    options: LoadProductRuntimeAdapterOptions
): ProductRuntimeAdapter => {
    if (
        !adapter?.manifest ||
        adapter.policyVersion !== 1 ||
        adapter.manifest.productId !== options.expectedProductId ||
        adapter.manifest.productVersion !== options.expectedProductVersion ||
        adapter.manifest.protocolVersion !== options.expectedProtocolVersion ||
        adapter.manifest.schemaFingerprint !== options.expectedSchemaFingerprint ||
        typeof adapter.createRoomPolicy !== 'function'
    ) {
        throw new ProductRuntimeAdapterError(
            adapter?.manifest?.productId !== options.expectedProductId
                ? 'PRODUCT_ADAPTER_NOT_FOUND'
                : adapter?.manifest?.productVersion !== options.expectedProductVersion
                ? 'PRODUCT_ADAPTER_VERSION_MISMATCH'
                : adapter?.manifest?.protocolVersion !== options.expectedProtocolVersion
                ? 'PRODUCT_ADAPTER_PROTOCOL_MISMATCH'
                : adapter?.manifest?.schemaFingerprint !== options.expectedSchemaFingerprint
                ? 'PRODUCT_ADAPTER_SCHEMA_MISMATCH'
                : 'PRODUCT_ADAPTER_POLICY_MISMATCH'
        )
    }
    return adapter
}

/** Verifies exact bytes/provenance before importing, then atomically registers. */
export const loadProductRuntimeAdapter = async (
    registry: ProductRuntimeAdapterRegistry,
    options: LoadProductRuntimeAdapterOptions
): Promise<ProductRuntimeAdapter> => {
    if (
        !options ||
        !PRODUCT_ADAPTER_PACKAGE_NAME_PATTERN.test(options.packageName) ||
        typeof options.expectedProductId !== 'string' ||
        !options.expectedProductId.trim() ||
        typeof options.expectedProductVersion !== 'string' ||
        !options.expectedProductVersion.trim() ||
        typeof options.expectedSchemaFingerprint !== 'string' ||
        !options.expectedSchemaFingerprint.trim() ||
        !Number.isInteger(options.expectedProtocolVersion) ||
        options.expectedProtocolVersion <= 0
    ) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    }
    const source = parseSource(options.source)
    const registryLeases = getRegistryArtifactLeases(registry)
    await reserveProductAdapterArtifactSlot()
    let slotReserved = true
    let artifact: VerifiedProductRuntimeArtifact | null = null
    let lease: ProductAdapterArtifactLease | null = null
    try {
        if (disposedRegistries.has(registry)) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
        artifact = await verifyProductRuntimeArtifact(source, options.createRequireFromFile ?? createRequire)
        lease = { artifact, registryLeases, active: true }
        registryLeases.add(lease)
        slotReserved = false
        if (disposedRegistries.has(registry)) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
        if (artifact.packageName !== options.packageName || artifact.packageVersion !== options.expectedProductVersion) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_VERSION_MISMATCH')
        }
        const entryRelativePath = path.relative(artifact.snapshotRoot, artifact.entryPath).split(path.sep).join('/')
        const entryFormat = getVerifiedEsmModuleFormat(artifact, entryRelativePath)
        if (entryFormat === 'json') throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
        registerEsmResolutionHook()
        esmArtifactsBySnapshotRoot.set(artifact.snapshotRoot, new runtimeWeakReference(artifact))
        const moduleExports =
            entryFormat === 'commonjs'
                ? createSnapshotCommonJsLoader(artifact, options.createRequireFromFile ?? createRequire)(artifact.entryPath)
                : await importEsmModule(pathToFileURL(artifact.entryPath).href)
        const createAdapter = moduleExports.createProductRuntimeAdapter
        if (typeof createAdapter !== 'function') {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
        }
        const adapter = assertCompatibility((createAdapter as () => ProductRuntimeAdapter)(), options)
        const browserAdapter = adapter.manifest.browserAdapter
        let browserArtifact: ProductRuntimeBrowserAdapterArtifact | undefined
        if (browserAdapter) {
            if (
                browserAdapter.adapterAbiVersion !== BROWSER_ADAPTER_ABI_VERSION ||
                browserAdapter.artifactPath !== browserAdapter.artifactPath.trim()
            ) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
            }
            const bytes = await artifact.readFile(browserAdapter.artifactPath)
            const artifactHash = createHash('sha256').update(bytes).digest('hex')
            if (adapter.manifest.artifactHash !== artifactHash) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
            }
            const descriptor: ProductRuntimeBrowserAdapterArtifact['descriptor'] = {
                productId: adapter.manifest.productId,
                productVersion: adapter.manifest.productVersion,
                protocolVersion: adapter.manifest.protocolVersion,
                schemaFingerprint: adapter.manifest.schemaFingerprint,
                adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
                artifactHash
            }
            browserArtifact = { descriptor, bytes }
        }

        const browserUi = adapter.manifest.browserUi
        let browserUiArtifact: ProductRuntimeBrowserUiArtifact | undefined
        if (browserUi !== undefined) {
            if (!browserUi || typeof browserUi !== 'object' || Array.isArray(browserUi)) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
            }
            const parsedDescriptor = productRuntimeBrowserUiArtifactDescriptorSchema.safeParse(browserUi.descriptor)
            if (
                typeof browserUi.artifactPath !== 'string' ||
                !browserUi.artifactPath.trim() ||
                browserUi.artifactPath !== browserUi.artifactPath.trim() ||
                !parsedDescriptor.success ||
                parsedDescriptor.data.productId !== adapter.manifest.productId ||
                parsedDescriptor.data.productVersion !== adapter.manifest.productVersion
            ) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
            }
            const bytes = await artifact.readFile(browserUi.artifactPath)
            if (bytes.length === 0 || bytes.length > MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
            }
            const artifactHash = createHash('sha256').update(bytes).digest('hex')
            if (parsedDescriptor.data.artifactHash !== artifactHash) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
            }
            browserUiArtifact = { descriptor: parsedDescriptor.data, bytes }
        }

        if (!bindVerifiedProductRuntimeAdapterAttestation(artifact, adapter, browserArtifact?.descriptor.artifactHash ?? null)) {
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        }
        return registry.registerLoadedAdapter(adapter, browserArtifact, browserUiArtifact)
    } catch (error) {
        if (lease) {
            try {
                await cleanupProductAdapterLease(lease)
            } catch (cleanupError) {
                pendingFinalizerCleanup.add(registryLeases)
                throw cleanupError
            }
        } else if (slotReserved) {
            activeProductAdapterArtifactLeases -= 1
        }
        throw error
    }
}
