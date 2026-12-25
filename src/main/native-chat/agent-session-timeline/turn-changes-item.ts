import type { AgentJournalItemIdentity } from '../../../shared/agent-session-journal-types'
import type { TurnChangesReview } from '../../../shared/turn-changes-review'
import type {
  AgentJournalTurnChangesItem,
  TurnChangesFile
} from '../../../shared/agent-session-journal-v1-items'

/** The row a turn's changes live in: one per turn, so a second write revises it. */
export function turnChangesIdentity(turnId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `turn-changes:${turnId}` }
}

/** The turn's card with `reverted` added to what its review already records. */
export function turnChangesWithReverted(
  body: AgentJournalTurnChangesItem,
  reverted: readonly string[]
): AgentJournalTurnChangesItem {
  const { review } = body
  return review
    ? { ...body, review: { ...review, reverted: [...new Set([...review.reverted, ...reverted])] } }
    : body
}

/** The turn's card saying its changes are no longer kept; null when it already does, or has no
 *  review to say it on. */
export function turnChangesExpired(
  body: AgentJournalTurnChangesItem
): AgentJournalTurnChangesItem | null {
  const { review } = body
  return review && review.viewOnly !== 'expired'
    ? { ...body, review: { ...review, viewOnly: 'expired' } }
    : null
}

/** The row a shell test run's result lives in, keyed by the call's own journal row so an id a
 *  provider reuses across turns still gets a row each. */
export function testResultIdentity(toolItemId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `test-result:${toolItemId}` }
}

/** Builds a `turn-changes` body from two snapshots. Null when nothing changed, because the item
 *  is written only when a file did. */
export function gitTreeTurnChanges(
  turnId: string,
  fromTree: string,
  toTree: string,
  files: readonly TurnChangesFile[],
  review?: TurnChangesReview
): AgentJournalTurnChangesItem | null {
  return files.length === 0
    ? null
    : {
        kind: 'turn-changes',
        turnId,
        source: 'git-tree',
        fromTree,
        toTree,
        files: [...files],
        ...(review ? { review } : {})
      }
}

/** The body for a turn whose trees show nothing but whose own edits Undo knows, as of files git
 *  ignores. Null when there are none. */
export function unlistedTurnChanges(
  turnId: string,
  review: TurnChangesReview
): AgentJournalTurnChangesItem | null {
  const files = review.undo?.files ?? []
  return editToolTurnChanges(
    turnId,
    files.map(({ path }) => ({ path, status: 'modified' })),
    { ...review, unlisted: true }
  )
}

/** Builds a `turn-changes` body from the files the turn's edit tools named; it carries no trees,
 *  because a folder outside a repo has none. A reviewed turn that ran a command there yields one
 *  even with no files, so its card can say what the command changed is unknown. */
export function editToolTurnChanges(
  turnId: string,
  files: readonly TurnChangesFile[],
  review?: TurnChangesReview
): AgentJournalTurnChangesItem | null {
  const unlistable = review?.viewOnly === 'not-git' && review.commandRan
  return files.length === 0 && !unlistable
    ? null
    : {
        kind: 'turn-changes',
        turnId,
        source: 'edit-tools',
        files: [...files],
        ...(review ? { review } : {})
      }
}
