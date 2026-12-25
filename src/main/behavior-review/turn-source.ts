import {
  TURN_SOURCE_MAX_LINES,
  type AgentSessionTurnSourceParams,
  type AgentSessionTurnSourceResult
} from '../../shared/rpc-contract/structured-agent-session-turn-behavior'
import { gitExecFileAsync } from '../git/runner'
import { sourcePathExclusion } from '../plugins/source-path-exclusion'
import { turnTreesOf, type TurnChangesSource } from './turn-behavior'

const MAX_SOURCE_BYTES = 2 * 1024 * 1024
const MAX_EXCERPT_CHARACTERS = 64 * 1024
/** A regular file, not a link to one: a link's own text isn't the source it stands for. */
const REGULAR_FILE = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t/

/** Lines of one file as it was at the start or the end of a turn, read from the turn's own tree. */
export async function readTurnSource(
  source: Pick<TurnChangesSource, 'changes' | 'directory' | 'expired'>,
  {
    pair,
    side,
    path,
    line,
    endLine
  }: Pick<AgentSessionTurnSourceParams, 'pair' | 'side' | 'path' | 'line' | 'endLine'>
): Promise<AgentSessionTurnSourceResult> {
  const body = await source.changes()
  const own = body && turnTreesOf(body)
  if (
    own?.fromTree !== pair.fromTree ||
    own.toTree !== pair.toTree ||
    sourcePathExclusion(path) === 'secret' ||
    (body?.review !== undefined && (await source.expired()))
  ) {
    return { ok: false }
  }
  const cwd = await source.directory()
  if (cwd === null) {
    return { ok: false }
  }
  try {
    const tree = side === 'before' ? own.fromTree : own.toTree
    const listed = await gitExecFileAsync(['ls-tree', '-l', '-z', tree, '--', path], { cwd })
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
      maxBuffer: MAX_SOURCE_BYTES + 1
    })
    const all = stdout.split('\n')
    const lines = all.slice(line - 1, Math.min(endLine, line - 1 + TURN_SOURCE_MAX_LINES))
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
