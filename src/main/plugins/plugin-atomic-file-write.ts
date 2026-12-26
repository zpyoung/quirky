import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'

export type PluginAtomicWriteOptions = {
  mode?: number
  /** Awaited after the temp file is staged and before the synchronous guard; refusing here never lands. */
  beforeRenameAsync?: () => Promise<void>
  beforeRename?: () => void
}
export async function writePluginFileAtomically(
  target: string,
  contents: string,
  options?: PluginAtomicWriteOptions
): Promise<void> {
  // Unique temp name so concurrent writers in one plugins dir cannot collide.
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { encoding: 'utf8', mode: options?.mode })
    await options?.beforeRenameAsync?.()
    options?.beforeRename?.()
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}
