// What a reviewed turn's end changes about its card: the tree it is compared from, and its
// `review` member.

import type { AgentJournalItemBody } from '../../../../shared/agent-session-journal-types'
import type {
  TurnChangesReview,
  TurnChangesViewOnlyReason
} from '../../../../shared/turn-changes-review'
import { turnRanCommand } from '../../agent-session-timeline/turn-changes-attribution'
import type { ReviewedTurnEnd, TurnReviewRecorder } from './turn-review-recorder'
import type { TurnToRetain } from './turn-tree-retention'

/** The workspace as a turn found it, or why its card has no tree to compare from. */
export type TurnBefore =
  | { kind: 'tree'; directory: string; tree: string; head?: string }
  | { kind: 'plain-folder'; directory: string }
  | { kind: 'failed'; directory?: string; reason: string }
  | { kind: 'none' }

/** The send's own tree when the turn may be reverted to it, else the one taken as it opened. */
export function comparedFrom(opened: TurnBefore, ended: ReviewedTurnEnd | undefined): TurnBefore {
  const start = ended?.start
  return start && opened.kind !== 'none' && opened.directory !== undefined
    ? { kind: 'tree', directory: opened.directory, ...start }
    : opened
}

export function turnChangesReviewOf(
  ended: ReviewedTurnEnd,
  viewOnly: TurnChangesViewOnlyReason | undefined,
  items: readonly AgentJournalItemBody[]
): TurnChangesReview {
  return {
    ...(viewOnly ? { viewOnly } : {}),
    commandRan: turnRanCommand(items),
    otherWriters: ended.otherWriters,
    reverted: []
  }
}

/** Keeps the card's trees before it is written: no revert is offered to trees that are not held. */
export async function retainedTurnReview(
  recorder: Pick<TurnReviewRecorder, 'retain'>,
  sessionId: string,
  turn: TurnToRetain,
  review: TurnChangesReview
): Promise<TurnChangesReview> {
  return (await recorder.retain(sessionId, turn))
    ? review
    : { ...review, viewOnly: review.viewOnly ?? 'snapshot-failed' }
}
