import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { writeMmoommRollbackEvidence } from './mmoommRollbackEvidence.ts'

const withEvidenceEnvironment = async (run: (root: string) => void) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mmoomm-rollback-evidence-'))
    const previous = {
        evidencePath: process.env.MMOOMM_ROLLBACK_EVIDENCE_PATH,
        contextPath: process.env.MMOOMM_ROLLBACK_CONTEXT_PATH,
        fixtureSha256: process.env.MMOOMM_ROLLBACK_FIXTURE_SHA256
    }
    try {
        const contextPath = path.join(root, 'context.json')
        const evidencePath = path.join(root, 'evidence.json')
        fs.writeFileSync(contextPath, JSON.stringify({ sourceFingerprints: { platformo: 'a'.repeat(40) } }))
        process.env.MMOOMM_ROLLBACK_EVIDENCE_PATH = evidencePath
        process.env.MMOOMM_ROLLBACK_CONTEXT_PATH = contextPath
        process.env.MMOOMM_ROLLBACK_FIXTURE_SHA256 = 'b'.repeat(64)
        run(root)
    } finally {
        for (const [key, value] of [
            ['MMOOMM_ROLLBACK_EVIDENCE_PATH', previous.evidencePath],
            ['MMOOMM_ROLLBACK_CONTEXT_PATH', previous.contextPath],
            ['MMOOMM_ROLLBACK_FIXTURE_SHA256', previous.fixtureSha256]
        ] as const) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
        fs.rmSync(root, { recursive: true, force: true })
    }
}

test('writes exact rollback sentinels and source fingerprints without overwriting evidence', () => {
    withEvidenceEnvironment((root) => {
        writeMmoommRollbackEvidence({
            beforeRows: ['row-b', 'row-a'],
            afterRows: ['row-a', 'row-b'],
            metahubId: 'metahub-a',
            applicationId: 'application-a'
        })
        const evidencePath = path.join(root, 'evidence.json')
        const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'))
        assert.equal(evidence.status, 'passed')
        assert.deepEqual(evidence.sourceFingerprints, { platformo: 'a'.repeat(40) })
        assert.deepEqual(evidence.dataSentinels.rows, { before: ['row-a', 'row-b'], after: ['row-a', 'row-b'] })
        assert.throws(
            () =>
                writeMmoommRollbackEvidence({
                    beforeRows: ['row-a'],
                    afterRows: ['row-a'],
                    metahubId: 'metahub-a',
                    applicationId: 'application-a'
                }),
            /EEXIST/u
        )
    })
})

test('fails closed when runtime verification changes a seeded row sentinel', () => {
    withEvidenceEnvironment((root) => {
        assert.throws(
            () =>
                writeMmoommRollbackEvidence({
                    beforeRows: ['row-a'],
                    afterRows: ['row-b'],
                    metahubId: 'metahub-a',
                    applicationId: 'application-a'
                }),
            /sentinels changed/u
        )
        assert.equal(fs.existsSync(path.join(root, 'evidence.json')), false)
    })
})
