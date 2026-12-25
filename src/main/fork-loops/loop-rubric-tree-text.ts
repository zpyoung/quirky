import { isLoopFile } from './loop-iteration-evidence'
import type { LoopGitRunner } from './loop-notes-file'

const REGULAR_FILE = /^100(?:644|755) blob ([0-9a-f]+)\t/

/** A text file as a Git tree kept it, under the same rules as one read from the workspace. */
export async function readTreeText(
  runGit: LoopGitRunner,
  tree: string,
  path: string,
  maxBytes: number
): Promise<{ text: string } | { unavailable: string }> {
  if (isLoopFile(path.toLowerCase())) {
    return { unavailable: 'worker_notes' }
  }
  try {
    const { stdout: entry } = await runGit(['ls-tree', '-z', '--full-tree', tree, '--', path])
    if (entry === '') {
      return { unavailable: 'not_found' }
    }
    // a link's blob only names its target, which can lie outside the workspace
    const blob = REGULAR_FILE.exec(entry)?.[1]
    if (blob === undefined) {
      return { unavailable: 'not_a_regular_file' }
    }
    const { stdout: size } = await runGit(['cat-file', '-s', blob])
    if (!(Number(size) <= maxBytes)) {
      return { unavailable: 'too_large' }
    }
    const { stdout: text } = await runGit(['cat-file', 'blob', blob])
    return /[\0\uFFFD]/.test(text) ? { unavailable: 'not_text' } : { text }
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
