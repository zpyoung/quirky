// Whether a wake Quirky marked for an assignment may still run on Mercury, read from the
// assignment store at the moment it is handed over, whether the mark is fresh or recovered after a
// restart. Anything the store can't confirm refuses the wake.

import type {
  MercuryAssignmentAuthority,
  MercuryAssignmentVerdict
} from '../mercury/mercury-dispatch-origins'
import type { BotAssignmentRow } from './bot-assignment-store'

/** What the check reads of each assignment it walks. */
export type BotAssignmentDispatchRow = Pick<
  BotAssignmentRow,
  'assignmentId' | 'botId' | 'state' | 'attempt' | 'budgetRef' | 'deadlineAt' | 'parentAssignmentId'
>

/** Ancestors are few; a longer chain is a broken record, not a deeper tree. */
const MAX_ANCESTORS = 64

/** The wake must name the bot carrying the assignment, its current attempt and its own budget, and
 *  the assignment and every ancestor must still be open and within their deadlines. */
export function botAssignmentDispatchAuthority(
  rows: { get(assignmentId: string): BotAssignmentDispatchRow | null },
  now: () => number = Date.now
): MercuryAssignmentAuthority {
  return (work) => {
    const refused = (reason: string): MercuryAssignmentVerdict => ({ ok: false, reason })
    const row = rows.get(work.assignmentId)
    if (row === null) {
      return refused(`Quirky has no assignment ${work.assignmentId}.`)
    }
    if (work.actor !== `bot:${row.botId}`) {
      return refused(`Assignment ${work.assignmentId} is carried by another bot.`)
    }
    if (work.attempt === null || work.attempt !== row.attempt) {
      return refused(
        `This wake was sent for attempt ${work.attempt ?? 'unknown'}; attempt ${row.attempt} carries ${work.assignmentId} now.`
      )
    }
    if (work.budgetRef !== row.budgetRef) {
      return refused(`This wake doesn't spend from assignment ${work.assignmentId}'s budget.`)
    }
    let current: BotAssignmentDispatchRow = row
    for (let depth = 0; depth <= MAX_ANCESTORS; depth += 1) {
      if (current.state !== 'open') {
        return refused(`Assignment ${current.assignmentId} is ${current.state}.`)
      }
      if (current.deadlineAt !== null && current.deadlineAt <= now()) {
        return refused(`Assignment ${current.assignmentId} ran past its deadline.`)
      }
      if (current.parentAssignmentId === null) {
        return { ok: true }
      }
      const parent = rows.get(current.parentAssignmentId)
      if (parent === null) {
        return refused(`Quirky has no record of assignment ${current.parentAssignmentId}.`)
      }
      current = parent
    }
    return refused(`Assignment ${work.assignmentId} has more ancestors than Quirky follows.`)
  }
}
