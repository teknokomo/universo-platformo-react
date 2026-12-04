import { StringDecoder } from 'node:string_decoder'
import { Transform } from 'node:stream'

/** Identify environment names whose non-empty values must never appear in evidence. */
export const SENSITIVE_ENV_PATTERN =
    /(?:token|secret|password|passwd|passphrase|credential|private[_-]?key|authorization|cookie|session|api[_-]?key|(?:^|[_-])key(?:$|[_-])|(?:database|db)[_-]?url)/iu

/** Soft streaming buffer threshold used to find a safe flush boundary. */
export const MAX_STREAMING_BUFFER_CHARS = 64 * 1024
/** Hard bound for a newline-free pending line before conservative whole-line redaction. */
export const MAX_STREAMING_LINE_CHARS = 1024 * 1024

const ASSIGNMENT_NAME =
    '(?:authorization|proxy[_-]?authorization|password|passwd|passphrase|pwd|token|secret|client[_-]?secret|api[_-]?key|private[_-]?key|service[_-]?role[_-]?key|anon[_-]?key|access[_-]?key|credential|cookie|session|key)'
const FLAG_NAME =
    '(?:authorization|proxy-authorization|password|passwd|passphrase|pwd|token|secret|client-secret|api-key|private-key|service-role-key|anon-key|access-key|credential|cookie|session|key)'
const QUOTED_OR_BARE_VALUE = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;"'}\]]+)`
const ASSIGNMENT_KEY = String.raw`("?${ASSIGNMENT_NAME}"?|'?${ASSIGNMENT_NAME}'?)`

const assignmentPattern = new RegExp(String.raw`(?<![\w-])${ASSIGNMENT_KEY}(\s*[:=]\s*)${QUOTED_OR_BARE_VALUE}`, 'giu')
const flagPattern = new RegExp(String.raw`(--?${FLAG_NAME})(\s*(?:=|\s)\s*)${QUOTED_OR_BARE_VALUE}`, 'giu')
const assignmentPrefixPattern = new RegExp(String.raw`(?<![\w-])${ASSIGNMENT_KEY}(\s*[:=]\s*)`, 'giu')
const flagPrefixPattern = new RegExp(String.raw`(--?${FLAG_NAME})(\s*(?:=|\s)\s*)`, 'giu')
const credentialUrlPattern = /((?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/)[^/@\s]+@/giu
const jwtPattern = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu
const emailPattern = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu
const absolutePathPattern = /(?:[A-Za-z]:\\|(?<![:/>A-Za-z0-9._%-])\/(?!\/))[^\s"']+/gu
const REDACTION_PATTERNS = [assignmentPattern, flagPattern, credentialUrlPattern, jwtPattern, emailPattern, absolutePathPattern]
const PREFIX_PATTERNS = [assignmentPrefixPattern, flagPrefixPattern]

const isSensitiveFlag = (argument) => {
    const match = /^--?([^=\s]+)(?:=|$)/u.exec(argument)
    return match ? SENSITIVE_ENV_PATTERN.test(match[1]) : false
}

/** Collect unique sensitive environment values, including short credentials. */
export const sensitiveEnvironmentSecrets = (environment = process.env) => [
    ...new Set(
        Object.entries(environment)
            .filter(([key, value]) => SENSITIVE_ENV_PATTERN.test(key) && value.length > 0)
            .map(([, value]) => value)
    )
]

/** Redact known paths/secrets and common credential, JWT, email and absolute-path patterns. */
export const sanitizeText = (text, replacements = [], secrets = []) => {
    let sanitized = String(text)
    const orderedReplacements = [...replacements].filter(([value]) => value).sort(([left], [right]) => right.length - left.length)
    for (const [value, label] of orderedReplacements) sanitized = sanitized.split(value).join(label)
    for (const secret of [...new Set(secrets)].filter(Boolean).sort((left, right) => right.length - left.length)) {
        sanitized = sanitized.split(secret).join('<redacted>')
    }
    return sanitized
        .replace(assignmentPattern, '$1$2<redacted>')
        .replace(flagPattern, '$1$2<redacted>')
        .replace(credentialUrlPattern, '$1<redacted>@')
        .replace(jwtPattern, '<redacted-jwt>')
        .replace(emailPattern, '<redacted-email>')
        .replace(absolutePathPattern, '<absolute-path>')
}

/** Sanitize argv without losing argument boundaries, including values following sensitive flags. */
export const sanitizeCommandArguments = (command, replacements = [], secrets = []) => {
    const sanitized = command.map((argument) => sanitizeText(argument, replacements, secrets))
    for (let index = 0; index < sanitized.length - 1; index += 1) {
        if (isSensitiveFlag(command[index])) sanitized[index + 1] = '<redacted>'
    }
    return sanitized
}

/** Preserve the legacy comma-joined command representation in performance and rollback reports. */
export const sanitizeCommandText = (command, replacements = [], secrets = []) =>
    sanitizeCommandArguments(command, replacements, secrets).join(',')

const matches = (text, pattern) => {
    pattern.lastIndex = 0
    return text.matchAll(pattern)
}

const findLiteralSafeCut = (text, cut, value) => {
    let safeCut = cut
    let index = text.indexOf(value)
    while (index !== -1 && index < safeCut) {
        if (index + value.length > safeCut) safeCut = index
        index = text.indexOf(value, index + 1)
    }
    const maxPrefix = Math.min(value.length - 1, safeCut)
    for (let length = maxPrefix; length > 0; length -= 1) {
        if (text.endsWith(value.slice(0, length), safeCut)) return safeCut - length
    }
    return safeCut
}

const findSafeCut = (text, proposedCut, literals) => {
    let cut = proposedCut
    while (cut > 0) {
        let nextCut = cut
        for (const value of literals) nextCut = findLiteralSafeCut(text, nextCut, value)
        for (const pattern of PREFIX_PATTERNS) {
            for (const match of matches(text, pattern)) {
                if (match.index < nextCut && match.index + match[0].length >= nextCut) nextCut = match.index
            }
        }
        for (const pattern of REDACTION_PATTERNS) {
            for (const match of matches(text, pattern)) {
                if (match.index < nextCut && match.index + match[0].length > nextCut) nextCut = match.index
            }
        }
        if (nextCut === cut) return cut
        cut = nextCut
    }
    return 0
}

const findWhitespaceCut = (text) => {
    const limit = Math.min(MAX_STREAMING_BUFFER_CHARS, text.length)
    let quote = null
    let escaped = false
    let cut = 0
    for (let index = 0; index < limit; index += 1) {
        const character = text[index]
        if (escaped) {
            escaped = false
            continue
        }
        if (character === '\\') {
            escaped = true
            continue
        }
        if (quote) {
            if (character === quote) quote = null
            continue
        }
        if (character === '"' || character === "'") {
            quote = character
            continue
        }
        if (/\s/u.test(character)) cut = index + 1
    }
    return cut
}

/** Create a UTF-8-safe incremental redactor with bounded pending memory and split-secret carry. */
export const createStreamingRedactor = (replacements = [], secrets = []) => {
    const decoder = new StringDecoder('utf8')
    const literals = [...new Set([...replacements.map(([value]) => value), ...secrets].filter(Boolean))].sort(
        (left, right) => right.length - left.length
    )
    let pending = ''
    let discardingLongLine = false

    const drain = () => {
        const output = []
        while (pending.length > 0) {
            const newline = pending.indexOf('\n')
            if (newline !== -1) {
                const cut = findSafeCut(pending, newline + 1, literals)
                if (cut > 0) {
                    output.push(sanitizeText(pending.slice(0, cut), replacements, secrets))
                    pending = pending.slice(cut)
                    continue
                }
                if (pending.length <= MAX_STREAMING_LINE_CHARS) break
                output.push('<redacted-long-line>\n')
                pending = pending.slice(newline + 1)
                continue
            }
            if (pending.length <= MAX_STREAMING_BUFFER_CHARS) break
            if (pending.length > MAX_STREAMING_LINE_CHARS) {
                output.push('<redacted-long-line>')
                pending = ''
                discardingLongLine = true
                break
            }
            const cut = findSafeCut(pending, findWhitespaceCut(pending), literals)
            if (cut === 0) break
            output.push(sanitizeText(pending.slice(0, cut), replacements, secrets))
            pending = pending.slice(cut)
        }
        return output
    }

    return {
        write(chunk) {
            let text = decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
            const output = []
            if (discardingLongLine) {
                const newline = text.indexOf('\n')
                if (newline === -1) return ''
                output.push('\n')
                discardingLongLine = false
                text = text.slice(newline + 1)
            }
            for (let offset = 0; offset < text.length; offset += MAX_STREAMING_BUFFER_CHARS) {
                pending += text.slice(offset, offset + MAX_STREAMING_BUFFER_CHARS)
                for (const part of drain()) output.push(part)
            }
            return output.join('')
        },
        finish() {
            if (discardingLongLine) return ''
            return sanitizeText(`${pending}${decoder.end()}`, replacements, secrets)
        }
    }
}

/** Create a Node stream transform that applies incremental sensitive-text redaction. */
export const createStreamingSanitizer = (replacements = [], secrets = []) => {
    const redactor = createStreamingRedactor(replacements, secrets)
    return new Transform({
        transform(chunk, encoding, callback) {
            callback(null, redactor.write(chunk))
        },
        flush(callback) {
            callback(null, redactor.finish())
        }
    })
}
