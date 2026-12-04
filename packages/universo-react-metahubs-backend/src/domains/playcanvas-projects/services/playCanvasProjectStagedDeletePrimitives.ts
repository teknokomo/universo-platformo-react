import fs from 'fs/promises'

export async function syncDirectory(directoryPath: string): Promise<void> {
    const handle = await fs.open(directoryPath, 'r')
    try {
        await handle.sync()
    } finally {
        await handle.close()
    }
}
