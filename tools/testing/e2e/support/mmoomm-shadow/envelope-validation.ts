import type { PlatformCompatibility } from './types'
import {
    type SourceInventory,
    array,
    assertKeys,
    canonicalizeShadowJson,
    codename,
    fail,
    integer,
    literal,
    record,
    safeRelativeFile,
    sha256,
    text,
    unique
} from './validation-core'

export const assertSourceBundle = (value: unknown, productVersion: string, compatibility: PlatformCompatibility): SourceInventory => {
    const bundle = record(value, '$.sourceBundle')
    literal(bundle.schemaVersion, 1, '$.sourceBundle.schemaVersion')
    literal(bundle.product, 'universo-mmoomm', '$.sourceBundle.product')
    if (text(bundle.productVersion, '$.sourceBundle.productVersion') !== productVersion) {
        fail('$.sourceBundle.productVersion', 'must match the plan envelope productVersion')
    }
    if (canonicalizeShadowJson(bundle.platformCompatibility) !== canonicalizeShadowJson(compatibility)) {
        fail('$.sourceBundle.platformCompatibility', 'must match the plan envelope platformCompatibility')
    }
    const projects = array(bundle.projects, '$.sourceBundle.projects', true)
    const codenames: string[] = []
    const manifestFiles: string[] = []
    projects.forEach((entry, index) => {
        const itemPath = `$.sourceBundle.projects[${index}]`
        const item = record(entry, itemPath)
        codenames.push(codename(item.codename, `${itemPath}.codename`))
        manifestFiles.push(safeRelativeFile(item.manifestFile, `${itemPath}.manifestFile`))
    })
    unique(codenames, '$.sourceBundle.projects.codename')
    const files = array(bundle.files, '$.sourceBundle.files', true)
    const inventory = new Map<string, string>()
    files.forEach((entry, index) => {
        const itemPath = `$.sourceBundle.files[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['file', 'sha256'])
        const file = safeRelativeFile(item.file, `${itemPath}.file`)
        if (inventory.has(file)) fail(`${itemPath}.file`, 'source inventory paths must be unique')
        inventory.set(file, sha256(item.sha256, `${itemPath}.sha256`))
    })
    for (const manifestFile of manifestFiles) {
        if (!inventory.has(manifestFile)) fail('$.sourceBundle.projects.manifestFile', 'must identify a file in sourceBundle.files')
    }
    return inventory
}

export const assertCompatibility = (value: unknown): void => {
    const item = record(value, '$.platformCompatibility')
    text(item.platformRevision, '$.platformCompatibility.platformRevision', {
        pattern: /^[a-f0-9]{40,64}$/,
        patternLabel: 'expected a hexadecimal Platformo revision'
    })
    text(item.editor, '$.platformCompatibility.editor', { pattern: /^v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/ })
    text(item.editorBuildLockHash, '$.platformCompatibility.editorBuildLockHash', { pattern: /^sha256:[a-f0-9]{64}$/ })
    text(item.runtimeEngine, '$.platformCompatibility.runtimeEngine', { pattern: /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/ })
    integer(item.colyseusProtocol, '$.platformCompatibility.colyseusProtocol', 1, 100)
}
