import type { SourceExcerpt } from '../../shared/behavior-review/source-excerpt'
import { sameTurnTrees, turnTreesOf } from '../../shared/behavior-review/turn-behavior-answer'
import type { AgentSessionTurnSourceParams } from '../../shared/rpc-contract/structured-agent-session-turn-behavior'
import { readTreeSource } from './tree-source'
import type { TurnChangesSource } from './turn-behavior'

/** Lines of one file as it was at the start or the end of a turn, read from the turn's own tree. */
export async function readTurnSource(
  source: Pick<TurnChangesSource, 'changes' | 'directory' | 'expired'>,
  {
    pair,
    side,
    ...lines
  }: Pick<AgentSessionTurnSourceParams, 'pair' | 'side' | 'path' | 'line' | 'endLine'>,
  signal: AbortSignal
): Promise<SourceExcerpt> {
  const body = await source.changes()
  const own = body && turnTreesOf(body)
  if (
    !own ||
    !sameTurnTrees(own, pair) ||
    (body?.review !== undefined && (await source.expired()))
  ) {
    return { ok: false }
  }
  const cwd = await source.directory()
  return cwd === null
    ? { ok: false }
    : readTreeSource(cwd, side === 'before' ? own.fromTree : own.toTree, lines, signal)
}
