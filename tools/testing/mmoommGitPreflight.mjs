/**
 * Validates and returns an immutable lowercase Git commit SHA.
 * @param {unknown} revision Candidate revision value.
 * @param {string} [label='revision'] Label included in validation errors.
 * @returns {string} The validated revision.
 * @throws {Error} If the value is not a full lowercase commit SHA.
 */
export const validateImmutableRevision = (revision, label = 'revision') => {
    if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/u.test(revision)) {
        throw new Error(`${label} must be an immutable 40-character lowercase commit SHA`)
    }
    return revision
}

/**
 * Parses NUL-delimited `git status --porcelain` output into dirty entries.
 * @param {string} porcelain Git porcelain output.
 * @returns {{status: string, path: string}[]} Parsed dirty entries.
 * @throws {Error} If the output contains an invalid or incomplete entry.
 */
export const findDirtyWorktreeEntries = (porcelain) => {
    if (typeof porcelain !== 'string') throw new Error('Git porcelain output must be a string')
    const entries = porcelain.split('\0')
    const dirty = []
    for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]
        if (!entry) continue
        if (entry.length < 4 || !/^[ MADRCU?!]{2} /u.test(entry)) throw new Error('Invalid Git porcelain entry')
        const status = entry.slice(0, 2)
        let file = entry.slice(3)
        if (status.includes('R') || status.includes('C')) {
            const source = entries[index + 1]
            if (!source) throw new Error('Git rename/copy entry is missing its source path')
            file = `${file} <- ${source}`
            index += 1
        }
        dirty.push({ status, path: file })
    }
    return dirty
}

/**
 * Requires a clean Git worktree and returns the parsed dirty entries.
 * @param {string} porcelain Git porcelain output.
 * @param {string} [label='repository'] Repository label included in errors.
 * @returns {{status: string, path: string}[]} An empty array for a clean worktree.
 * @throws {Error} If the worktree contains dirty or untracked files.
 */
export const assertCleanWorktree = (porcelain, label = 'repository') => {
    const dirty = findDirtyWorktreeEntries(porcelain)
    if (dirty.length > 0) {
        throw new Error(`${label} worktree is dirty or has untracked files: ${dirty.map((entry) => entry.path).join(', ')}`)
    }
    return dirty
}
