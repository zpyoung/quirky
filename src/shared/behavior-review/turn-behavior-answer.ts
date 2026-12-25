import type { AgentJournalTurnChangesItem } from '../agent-session-journal-v1-items'
import type {
  AgentSessionTurnBehaviorResult,
  TurnTrees
} from '../rpc-contract/structured-agent-session-turn-behavior'
import type { BehaviorReviewState } from './behavior-review'

/** The snapshots a turn's changes lie between; null without Git. A host and its clients must agree. */
export function turnTreesOf({
  source,
  fromTree,
  toTree
}: Pick<AgentJournalTurnChangesItem, 'source' | 'fromTree' | 'toTree'>): TurnTrees | null {
  return source === 'git-tree' && fromTree && toTree ? { fromTree, toTree } : null
}

export function sameTurnTrees(left: TurnTrees | null, right: TurnTrees | null): boolean {
  return left?.fromTree === right?.fromTree && left?.toTree === right?.toTree
}

/** What a reply says about the turn on screen, or null when it is about another turn or snapshots. */
export function turnBehaviorAnswer(
  shown: { turnId: string; pair: TurnTrees | null },
  { turnId, pair, behavior }: AgentSessionTurnBehaviorResult
): BehaviorReviewState | null {
  return turnId === shown.turnId && sameTurnTrees(pair, shown.pair) ? behavior : null
}
