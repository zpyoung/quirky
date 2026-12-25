import { gitExecFileAsync } from '../git/runner'
import { digestWorkingFiles } from './working-file-digest'

const MAX_UNTRACKED_FILES = 10_000
const MAX_UNTRACKED_BYTES = 256 * 1024 * 1024

export async function listUntrackedPaths(cwd: string, timeout: number): Promise<string[]> {
  const listed = await gitExecFileAsync(['ls-files', '--others', '--exclude-standard', '-z'], {
    cwd,
    timeout
  })
  return listed.stdout.split('\0').filter(Boolean)
}

/** Digests untracked, non-ignored content; null when it is too large or unreadable to compare. */
export async function untrackedContentDigest(cwd: string, timeout: number): Promise<string | null> {
  const paths = await listUntrackedPaths(cwd, timeout)
  return paths.length > MAX_UNTRACKED_FILES
    ? null
    : (await digestWorkingFiles(cwd, paths, MAX_UNTRACKED_BYTES)).digest
}
