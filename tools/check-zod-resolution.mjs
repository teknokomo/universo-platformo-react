import fs from 'node:fs'
import path from 'node:path'

import { parsePnpmWorkspaceScalarMap } from './pnpm-workspace-config.mjs'

const ROOT_DIR = process.cwd()
const LOCKFILE_PATH = path.join(ROOT_DIR, 'pnpm-lock.yaml')
const PNPM_WORKSPACE_PATH = path.join(ROOT_DIR, 'pnpm-workspace.yaml')
const REQUIRED_ZOD_VERSION = '4.6.7'

const fail = (message) => {
    console.error(`[check-zod-resolution] FAIL: ${message}`)
    process.exit(1)
}

const readWorkspaceZodVersions = () => {
    const workspaceText = fs.readFileSync(PNPM_WORKSPACE_PATH, 'utf8')
    const override = parsePnpmWorkspaceScalarMap(workspaceText, 'overrides').get('zod')
    if (override !== REQUIRED_ZOD_VERSION) {
        fail(`pnpm-workspace.yaml overrides.zod must be "${REQUIRED_ZOD_VERSION}", found "${String(override)}"`)
    }

    const catalog = parsePnpmWorkspaceScalarMap(workspaceText, 'catalog').get('zod')
    if (catalog !== REQUIRED_ZOD_VERSION) {
        fail(`pnpm-workspace.yaml catalog.zod must be "${REQUIRED_ZOD_VERSION}", found "${String(catalog)}"`)
    }
}

const readWorkspaceManifests = () => {
    const manifests = [path.join(ROOT_DIR, 'package.json')]
    const packagesRoot = path.join(ROOT_DIR, 'packages')
    for (const entry of fs.readdirSync(packagesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const manifestPath = path.join(packagesRoot, entry.name, 'package.json')
        if (fs.existsSync(manifestPath)) {
            manifests.push(manifestPath)
        }
    }

    return manifests
}

const checkDirectDependencies = () => {
    const declarations = []
    const dependencySections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']

    for (const manifestPath of readWorkspaceManifests()) {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
        for (const section of dependencySections) {
            const version = manifest[section]?.zod
            if (version === undefined) continue
            declarations.push({ manifestPath, section, version })
            if (version !== 'catalog:') {
                const relativePath = path.relative(ROOT_DIR, manifestPath)
                fail(`${relativePath} ${section}.zod must use "catalog:", found "${version}"`)
            }
        }
    }

    if (declarations.length === 0) {
        fail('no direct Zod workspace dependencies found; expected declarations to use catalog:')
    }

    return declarations.length
}

const collectZodLockfileVersions = () => {
    if (!fs.existsSync(LOCKFILE_PATH)) {
        fail('pnpm-lock.yaml not found; run pnpm install first')
    }

    const lockfile = fs.readFileSync(LOCKFILE_PATH, 'utf8')
    const versions = new Set()
    for (const match of lockfile.matchAll(/^ {2}zod@(\d+\.\d+\.\d+(?:-[0-9a-zA-Z.]+)?)(?:\([^\n]*\))?:\s*$/gm)) {
        versions.add(match[1])
    }
    return [...versions]
}

const main = () => {
    readWorkspaceZodVersions()
    const directDependencyCount = checkDirectDependencies()

    const versions = collectZodLockfileVersions()
    if (versions.length !== 1 || versions[0] !== REQUIRED_ZOD_VERSION) {
        fail(`lockfile must resolve only zod@${REQUIRED_ZOD_VERSION}, found [${versions.slice().sort().join(', ')}]`)
    }

    console.log(
        `[check-zod-resolution] OK: override=${REQUIRED_ZOD_VERSION}, catalog=${REQUIRED_ZOD_VERSION}, directDependencies=${directDependencyCount}, lockfile zod versions=[${versions.join(
            ', '
        )}]`
    )
}

main()
