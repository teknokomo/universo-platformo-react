import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const filePath = path.join(directory, entry.name)
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(filePath)
        return entry.name.endsWith('.ts') ? [filePath] : []
    })

describe('playcanvas-host package boundary', () => {
    it('contains no MMOOMM, MUI, Colyseus or backend dependencies', () => {
        for (const filePath of sourceFiles(srcDir)) {
            const source = readFileSync(filePath, 'utf8')
            expect(source, filePath).not.toMatch(/mmoomm|@mui\/|colyseus|applications-backend|metahubs-backend/i)
        }
    })
})
