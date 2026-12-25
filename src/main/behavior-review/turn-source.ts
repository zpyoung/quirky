import type { SourceExcerpt } from '../../shared/behavior-review/source-excerpt'
import type { AgentSessionTurnSourceParams } from '../../shared/rpc-contract/structured-agent-session-turn-behavior'
import { readTreeSource } from './tree-source'
import { turnTreesOf, type TurnChangesSource } from './turn-behavior'

/** Lines of one file as it was at the start or the end of a turn, read from the turn's own tree. */
export async function readTurnSource(
  source: Pick<TurnChangesSource, 'changes' | 'directory' | 'expired'>,
  {
    pair,
    side,
    ...lines
  }: Pick<AgentSessionTurnSourceParams, 'pair' | 'side' | 'path' | 'line' | 'endLine'>
): Promise<SourceExcerpt> {
  const body = await source.changes()
  const own = body && turnTreesOf(body)
  if (
    own?.fromTree !== pair.fromTree ||
    own.toTree !== pair.toTree ||
    (body?.review !== undefined && (await source.expired()))
  ) {
    return { ok: false }
  }
  const cwd = await source.directory()
  return cwd === null
    ? { ok: false }
    : readTreeSource(cwd, side === 'before' ? own.fromTree : own.toTree, lines)
}
