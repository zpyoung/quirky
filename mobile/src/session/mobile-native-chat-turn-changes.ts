import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { newestUncheckedChanges } from '../../../src/shared/completion-claim-display'
import type { TurnChangesFile } from '../../../src/shared/agent-session-journal-v1-items'
import { turnTreesOf } from '../../../src/shared/behavior-review/turn-behavior-answer'
import {
  readTurnChangesReview,
  type TurnChangesReview
} from '../../../src/shared/turn-changes-review'

export type MobileTurnChanges = {
  turnId: string
  files: TurnChangesFile[]
  review: TurnChangesReview
  endedAt: number
  /** The chat's newest changes, when no checklist was ever published for it. */
  unchecked?: true
  /** The snapshots the changes lie between; absent without Git. */
  fromTree?: string
  toTree?: string
}

// an unchanged journal item keeps its object, so its row's memo holds
const heldChanges = new WeakMap<AgentJournalRenderItem, MobileTurnChanges | null>()
const heldUnchecked = new WeakMap<MobileTurnChanges, MobileTurnChanges>()

function asUnchecked(changes: MobileTurnChanges): MobileTurnChanges {
  const held = heldUnchecked.get(changes) ?? { ...changes, unchecked: true }
  heldUnchecked.set(changes, held)
  return held
}

function readTurnChanges(item: AgentJournalRenderItem): MobileTurnChanges | null {
  const held = heldChanges.get(item)
  if (held !== undefined) {
    return held
  }
  const { body } = item
  const review = body.kind === 'turn-changes' ? readTurnChangesReview(body.review) : undefined
  const changes =
    body.kind === 'turn-changes' && review
      ? {
          turnId: body.turnId,
          files: body.files,
          review,
          endedAt: item.observedAt,
          ...turnTreesOf(body)
        }
      : null
  heldChanges.set(item, changes)
  return changes
}

/** The turns the host says can be reviewed, by the id of the row the transcript draws for each.
 *  Any other turn is left to its text line. */
export function selectMobileTurnChanges(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlyMap<string, MobileTurnChanges> {
  const rows = new Map<string, MobileTurnChanges>()
  const newestUnchecked = newestUncheckedChanges(items ?? [])
  for (const item of items ?? []) {
    const changes = readTurnChanges(item)
    if (changes) {
      rows.set(item.itemId, item === newestUnchecked ? asUnchecked(changes) : changes)
    }
  }
  return rows
}
