import { open } from 'node:fs/promises'
import { assertLocalTerminalArtifactPathStillCanonical } from './local-artifact-read'
import {
  LOCAL_READ_OPEN_FLAGS,
  NOT_A_REGULAR_FILE_MESSAGE
} from '../../../ipc/filesystem/local-regular-file-read'
import { localTerminalArtifactContentIntegrity } from './artifact-integrity'
import type { RuntimeFileStatLike, TerminalFileGrant } from './file-grants'

/** Stat and content digest come from one handle to retain the existing swap protection. */
export async function statLocalTerminalArtifact(absolutePath: string): Promise<
  Pick<TerminalFileGrant, 'contentDigest' | 'contentBlocks'> & {
    stats: RuntimeFileStatLike & { isDirectory: () => boolean }
  }
> {
  await assertLocalTerminalArtifactPathStillCanonical(absolutePath)
  const handle = await open(absolutePath, LOCAL_READ_OPEN_FLAGS)
  try {
    const stats = await handle.stat()
    if (!stats.isDirectory() && !stats.isFile()) {
      throw new Error(NOT_A_REGULAR_FILE_MESSAGE)
    }
    const integrity = stats.isDirectory()
      ? { contentDigest: null }
      : await localTerminalArtifactContentIntegrity(handle, stats.size)
    return { stats, ...integrity }
  } finally {
    await handle.close()
  }
}
