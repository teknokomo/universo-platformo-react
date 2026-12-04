import assert from 'node:assert/strict'
import test from 'node:test'
import { parseMmoommProductSource } from './mmoommProductSource.mjs'

const validSource = {
    repository: 'teknokomo/universo-mmoomm-playcanvas',
    revision: 'abcdef0123456789abcdef0123456789abcdef01'
}

test('accepts and normalizes an exact pinned MMOOMM repository revision', () => {
    assert.deepEqual(parseMmoommProductSource(validSource), validSource)
    assert.equal(parseMmoommProductSource({ ...validSource, revision: validSource.revision.toUpperCase() }).revision, validSource.revision)
})

test('rejects another repository and non-exact revisions', () => {
    assert.throws(() => parseMmoommProductSource({ ...validSource, repository: 'example/other' }))
    assert.throws(() => parseMmoommProductSource({ ...validSource, revision: 'main' }))
    assert.throws(() => parseMmoommProductSource({ ...validSource, revision: '0'.repeat(40) }))
})
