import { isLoopFile } from './loop-iteration-evidence'
import type { LoopGitRunner, LoopWorkspaceTarget } from './loop-notes-file'

const REGULAR_FILE = /^100(?:644|755) blob ([0-9a-f]+)\t/

/** The blob of a file as a Git tree kept it, under the same rules as one read from the workspace. */
async function findBlob(
  runGit: LoopGitRunner,
  tree: string,
  path: string,
  maxBytes: number
): Promise<{ blob: string } | { unavailable: string }> {
  if (isLoopFile(path.toLowerCase())) {
    return { unavailable: 'worker_notes' }
  }
  // a workspace can be a folder inside the repository, so the path isn't one from the tree's root
  const { stdout: entry } = await runGit(['ls-tree', '-z', tree, '--', path])
  if (entry === '') {
    return { unavailable: 'not_found' }
  }
  // a link's blob only names its target, which can lie outside the workspace
  const blob = REGULAR_FILE.exec(entry)?.[1]
  if (blob === undefined) {
    return { unavailable: 'not_a_regular_file' }
  }
  const { stdout: size } = await runGit(['cat-file', '-s', blob])
  return Number(size) <= maxBytes ? { blob } : { unavailable: 'too_large' }
}

export async function readTreeText(
  runGit: LoopGitRunner,
  tree: string,
  path: string,
  maxBytes: number
): Promise<{ text: string } | { unavailable: string }> {
  try {
    const found = await findBlob(runGit, tree, path, maxBytes)
    if ('unavailable' in found) {
      return found
    }
    const { stdout: text } = await runGit(['cat-file', 'blob', found.blob])
    return /[\0\uFFFD]/.test(text) ? { unavailable: 'not_text' } : { text }
  } catch {
    return { unavailable: 'unreadable' }
  }
}

export async function readTreeBytes(
  { runGit, runGitBytes }: Pick<LoopWorkspaceTarget, 'runGit' | 'runGitBytes'>,
  tree: string,
  path: string,
  maxBytes: number
): Promise<{ bytes: Buffer } | { unavailable: string }> {
  if (!runGit || !runGitBytes) {
    return { unavailable: 'unreadable' }
  }
  try {
    const found = await findBlob(runGit, tree, path, maxBytes)
    return 'unavailable' in found
      ? found
      : { bytes: await runGitBytes(['cat-file', 'blob', found.blob]) }
  } catch {
    return { unavailable: 'unreadable' }
  }
}

/** Whether Git still has `tree`, which nothing but the loop refers to. */
export async function isTreeKept(runGit: LoopGitRunner, tree: string): Promise<boolean> {
  try {
    await runGit(['cat-file', '-e', `${tree}^{tree}`])
    return true
  } catch {
    return false
  }
}
