import { sanitizeText, SENSITIVE_ENV_PATTERN, sensitiveEnvironmentSecrets } from '../testing/redactSensitiveText.mjs'

const sensitiveAssignmentPattern = /(["']?)([A-Za-z_][A-Za-z0-9_-]*)(?:\1)(\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/giu

export function redactLocalSupabaseOutput(value) {
    const sanitized = sanitizeText(String(value ?? ''), [], sensitiveEnvironmentSecrets())
    return sanitized.replace(sensitiveAssignmentPattern, (assignment, quote, name, separator) =>
        SENSITIVE_ENV_PATTERN.test(name) ? `${quote}${name}${quote}${separator}<redacted>` : assignment
    )
}
