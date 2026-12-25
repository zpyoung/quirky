import {
  SOURCE_EXCERPT_MAX_LINES,
  type SourceExcerpt
} from '../../shared/behavior-review/source-excerpt'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { gitOptionalLocksDisabledEnv, offlineGitEnv } from '../git/command-runner/git-process-env'
import { sourcePathExclusion } from '../plugins/source-path-exclusion'

const MAX_SOURCE_BYTES = 2 * 1024 * 1024
const MAX_EXCERPT_CHARACTERS = 64 * 1024
/** A regular file, not a link to one: a link's own text isn't the source it stands for. */
const REGULAR_FILE = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t/

export type SourceLines = { path: string; line: number; endLine: number }

/** Lines of one file as a tree holds it, by a path from `cwd`. It reads only what is stored here. */
export async function readTreeSource(
  cwd: string,
  tree: string,
  { path, line, endLine }: SourceLines
): Promise<SourceExcerpt> {
  if (sourcePathExclusion(path) === 'secret') {
    return { ok: false }
  }
  const env = offlineGitEnv(gitOptionalLocksDisabledEnv())
  try {
    const listed = await gitExecFileAsync(['ls-tree', '-l', '-z', tree, '--', path], { cwd, env })
    const [, blob, size] = REGULAR_FILE.exec(listed.stdout) ?? []
    // A folder's name with a slash would list the files in it.
    if (
      !listed.stdout.endsWith(`\t${path}\0`) ||
      blob === undefined ||
      Number(size) > MAX_SOURCE_BYTES
    ) {
      return { ok: false }
    }
    const { stdout } = await gitExecFileAsync(['cat-file', 'blob', blob], {
      cwd,
      env,
      maxBuffer: MAX_SOURCE_BYTES + 1
    })
    const all = stdout.split('\n')
    const lines = all.slice(line - 1, Math.min(endLine, line - 1 + SOURCE_EXCERPT_MAX_LINES))
    if (
      lines.length === 0 ||
      stdout.includes('\0') ||
      lines.reduce((total, text) => total + text.length, 0) > MAX_EXCERPT_CHARACTERS
    ) {
      return { ok: false }
    }
    return { ok: true, firstLine: line, lines: lines.map((text) => text.replace(/\r$/, '')) }
  } catch {
    return { ok: false }
  }
}
