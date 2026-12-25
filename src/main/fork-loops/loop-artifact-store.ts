import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isENOENT } from '../ipc/filesystem-path-containment'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'

const BLOB_NAME = /^[0-9a-f]{64}$/
const PRIVATE_FILE_MODE = 0o600

export function sha256Of(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Exact copies of files a loop may have to put back, one directory per loop, named by content.
 * A copy that is gone or damaged reads as null, never as an empty file.
 */
export class LoopArtifactStore {
  constructor(private readonly root: () => string) {}

  async save(loopId: string, bytes: Buffer): Promise<string> {
    const sha256 = sha256Of(bytes)
    if ((await this.read(loopId, sha256)) === null) {
      const directory = this.directoryOf(loopId)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const path = join(directory, sha256)
      await writeFileDurable(durableWriteTempPath(path), path, bytes, PRIVATE_FILE_MODE)
    }
    return sha256
  }

  async read(loopId: string, sha256: string): Promise<Buffer | null> {
    if (!BLOB_NAME.test(sha256)) {
      return null
    }
    try {
      const bytes = await readFile(join(this.directoryOf(loopId), sha256))
      return sha256Of(bytes) === sha256 ? bytes : null
    } catch {
      return null
    }
  }

  /** Whether a copy is there, without reading it back; `read` is what proves it is intact. */
  async has(loopId: string, sha256: string): Promise<boolean> {
    return stat(join(this.directoryOf(loopId), sha256)).then(
      (entry) => entry.isFile(),
      () => false
    )
  }

  /** Deletes every copy of `loopId` that `kept` does not name. */
  async keepOnly(loopId: string, kept: ReadonlySet<string>): Promise<void> {
    const directory = this.directoryOf(loopId)
    let names: string[]
    try {
      names = await readdir(directory)
    } catch (error) {
      if (isENOENT(error)) {
        return
      }
      throw error
    }
    for (const name of names) {
      if (!kept.has(name)) {
        await rm(join(directory, name), { force: true })
      }
    }
  }

  private directoryOf(loopId: string): string {
    return join(this.root(), sha256Of(loopId).slice(0, 32))
  }
}
