import {
  SOURCE_EXCERPT_MAX_LINES,
  type SourceExcerpt
} from '../../shared/behavior-review/source-excerpt'
import { findGitTreeEntry, readGitBlobs } from '../plugins/source-git-objects'
import { sourcePathExclusion } from '../plugins/source-path-exclusion'

const MAX_SOURCE_BYTES = 2 * 1024 * 1024
const MAX_EXCERPT_CHARACTERS = 64 * 1024
/** A regular file, not a link to one: a link's own text isn't the source it stands for. */
const REGULAR_FILE = /^100(?:644|755)$/

export type SourceLines = { path: string; line: number; endLine: number }

/** Lines of one file as a tree holds it, by a path from `cwd`. It reads only what is stored here. */
export async function readTreeSource(
  cwd: string,
  tree: string,
  { path, line, endLine }: SourceLines,
  signal: AbortSignal
): Promise<SourceExcerpt> {
  if (sourcePathExclusion(path) === 'secret') {
    return { ok: false }
  }
  try {
    const file = await findGitTreeEntry(cwd, tree, path, signal)
    if (!file || !REGULAR_FILE.test(file.mode) || file.bytes > MAX_SOURCE_BYTES) {
      return { ok: false }
    }
    const [blobs] = await Array.fromAsync(readGitBlobs(cwd, [file], signal))
    const text = blobs?.get(file.oid)?.toString('utf8')
    if (text === undefined) {
      return { ok: false }
    }
    const all = text.split('\n')
    const lines = all.slice(line - 1, Math.min(endLine, line - 1 + SOURCE_EXCERPT_MAX_LINES))
    if (
      lines.length === 0 ||
      text.includes('\0') ||
      lines.reduce((total, one) => total + one.length, 0) > MAX_EXCERPT_CHARACTERS
    ) {
      return { ok: false }
    }
    return { ok: true, firstLine: line, lines: lines.map((one) => one.replace(/\r$/, '')) }
  } catch {
    return { ok: false }
  }
}
