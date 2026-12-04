import path from 'node:path'

const SHELL_EXECUTABLES = new Set([
    'sh',
    'bash',
    'dash',
    'zsh',
    'fish',
    'cmd',
    'cmd.exe',
    'powershell',
    'powershell.exe',
    'pwsh',
    'pwsh.exe'
])

const executableName = (value) =>
    path
        .basename(value)
        .toLowerCase()
        .replace(/\.exe$/u, '')

/** Shared fail-closed parser for structured `--integration-command` arguments. */
export const parseIntegrationCommandArguments = (value) => {
    let parsed
    try {
        parsed = JSON.parse(value)
    } catch {
        throw new Error('--integration-command must be a JSON array of executable arguments')
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error('--integration-command must be a non-empty JSON array')
    }
    if (parsed.some((argument) => typeof argument !== 'string' || argument.trim() === '' || argument.includes('\0'))) {
        throw new Error('--integration-command arguments must be non-empty strings without NUL bytes')
    }
    if (parsed.some((argument) => SHELL_EXECUTABLES.has(executableName(argument)))) {
        throw new Error('--integration-command must invoke the test executable directly, not a shell')
    }
    return [...parsed]
}
