import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const SOUL_FILE = 'SOUL.md'

/** The SOUL.md in a Mercury profile's data folder, or null when there is none. */
export async function readMercurySoul(dataDir: string): Promise<string | null> {
  try {
    return await readFile(join(dataDir, SOUL_FILE), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function writeMercurySoul(dataDir: string, text: string): Promise<void> {
  const path = join(dataDir, SOUL_FILE)
  const temporary = `${path}.${randomUUID()}`
  await writeFile(temporary, text, { mode: 0o600 })
  await rename(temporary, path)
}
