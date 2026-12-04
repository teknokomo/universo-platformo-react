#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { finished } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { writeMmoommExtractionEvidence } from './mmoommExtractionEvidence.mjs'
import { createStreamingSanitizer, sanitizeCommandArguments, sanitizeText, sensitiveEnvironmentSecrets } from '../redactSensitiveText.mjs'

const fail = (message) => {
    throw new Error(message)
}

const parseArgs = (argv) => {
    const options = {
        testId: '',
        requirementIds: [],
        platformo: '',
        mmoomm: '',
        contracts: '',
        environment: '',
        supabaseMode: '',
        cacheState: '',
        output: '',
        limitations: [],
        command: []
    }
    const valueFlags = new Map([
        ['--test-id', 'testId'],
        ['--platformo', 'platformo'],
        ['--mmoomm', 'mmoomm'],
        ['--contracts', 'contracts'],
        ['--environment', 'environment'],
        ['--supabase-mode', 'supabaseMode'],
        ['--cache-state', 'cacheState'],
        ['--output', 'output']
    ])
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index]
        if (argument === '--') {
            options.command = argv.slice(index + 1)
            break
        }
        if (argument === '--requirement-id') {
            options.requirementIds.push(argv[index + 1] ?? '')
            index += 1
            continue
        }
        if (argument === '--limitation') {
            options.limitations.push(argv[index + 1] ?? '')
            index += 1
            continue
        }
        const key = valueFlags.get(argument)
        if (!key) fail(`Unknown argument: ${argument}`)
        const value = argv[index + 1]
        if (!value || value.startsWith('--')) fail(`${argument} requires a value`)
        options[key] = value
        index += 1
    }
    for (const key of ['testId', 'platformo', 'mmoomm', 'contracts', 'environment', 'supabaseMode', 'cacheState', 'output']) {
        if (!options[key]) fail(`${key} is required`)
    }
    if (options.requirementIds.length === 0) fail('at least one --requirement-id is required')
    if (options.command.length === 0) fail('a command is required after --')
    return options
}

const gitText = (repo, args) => {
    const result = spawn('git', ['-C', repo, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    result.stdout.setEncoding('utf8')
    result.stderr.setEncoding('utf8')
    result.stdout.on('data', (chunk) => (stdout += chunk))
    result.stderr.on('data', (chunk) => (stderr += chunk))
    return new Promise((resolve, reject) => {
        result.once('error', reject)
        result.once('exit', (code) => {
            if (code !== 0) reject(new Error(`git ${args.join(' ')} failed: ${stderr.trim()}`))
            else resolve(stdout.trim())
        })
    })
}

const toolVersion = (executable, args) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => (stdout += chunk))
    return new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code) => (code === 0 ? resolve(stdout.trim()) : reject(new Error(`${executable} ${args.join(' ')} failed`))))
    })
}

export const resolveImmutableRevision = async (repo) => {
    const revision = await gitText(repo, ['rev-parse', 'HEAD'])
    if (!/^[a-f0-9]{40}$/.test(revision)) fail(`Repository ${repo} does not resolve to an immutable commit`)
    const status = await gitText(repo, ['status', '--porcelain', '--untracked-files=all'])
    if (status) fail(`Repository ${repo} must be clean for immutable evidence: ${status.split('\n')[0]}`)
    return revision
}

/** Run one command and persist its combined stdout/stderr through the streaming sanitizer. */
export const runEvidenceCommand = (command, logPath, { replacements = [], secrets = [] } = {}) => {
    const child = spawn(command[0], command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] })
    const log = createWriteStream(logPath, { flags: 'wx', mode: 0o600 })
    const sanitizer = createStreamingSanitizer(replacements, secrets)
    let spawnError = null
    let logError = null
    log.on('error', (error) => {
        logError ??= error
        child.kill('SIGTERM')
    })
    child.stdout.pipe(sanitizer, { end: false })
    child.stderr.pipe(sanitizer, { end: false })
    sanitizer.pipe(log)
    return new Promise((resolve) => {
        child.once('error', (error) => {
            spawnError = error
            sanitizer.write(`\n[evidence-runner] ${sanitizeText(error.message, replacements, secrets)}\n`)
        })
        child.once('close', async (code, signal) => {
            const footer = sanitizeText(
                `\n[evidence-runner] exitCode=${code ?? 'null'} signal=${signal ?? 'null'}\n`,
                replacements,
                secrets
            )
            sanitizer.end(footer)
            try {
                await finished(log)
            } catch (error) {
                logError ??= error
            }
            const error = spawnError ?? logError
            resolve({
                exitCode: error ? 1 : code ?? 1,
                error: error ? sanitizeText(error.message, replacements, secrets) : null
            })
        })
    })
}

const sanitizeManifestValue = (value, replacements, secrets) => {
    if (typeof value === 'string') return sanitizeText(value, replacements, secrets)
    if (Array.isArray(value)) return value.map((entry) => sanitizeManifestValue(entry, replacements, secrets))
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [
                key,
                key === 'command' && Array.isArray(entry)
                    ? sanitizeCommandArguments(entry, replacements, secrets)
                    : sanitizeManifestValue(entry, replacements, secrets)
            ])
        )
    }
    return value
}

/** Sanitize every manifest string while preserving command argument boundaries. */
export const sanitizeEvidenceManifest = (manifest, replacements = [], secrets = []) => ({
    ...sanitizeManifestValue(manifest, replacements, secrets),
    command: sanitizeCommandArguments(manifest.command, replacements, secrets)
})

const main = async () => {
    const options = parseArgs(process.argv.slice(2))
    const output = path.resolve(options.output)
    const logPath = `${output}.log`
    await mkdir(path.dirname(output), { recursive: true })
    for (const destination of [output, logPath]) {
        try {
            await lstat(destination)
            fail(`Evidence output already exists: ${destination}`)
        } catch (error) {
            if (error.code !== 'ENOENT') throw error
        }
    }
    const [platformoRevision, mmoommRevision, contractsRevision] = await Promise.all([
        resolveImmutableRevision(options.platformo),
        resolveImmutableRevision(options.mmoomm),
        resolveImmutableRevision(options.contracts)
    ])
    const node = process.versions.node
    const pnpm = await toolVersion('pnpm', ['--version'])
    const startedAt = new Date().toISOString()
    const replacements = [
        [path.resolve(options.platformo), '<platformo-source>'],
        [path.resolve(options.mmoomm), '<mmoomm-source>'],
        [path.resolve(options.contracts), '<contracts-source>'],
        [output, '<output>'],
        [process.cwd(), '<working-directory>']
    ]
    const secrets = sensitiveEnvironmentSecrets()
    const result = await runEvidenceCommand(options.command, logPath, { replacements, secrets })
    const exitCode = result.exitCode
    const finishedAt = new Date().toISOString()
    const ciRunUrl =
        process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
            ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
            : undefined
    await writeMmoommExtractionEvidence(
        output,
        sanitizeEvidenceManifest(
            {
                schemaVersion: 1,
                testId: options.testId,
                requirementIds: options.requirementIds,
                command: options.command,
                platformoRevision,
                mmoommRevision,
                contractsRevision,
                environment: options.environment,
                node,
                pnpm,
                supabaseMode: options.supabaseMode,
                cacheState: options.cacheState,
                startedAt,
                finishedAt,
                exitCode,
                status: exitCode === 0 ? 'passed' : 'failed',
                ...(ciRunUrl ? { ciRunUrl } : {}),
                artifactPaths: [path.basename(logPath)],
                limitations: options.limitations
            },
            replacements,
            secrets
        )
    )
    process.exitCode = exitCode
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    try {
        await main()
    } catch (error) {
        const argv = process.argv.slice(2)
        const replacements = [[process.cwd(), '<working-directory>']]
        for (const flag of ['--platformo', '--mmoomm', '--contracts', '--output']) {
            const index = argv.indexOf(flag)
            if (index >= 0 && argv[index + 1]) replacements.push([path.resolve(argv[index + 1]), `<${flag.slice(2)}>`])
        }
        const message = sanitizeText(error instanceof Error ? error.message : String(error), replacements, sensitiveEnvironmentSecrets())
        console.error(`mmoomm-evidence: ${message}`)
        process.exitCode = 1
    }
}
