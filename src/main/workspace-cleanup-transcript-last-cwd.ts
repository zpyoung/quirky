import { open } from 'node:fs/promises'
import { LOCAL_READ_OPEN_FLAGS } from './ipc/filesystem/local-regular-file-read'

const TAIL_BYTES = 512 * 1024
const CWD_FIELD = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/g

/** The last working directory a transcript recorded in its tail, or null when none can be read. */
export async function readTranscriptLastCwd(filePath: string): Promise<string | null> {
  let handle
  try {
    handle = await open(filePath, LOCAL_READ_OPEN_FLAGS)
    const { size } = await handle.stat()
    const length = Math.min(size, TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, size - length)
    let last: string | null = null
    for (const match of buffer.toString('utf8').matchAll(CWD_FIELD)) {
      try {
        const value: unknown = JSON.parse(match[1])
        if (typeof value === 'string' && value.length > 0) {
          last = value
        }
      } catch {
        // a record cut by the tail window is not a cwd
      }
    }
    return last
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
