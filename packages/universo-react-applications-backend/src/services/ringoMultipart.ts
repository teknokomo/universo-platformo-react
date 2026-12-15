import { createHash } from 'node:crypto'
import Busboy from 'busboy'
import type { Request } from 'express'
import type { Readable } from 'node:stream'
import { replaceAsciiControlCharacters } from '../utils/asciiControlCharacters'

export const MAX_RINGO_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const MAX_RINGO_ATTACHMENT_NAME_LENGTH = 180

export const RINGO_ATTACHMENT_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/plain'] as const
export type RingoAttachmentMediaType = (typeof RINGO_ATTACHMENT_MEDIA_TYPES)[number]

export interface RingoAttachmentUpload {
    fileName: string
    mediaType: RingoAttachmentMediaType
    content: Buffer
    sha256: string
}

export interface RingoMultipartMessage {
    content: string
    attachment?: RingoAttachmentUpload
}

export class RingoMultipartRequestError extends Error {
    constructor(readonly code: 'RINGO_INVALID_UPLOAD' | 'RINGO_ATTACHMENT_TOO_LARGE', message: string) {
        super(message)
        this.name = 'RingoMultipartRequestError'
    }
}

const sanitizeFileName = (value: string): string => {
    const leafName = value.replace(/\\/gu, '/').split('/').pop() ?? ''
    const safeName = [...replaceAsciiControlCharacters(leafName, '').trim()].slice(0, MAX_RINGO_ATTACHMENT_NAME_LENGTH).join('')
    return safeName || 'attachment'
}

const detectMediaType = (content: Buffer): RingoAttachmentMediaType | null => {
    if (content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff) return 'image/jpeg'
    if (content.length >= 8 && content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        return 'image/png'
    }
    if (content.length >= 12 && content.toString('ascii', 0, 4) === 'RIFF' && content.toString('ascii', 8, 12) === 'WEBP') {
        return 'image/webp'
    }
    if (content.length >= 5 && content.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf'

    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(content)
        if (
            [...text].every((character) => {
                const codePoint = character.codePointAt(0) ?? 0
                return codePoint === 9 || codePoint === 10 || codePoint === 13 || codePoint >= 32
            })
        ) {
            return 'text/plain'
        }
    } catch {
        return null
    }

    return null
}

const toUpload = (fileName: string, content: Buffer): RingoAttachmentUpload => {
    const mediaType = detectMediaType(content)
    if (!mediaType) throw new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Attachment content type is not supported')

    return {
        fileName: sanitizeFileName(fileName),
        mediaType,
        content,
        sha256: createHash('sha256').update(content).digest('hex')
    }
}

/** Parses one bounded multipart message while consuming every file stream, including rejected parts. */
export async function parseRingoMultipartMessage(request: Pick<Request, 'headers'> & Readable): Promise<RingoMultipartMessage> {
    const contentType = request.headers['content-type']
    if (typeof contentType !== 'string' || !/^multipart\/form-data\s*;/iu.test(contentType)) {
        throw new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Expected a multipart Ringo message request')
    }

    return new Promise((resolve, reject) => {
        let settled = false
        let content: string | null = null
        let fileName = ''
        let fileChunks: Buffer[] = []
        let attachment: RingoAttachmentUpload | undefined
        let error: Error | null = null

        const finish = (result?: RingoMultipartMessage): void => {
            if (settled) return
            settled = true
            if (error) {
                reject(error)
                return
            }
            if (content === null || content.trim().length === 0 || content.length > 20000) {
                reject(
                    new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Message content must contain 1 to 20000 non-blank characters')
                )
                return
            }
            resolve(result ?? { content, ...(attachment ? { attachment } : {}) })
        }

        let parser: ReturnType<typeof Busboy>
        try {
            parser = Busboy({
                headers: request.headers,
                limits: {
                    fileSize: MAX_RINGO_ATTACHMENT_BYTES,
                    files: 1,
                    fields: 1,
                    parts: 3,
                    fieldNameSize: 32,
                    fieldSize: 20000,
                    headerPairs: 32
                }
            })
        } catch {
            reject(new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Invalid multipart message request'))
            return
        }

        parser.on('field', (name, value, info) => {
            if (name !== 'content' || content !== null || info.nameTruncated || info.valueTruncated) {
                error = new RingoMultipartRequestError(
                    'RINGO_INVALID_UPLOAD',
                    'Multipart message contains an unsupported or oversized field'
                )
                return
            }
            content = value
        })

        parser.on('file', (name, stream, info) => {
            if (name !== 'attachment' || attachment || fileChunks.length > 0) {
                error = new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Multipart message may contain one attachment')
                stream.resume()
                return
            }
            fileName = info.filename
            stream.on('limit', () => {
                error = new RingoMultipartRequestError('RINGO_ATTACHMENT_TOO_LARGE', 'Attachment exceeds the 5 MiB limit')
                fileChunks = []
            })
            stream.on('data', (chunk: Buffer | string) => {
                if (!error) fileChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
            })
            stream.on('end', () => {
                if (error) return
                const bytes = Buffer.concat(fileChunks)
                if (bytes.length === 0) {
                    error = new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Attachment must not be empty')
                    return
                }
                try {
                    attachment = toUpload(fileName, bytes)
                } catch (caught) {
                    error = caught instanceof Error ? caught : new Error('Invalid attachment')
                }
                fileChunks = []
            })
        })

        parser.on('fieldsLimit', () => {
            error = new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Multipart message contains too many fields')
        })
        parser.on('filesLimit', () => {
            error = new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Multipart message may contain one attachment')
        })
        parser.on('partsLimit', () => {
            error = new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Multipart message contains too many parts')
        })
        parser.on('error', (caught: Error) => {
            error = new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', caught.message)
            finish()
        })
        parser.on('close', () => finish())
        request.on('aborted', () => {
            error = new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', 'Multipart message upload was interrupted')
            finish()
        })
        request.on('error', (caught: Error) => {
            error = new RingoMultipartRequestError('RINGO_INVALID_UPLOAD', caught.message)
            finish()
        })
        request.pipe(parser)
    })
}
