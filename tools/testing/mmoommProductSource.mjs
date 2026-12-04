import { appendFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SOURCE_CONFIG_PATH = fileURLToPath(new URL('../config/mmoomm-product-source.json', import.meta.url))
const REQUIRED_REPOSITORY = 'teknokomo/universo-mmoomm-playcanvas'

export const parseMmoommProductSource = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('The MMOOMM product source configuration must be an object.')
    }

    const repository = value.repository
    const revision = value.revision
    if (repository !== REQUIRED_REPOSITORY) {
        throw new Error(`The MMOOMM product repository must be ${REQUIRED_REPOSITORY}.`)
    }
    if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/iu.test(revision) || /^0{40}$/u.test(revision)) {
        throw new Error('The MMOOMM product revision must be an exact, non-zero 40-character Git SHA.')
    }

    return { repository, revision: revision.toLowerCase() }
}

export const readMmoommProductSource = () => parseMmoommProductSource(JSON.parse(readFileSync(SOURCE_CONFIG_PATH, 'utf8')))

export const writeMmoommProductSourceOutput = (source) => {
    const output = `repository=${source.repository}\nsha=${source.revision}\n`
    if (process.env.GITHUB_OUTPUT) {
        appendFileSync(process.env.GITHUB_OUTPUT, output)
    } else {
        process.stdout.write(output)
    }
}
