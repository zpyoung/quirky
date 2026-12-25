import { z } from 'zod'
import { decisionReasonSchema } from '../evidence/evidence-records'
import { isDue } from '../experiments/experiment-run'
import type { Send } from '../records/evaluation-records'
import type { SearchRequest } from './search-ports'
import type { OpenWork } from './search-run'

/** How often one draft's check may fail. Refused drafts end the search by its `attempts` limit. */
const CHECK_TRY_LIMIT = 3

const refusalNoteSchema = z.strictObject({
  isUnavailable: z.boolean(),
  reason: decisionReasonSchema
})

function refusalOf({ status, reply }: Send) {
  const note = status === 'closed' ? refusalNoteSchema.safeParse(reply) : null
  return note?.success ? note.data : null
}

/** After an outage the service is asked first, so that one adds a single row, not one per try. */
export async function isAway(
  service: { isAvailable(): Promise<boolean> },
  sends: readonly Send[],
  kind: SearchRequest['kind'],
  now: number
): Promise<boolean> {
  const last = sends.findLast((send) => send.kind === kind)
  const wasAway = last !== undefined && refusalOf(last)?.isUnavailable === true && isDue(last, now)
  if (!wasAway) {
    return false
  }
  try {
    return !(await service.isAvailable())
  } catch {
    return true
  }
}

/** How many of the last answers in a row were refusals, so that each one waits longer. */
export function refusalsInARow({ sends, send }: OpenWork): number {
  const earlier = sends.filter(({ kind, status }) => kind === send.kind && status === 'closed')
  const lastStarted = earlier.findLastIndex((row) => refusalOf(row) === null)
  return earlier.length - 1 - lastStarted
}

/** An unavailable service doesn't count, because it says nothing about the check. */
export function isLastCheck({ sends, send }: OpenWork): boolean {
  const earlier = sends.filter(
    (row) =>
      row.kind === 'score' &&
      row.subjectId === send.subjectId &&
      row.operationId !== send.operationId &&
      refusalOf(row)?.isUnavailable !== true
  )
  return earlier.length + 1 >= CHECK_TRY_LIMIT
}
