import assert from 'node:assert/strict'
import test from 'node:test'
import { assertCleanWorktree, findDirtyWorktreeEntries, validateImmutableRevision } from './mmoommGitPreflight.mjs'

const revision = '62cc34c4315a8fc9283ce4dc67539a8daa1ffeb2'

test('immutable revision validation accepts only full lowercase commit SHAs', () => {
    assert.equal(validateImmutableRevision(revision), revision)
    assert.throws(() => validateImmutableRevision('main'), {
        message: 'revision must be an immutable 40-character lowercase commit SHA'
    })
    for (const value of [undefined, '', 'main', 'HEAD', revision.slice(0, 7), revision.toUpperCase(), `${revision}\n`, 'g'.repeat(40)]) {
        assert.throws(() => validateImmutableRevision(value, 'Platformo revision'), {
            message: 'Platformo revision must be an immutable 40-character lowercase commit SHA'
        })
    }
})

test('dirty worktree parser accepts empty porcelain output and rejects invalid input', () => {
    assert.deepEqual(findDirtyWorktreeEntries(''), [])
    assert.deepEqual(findDirtyWorktreeEntries('\0\0'), [])
    assert.throws(() => findDirtyWorktreeEntries(null), { message: 'Git porcelain output must be a string' })
    assert.throws(() => findDirtyWorktreeEntries('not-porcelain\0'), { message: 'Invalid Git porcelain entry' })
})

test('dirty worktree parser retains tracked, staged and untracked statuses', () => {
    const porcelain = ' M package.json\0M  pnpm-lock.yaml\0?? tools/new-test.mjs\0'
    assert.deepEqual(findDirtyWorktreeEntries(porcelain), [
        { status: ' M', path: 'package.json' },
        { status: 'M ', path: 'pnpm-lock.yaml' },
        { status: '??', path: 'tools/new-test.mjs' }
    ])
})

test('dirty worktree parser pairs rename and copy paths and rejects missing source paths', () => {
    assert.deepEqual(findDirtyWorktreeEntries('R  new.ts\0old.ts\0C  copied.ts\0source.ts\0'), [
        { status: 'R ', path: 'new.ts <- old.ts' },
        { status: 'C ', path: 'copied.ts <- source.ts' }
    ])
    assert.throws(() => findDirtyWorktreeEntries('R  new.ts\0'), {
        message: 'Git rename/copy entry is missing its source path'
    })
})

test('clean worktree assertion returns an empty list and preserves labeled dirty-worktree errors', () => {
    assert.deepEqual(assertCleanWorktree('', 'Platformo'), [])
    assert.throws(() => assertCleanWorktree(' M package.json\0'), {
        message: 'repository worktree is dirty or has untracked files: package.json'
    })
    assert.throws(() => assertCleanWorktree(' M package.json\0?? new.txt\0', 'Platformo'), {
        message: 'Platformo worktree is dirty or has untracked files: package.json, new.txt'
    })
})
