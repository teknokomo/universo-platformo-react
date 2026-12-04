import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const EDITOR_BUILD_LOCK_FILES = Object.freeze([
    'pnpm-lock.yaml',
    'packages/universo-react-playcanvas-editor-frontend/package.json',
    'packages/universo-react-playcanvas-editor-frontend/vendor/package.playcanvas-editor.json'
])

export const computeEditorBuildLockHash = (root) => {
    const entries = EDITOR_BUILD_LOCK_FILES.map((relativePath) => ({
        path: relativePath,
        sha256: createHash('sha256')
            .update(fs.readFileSync(path.join(root, relativePath)))
            .digest('hex')
    }))
    return `sha256:${createHash('sha256').update(JSON.stringify(entries), 'utf8').digest('hex')}`
}
