import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
    readMmoommExtractionEvidence,
    validateMmoommExtractionEvidence,
    writeMmoommExtractionEvidence
} from './mmoommExtractionEvidence.mjs'
import { resolveImmutableRevision, runEvidenceCommand, sanitizeEvidenceManifest } from './runMmoommExtractionEvidence.mjs'
import {
    MAX_STREAMING_BUFFER_CHARS,
    MAX_STREAMING_LINE_CHARS,
    createStreamingRedactor,
    createStreamingSanitizer,
    sanitizeCommandText,
    sensitiveEnvironmentSecrets
} from '../redactSensitiveText.mjs'

const valid = () => ({
    schemaVersion: 1,
    testId: 'P-01',
    requirementIds: ['RQ-02'],
    command: ['pnpm', 'test:e2e:mmoomm-extraction-roundtrip:local-supabase'],
    platformoRevision: 'a'.repeat(40),
    mmoommRevision: 'b'.repeat(40),
    contractsRevision: 'c'.repeat(40),
    environment: 'linux-x64',
    node: '22.22.0',
    pnpm: '12.4.1',
    supabaseMode: 'local-minimal-dedicated',
    cacheState: 'cold',
    startedAt: '2026-11-28T10:00:00.000Z',
    finishedAt: '2026-11-28T10:01:00.000Z',
    exitCode: 0,
    status: 'passed',
    artifactPaths: ['artifacts/roundtrip.json'],
    limitations: []
})

test('accepts a complete passed evidence manifest and round-trips it atomically', async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mmoomm-evidence-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const output = path.join(directory, 'nested', 'P-01.json')
    const written = await writeMmoommExtractionEvidence(output, valid())
    assert.equal(written.status, 'passed')
    assert.deepEqual(await readMmoommExtractionEvidence(output), valid())
    assert.equal((await readFile(output, 'utf8')).endsWith('\n'), true)
})

test('failed, skipped and blocked statuses require truthful exit data', () => {
    assert.equal(validateMmoommExtractionEvidence({ ...valid(), status: 'failed', exitCode: 1 }).status, 'failed')
    assert.throws(() => validateMmoommExtractionEvidence({ ...valid(), status: 'failed', exitCode: 0 }), /non-zero exitCode/u)
    assert.throws(() => validateMmoommExtractionEvidence({ ...valid(), status: 'skipped' }), /skipReason/u)
    assert.throws(() => validateMmoommExtractionEvidence({ ...valid(), status: 'blocked' }), /skipReason/u)
    assert.throws(() => validateMmoommExtractionEvidence({ ...valid(), exitCode: 1 }), /passed evidence/u)
})

test('rejects mutable revisions, unknown fields, duplicate requirements and invalid time ranges', () => {
    assert.throws(() => validateMmoommExtractionEvidence({ ...valid(), mmoommRevision: 'main' }), /invalid format/u)
    assert.throws(() => validateMmoommExtractionEvidence({ ...valid(), unexpected: true }), /unknown field/u)
    assert.throws(() => validateMmoommExtractionEvidence({ ...valid(), requirementIds: ['RQ-02', 'RQ-02'] }), /duplicate values/u)
    assert.throws(() => validateMmoommExtractionEvidence({ ...valid(), finishedAt: '2026-11-28T09:59:00.000Z' }), /must not precede/u)
})

test('screenshot evidence records locale, theme, viewport, path and SHA-256', () => {
    const screenshot = {
        testId: 'P-10',
        command: ['pnpm', 'docs:mmoomm-extraction:screenshots:local-supabase'],
        platformoRevision: 'a'.repeat(40),
        mmoommRevision: 'b'.repeat(40),
        locale: 'ru',
        theme: 'dark',
        viewport: { width: 390, height: 844 },
        artifactPath: 'artifacts/p10-ru-dark-mobile.png',
        sha256: 'c'.repeat(64)
    }
    expectEqual(validateMmoommExtractionEvidence({ ...valid(), screenshots: [screenshot] }).screenshots, [screenshot])
    assert.throws(
        () => validateMmoommExtractionEvidence({ ...valid(), screenshots: [{ ...screenshot, artifactPath: '../escape.png' }] }),
        /relative artifact path/u
    )
    assert.throws(
        () => validateMmoommExtractionEvidence({ ...valid(), screenshots: [{ ...screenshot, sha256: 'abc' }] }),
        /invalid format/u
    )
})

const expectEqual = (actual, expected) => assert.deepEqual(actual, expected)

test('evidence runs require an immutable clean revision', async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mmoomm-evidence-repo-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    execFileSync('git', ['init', '-q'], { cwd: directory })
    execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: directory })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: directory })
    await writeFile(path.join(directory, 'fixture.txt'), 'fixture\n')
    execFileSync('git', ['add', 'fixture.txt'], { cwd: directory })
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: directory })
    const revision = await resolveImmutableRevision(directory)
    assert.match(revision, /^[a-f0-9]{40}$/u)
    await writeFile(path.join(directory, 'dirty.txt'), 'dirty\n')
    await assert.rejects(resolveImmutableRevision(directory), /must be clean/u)
})

test('does not overwrite unrelated existing evidence', async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mmoomm-evidence-existing-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const output = path.join(directory, 'evidence.json')
    await writeFile(output, 'sentinel')
    await assert.rejects(writeMmoommExtractionEvidence(output, valid()), /EEXIST|EPERM|EACCES/u)
    assert.equal(await readFile(output, 'utf8'), 'sentinel')
})

test('streaming redaction handles secrets, paths, JWTs, assignments and PII split across byte chunks', async () => {
    const source = '/home/private/platformo'
    const envSecret = 'environment-secret-value'
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature_value'
    const input = `${source} ${envSecret} ${jwt} API_KEY="key with spaces" --password unknown-value {"password": "json secret", 'token': 'quoted secret'} https://user:pass@example.test/db person@example.test\n`
    const bytes = Buffer.from(input, 'utf8')
    const chunks = [...bytes].map((byte) => Buffer.from([byte]))
    let output = ''
    for await (const chunk of Readable.from(chunks).pipe(createStreamingSanitizer([[source, '<platformo-source>']], [envSecret]))) {
        output += chunk.toString('utf8')
    }
    for (const secret of [
        source,
        envSecret,
        jwt,
        'key with spaces',
        'unknown-value',
        'json secret',
        'quoted secret',
        'user:pass',
        'person@example.test'
    ]) {
        assert.equal(output.includes(secret), false, secret)
    }
    assert.match(output, /<platformo-source>/u)
    assert.match(output, /<redacted>/u)
    assert.match(output, /<redacted-jwt>/u)
    assert.match(output, /<redacted-email>/u)
})

test('streaming redaction bounds huge newline-free lines and carries split known secrets', () => {
    const secret = 'split secret with spaces'
    const redactor = createStreamingRedactor([], [secret])
    const prefix = 'x'.repeat(MAX_STREAMING_BUFFER_CHARS - 10)
    const output = [
        redactor.write(prefix),
        redactor.write('split '),
        redactor.write('secret'),
        redactor.write(' with spaces\n'),
        redactor.finish()
    ].join('')
    assert.equal(output.includes(secret), false)
    assert.match(output, /<redacted>\n$/u)
    assert.equal(output.length, prefix.length + '<redacted>\n'.length)

    const hugeLine = createStreamingRedactor()
    const hugeOutput = hugeLine.write('x'.repeat(MAX_STREAMING_LINE_CHARS + 1)) + hugeLine.finish()
    assert.equal(hugeOutput, '<redacted-long-line>')
})

test('evidence command streams sanitized stdout and stderr into one persistent log', async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mmoomm-evidence-command-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const logPath = path.join(directory, 'run.json.log')
    const secret = 'command-secret-value'
    const result = await runEvidenceCommand(
        [process.execPath, '-e', `process.stdout.write('stdout token=${secret}\\n'); process.stderr.write('stderr ${secret}\\n')`],
        logPath,
        { secrets: [secret] }
    )
    assert.equal(result.exitCode, 0)
    assert.equal(result.error, null)
    const log = await readFile(logPath, 'utf8')
    assert.match(log, /stdout token=<redacted>/u)
    assert.match(log, /stderr <redacted>/u)
    assert.match(log, /\[evidence-runner\] exitCode=0 signal=null/u)
    assert.equal(log.includes(secret), false)
})

test('sensitive environment collection includes short non-empty secret values', () => {
    assert.deepEqual(sensitiveEnvironmentSecrets({ API_KEY: 'abc', PASSWORD: '', SAFE_VALUE: 'visible' }), ['abc'])
})

test('evidence spawn errors are sanitized in the result and persistent log', async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mmoomm-evidence-spawn-error-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const executable = path.join(directory, 'private-command')
    const logPath = path.join(directory, 'run.json.log')
    const result = await runEvidenceCommand([executable], logPath, { replacements: [[executable, '<redacted-command>']] })
    assert.equal(result.exitCode, 1)
    assert.equal(result.error.includes(executable), false)
    assert.match(result.error, /<redacted-command>/u)
    const log = await readFile(logPath, 'utf8')
    assert.equal(log.includes(executable), false)
    assert.match(log, /\[evidence-runner\] spawn <redacted-command> ENOENT/u)
})

test('evidence manifest sanitizes command arguments and every free-text field', () => {
    const secret = 'manifest-secret-value'
    const source = '/home/private/platformo'
    const manifest = sanitizeEvidenceManifest(
        {
            ...valid(),
            command: ['node', 'script.mjs', '--password', secret, `https://user:pass@example.test/db`],
            environment: `linux person@example.test ${source}`,
            limitations: [`token=${secret}`],
            artifactPaths: [`${source}/artifact.log`]
        },
        [[source, '<platformo-source>']],
        [secret]
    )
    assert.deepEqual(manifest.command, ['node', 'script.mjs', '--password', '<redacted>', 'https://<redacted>@example.test/db'])
    assert.equal(manifest.environment, 'linux <redacted-email> <platformo-source>')
    assert.deepEqual(manifest.limitations, ['token=<redacted>'])
    assert.deepEqual(manifest.artifactPaths, ['<platformo-source>/artifact.log'])
    assert.equal(JSON.stringify(manifest).includes(secret), false)
    assert.equal(JSON.stringify(manifest).includes('user:pass'), false)
})

test('legacy report command text stays comma-joined while redacting separate sensitive values', () => {
    assert.equal(sanitizeCommandText(['pnpm', '--password', 'unknown-value', 'test']), 'pnpm,--password,<redacted>,test')
})
