const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-?]*[ -/]*[@-~]`, 'gu')

const plainTerminalText = (output) => String(output).replace(ANSI_ESCAPE_PATTERN, '')

/** Validate an exact install or Turbo-task allowance; wildcards and command-wide exceptions are rejected. */
export const validateWarmCacheMissTarget = (value) => {
    const match = /^(?:(environment-[12])\/)?(platformo|mmoomm|contracts)\/(install|[^\s#]+#[^\s/#]+)$/u.exec(value)
    if (!match || value.includes('*')) {
        throw new Error('--allow-warm-cache-miss must name an install or an exact repository/package#task target without wildcards')
    }
    return value
}

/** Parse per-task cache evidence and the aggregate summary from actual Turbo output. */
export const parseTurboLogCache = (output) => {
    const text = plainTerminalText(output)
    const tasks = new Map()
    for (const match of text.matchAll(/(?:^|\s)([^\s]+):\s+cache\s+(hit|miss|bypass(?:ed)?)\b/giu)) {
        const taskId = match[1]
        const status = match[2].toLowerCase() === 'bypass' || match[2].toLowerCase() === 'bypassed' ? 'bypassed' : match[2].toLowerCase()
        const previous = tasks.get(taskId)
        tasks.set(taskId, previous && previous !== status ? 'unknown' : status)
    }
    const counts = { hit: 0, miss: 0, bypassed: 0, unknown: 0 }
    for (const status of tasks.values()) counts[status] += 1
    const summaryMatch = text.match(/Cached:\s*([\d,]+)\/([\d,]+),\s*([\d.]+)%/iu)
    const summary = summaryMatch
        ? {
              cached: Number(summaryMatch[1].replaceAll(',', '')),
              total: Number(summaryMatch[2].replaceAll(',', '')),
              percent: Number(summaryMatch[3])
          }
        : null
    return {
        source: tasks.size > 0 ? 'turbo-log' : 'unavailable',
        ...counts,
        total: tasks.size,
        tasks: [...tasks].map(([taskId, status]) => ({ taskId, status })).sort((left, right) => left.taskId.localeCompare(right.taskId)),
        summary
    }
}

const integerCount = (value) => Number(value.replaceAll(',', ''))

/** Parse pnpm install output; a lockfile-only message is not accepted as proof of package reuse. */
export const parsePnpmInstallCache = (output) => {
    const text = plainTerminalText(output)
    const upToDate = /^\s*Already up to date\s*$/imu.test(text)
    const lockfileUpToDate = /Lockfile is up to date, resolution step is skipped/iu.test(text)
    const progressMatches = [
        ...text.matchAll(/Progress:\s*resolved\s+([\d,]+),\s*reused\s+([\d,]+),\s*downloaded\s+([\d,]+),\s*added\s+([\d,]+)/giu)
    ]
    const progress = progressMatches.at(-1)
    const counters = progress
        ? {
              resolved: integerCount(progress[1]),
              reused: integerCount(progress[2]),
              downloaded: integerCount(progress[3]),
              added: integerCount(progress[4])
          }
        : null
    let status = 'unknown'
    if (upToDate || counters) {
        const reused = counters?.reused ?? 0
        const downloaded = counters?.downloaded ?? 0
        const added = counters?.added ?? 0
        status = (upToDate || reused > 0) && downloaded === 0 && added === 0 ? 'hit' : 'miss'
    }
    return {
        source: upToDate || lockfileUpToDate || counters ? 'pnpm-log' : 'unavailable',
        status,
        upToDate,
        lockfileUpToDate,
        counters
    }
}

const allowanceMatches = (target, environment, allowlist) => {
    const specificTarget = `${environment}/${target}`
    if (allowlist.includes(specificTarget)) return true
    if (allowlist.some((entry) => entry.startsWith(`${environment}/`) && entry.endsWith(`/${target}`))) return false
    return allowlist.includes(target)
}

/** Decide whether one measured phase proved warm reuse, using only explicit, corroborated exceptions. */
export const evaluateWarmCacheReuse = ({
    cacheState,
    id,
    repository,
    environment,
    args,
    observedCache,
    expectedCacheTasks,
    allowlist = []
}) => {
    const notRequired = (status, reason) => ({ required: false, status, reason, allowedMisses: [], failures: [] })
    if (cacheState !== 'warm') return notRequired('not-required', 'Only warm phases require proven cache reuse')
    if (id === 'install') {
        const target = `${repository}/install`
        const allowed = observedCache.status === 'miss' && allowanceMatches(target, environment, allowlist)
        const passed = observedCache.status === 'hit' || allowed
        return {
            required: true,
            status: passed ? 'passed' : 'failed',
            reason: passed
                ? allowed
                    ? 'An explicit warm install cache-miss allowance applied'
                    : 'pnpm reported an up-to-date install or package reuse without downloads/additions'
                : 'pnpm did not prove store/node_modules reuse for the warm install',
            allowedMisses: allowed ? [target] : [],
            failures: passed ? [] : ['warm install cache reuse was not proven']
        }
    }
    if (!args.includes('turbo') || args.includes('--dry=json')) {
        return notRequired('not-applicable', 'This command does not execute a cache-managed Turbo build/test phase')
    }
    const failures = []
    const allowedMisses = []
    const actual = new Map((observedCache.tasks ?? []).map((task) => [task.taskId, task.status]))
    const expected = new Map((expectedCacheTasks ?? []).map((task) => [task.taskId, task.cacheStatus]))
    if (actual.size === 0) failures.push('Turbo output contained no per-task cache results')
    for (const taskId of expected.keys()) {
        if (!actual.has(taskId)) failures.push(`${taskId}: cache result is missing`)
    }
    for (const [taskId, status] of actual) {
        if (expected.size > 0 && !expected.has(taskId)) failures.push(`${taskId}: task was absent from the warm dry-run coverage`)
        if (status === 'hit') continue
        if (status === 'unknown') {
            failures.push(`${taskId}: cache result is unknown or contradictory`)
            continue
        }
        const target = `${repository}/${taskId}`
        const corroboratedBypass = status === 'bypassed' && expected.get(taskId) === 'bypass'
        const allowed = !corroboratedBypass && allowanceMatches(target, environment, allowlist)
        if (corroboratedBypass || allowed) {
            if (allowed) allowedMisses.push(target)
            continue
        }
        failures.push(`${taskId}: expected a cache hit but observed ${status}`)
    }
    return {
        required: true,
        status: failures.length === 0 ? 'passed' : 'failed',
        reason:
            failures.length === 0
                ? 'Turbo output proves hits for every executable task; dry-run bypasses are accepted only when corroborated'
                : 'Turbo output does not prove the expected warm cache reuse',
        allowedMisses,
        failures
    }
}

/** Expand allowances for one environment and return entries that did not match an observed miss. */
export const findUnusedWarmCacheMissAllowances = (allowlist, environment, usedAllowances) =>
    allowlist
        .flatMap((target) => {
            if (target.startsWith(`${environment}/`)) return [target]
            if (/^environment-[12]\//u.test(target)) return []
            return [`${environment}/${target}`]
        })
        .filter((target) => !usedAllowances.has(target))
