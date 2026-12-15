import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Download } from '@playwright/test'

export type RingoAttachmentFixture = {
    fileName: string
    mediaType: 'text/plain'
    bytes: Buffer
    byteSize: number
    sha256: string
}

export type RingoAttachmentDownloadProof = {
    fileName: string
    byteSize: number
    sha256: string
}

export const createRingoAttachmentFixture = (identity: string): RingoAttachmentFixture => {
    const bytes = Buffer.from(`RCP11d attachment integrity proof ${identity}\n`, 'utf8')
    const fileName = `ringo-attachment-${createHash('sha256').update(identity).digest('hex').slice(0, 12)}.txt`

    return {
        fileName,
        mediaType: 'text/plain',
        bytes,
        byteSize: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex')
    }
}

export const saveAndHashRingoAttachmentDownload = async (
    download: Download,
    destination: string
): Promise<RingoAttachmentDownloadProof> => {
    await download.saveAs(destination)
    const bytes = await readFile(destination)

    return {
        fileName: download.suggestedFilename(),
        byteSize: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex')
    }
}
