// Finds and reads the files Pi's edit tools are about to change. The modules of one chat share it, so
// a file two of them ask about before the same edit is read once.

import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lstat, stat } from 'node:fs/promises'
import { relativePathInsideRoot } from '../../../shared/cross-platform-path'
import { isDefinitiveAbsence } from '../../../shared/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../../ipc/filesystem-path-containment'
import { REVERT_MAX_FILE_BYTES } from '../../native-chat/turn-review/revert/turn-tree-version'
import { realLocation } from '../../native-chat/turn-review/unsaved-text/workspace-real-paths'
import {
  isSameContainedSource,
  readContainedSource,
  readFileSignature,
  sourceDirectoryCheck,
  type ContainedSourceRead
} from '../../plugins/contained-source-file'

/** A file changed this recently can change again without its times showing it. */
const CLOCK_STEP_MS = 100
const UNUSUAL_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g

export type EditedFileLocation =
  | { path: string; real: string }
  /** `path` is where it would be in the workspace; null when it isn't even named there. */
  | { path: string | null; problem: 'outside-workspace' | 'unreadable' }

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false
  )

/** The file a path names. Older Pi builds drop a leading @ and take unusual spaces for plain ones. */
async function namedFile(root: string, given: string): Promise<string> {
  if (given.startsWith('file://')) {
    return fileURLToPath(given)
  }
  const spelled = given === '~' || given.startsWith('~/') ? join(homedir(), given.slice(1)) : given
  const spellings = [spelled, spelled.replace(/^@/, ''), spelled.replace(UNUSUAL_SPACES, ' ')]
  for (const spelling of new Set(spellings)) {
    if (await exists(resolve(root, spelling))) {
      return resolve(root, spelling)
    }
  }
  return resolve(root, spelled.replace(/^@/, ''))
}

/** Where an edited file really is, following every link and with the letter case the disk keeps. */
export async function locateEditedFile(root: string, given: string): Promise<EditedFileLocation> {
  const named = await namedFile(root, given)
  const inside = relativePathInsideRoot(root, named) || null
  const real = await realLocation(named)
  if (real === null) {
    return { path: inside, problem: 'unreadable' }
  }
  if (real === root || !isDescendantOrEqualExact(real, root)) {
    return { path: inside, problem: 'outside-workspace' }
  }
  return { path: relative(root, real), real }
}

/** Whether the named file can have changed since then. One that isn't there holds no change. */
export async function mayHaveChangedSince(
  root: string,
  given: string,
  sinceMs: number
): Promise<boolean> {
  try {
    const { ctimeMs } = await stat(await namedFile(root, given))
    return ctimeMs >= sinceMs - CLOCK_STEP_MS
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

export class EditedFileReads {
  private latest: { path: string; startedAt: number; read: ContainedSourceRead } | null = null

  /** What the file holds now. */
  async read(root: string, path: string, signal: AbortSignal): Promise<ContainedSourceRead> {
    const at = join(root, path)
    if (this.latest?.path === at) {
      const { read, startedAt } = this.latest
      if (
        read.kind === 'file' &&
        readFileSignature(read.signature).changedAtMs < startedAt - CLOCK_STEP_MS &&
        (await isSameContainedSource(root, path, read.signature, sourceDirectoryCheck(root)))
      ) {
        return read
      }
    }
    const startedAt = Date.now()
    const read = await readContainedSource(
      root,
      path,
      sourceDirectoryCheck(root),
      signal,
      REVERT_MAX_FILE_BYTES
    )
    this.latest = { path: at, startedAt, read }
    return read
  }

  /** Lets go of the contents kept for another module. */
  clear(): void {
    this.latest = null
  }
}
