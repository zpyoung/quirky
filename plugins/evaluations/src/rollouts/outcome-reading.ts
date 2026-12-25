import { z } from 'zod'
import { decisionReason, tokenSchema, type DecisionReason } from '../evidence/evidence-records'
import type { DeploymentDraft } from './deployment-change'
import { sortReport } from './deployment-trial'
import { liveOutcomeSchema, type LiveOutcome } from './live-outcome'
import { answerOrNull } from './outside-calls'
import type { Assignment } from './run-assignment'
import type { OutcomeSource } from './selection-owner'

/** Short, because every stop of a running trial waits for it. */
const OUTCOME_WAIT_MS = 5000

const namedRunSchema = z.object({ runId: tokenSchema })

export type OutcomeReport = { outcomes: LiveOutcome[]; problems: DecisionReason[] }

export const NO_REPORT: OutcomeReport = { outcomes: [], problems: [] }

async function withinWait<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('no_answer')), OUTCOME_WAIT_MS)
  })
  try {
    return await Promise.race([work, tooLate])
  } finally {
    clearTimeout(timer)
  }
}

/** One outcome that can't be read hides no other, and neither gap passes for good news. */
export async function readOutcomes(
  source: OutcomeSource,
  assignments: readonly Assignment[]
): Promise<OutcomeReport> {
  const runIds = assignments.flatMap(({ arm, runId }) => (arm === 'excluded' ? [] : [runId]))
  if (runIds.length === 0) {
    return NO_REPORT
  }
  const answer = await answerOrNull(z.array(z.unknown()), () => withinWait(source.read(runIds)))
  if (answer === null) {
    return { outcomes: [], problems: [decisionReason('outcomes_unreachable')] }
  }
  const outcomes: LiveOutcome[] = []
  const unreadable: unknown[] = []
  for (const entry of answer) {
    const { success, data } = liveOutcomeSchema.safeParse(entry)
    if (success) {
      outcomes.push(data)
    } else {
      unreadable.push(entry)
    }
  }
  const named = unreadable.flatMap((entry) => namedRunSchema.safeParse(entry).data?.runId ?? [])
  return {
    outcomes,
    problems:
      unreadable.length > 0
        ? [decisionReason('outcomes_unreadable', String(unreadable.length), named)]
        : []
  }
}

/** Records what is new, and says what is missing or can't be recorded. */
export function recordReport(
  draft: DeploymentDraft,
  { outcomes, problems }: OutcomeReport
): DecisionReason[] {
  const report = sortReport(draft.lifecycle, outcomes, draft.now)
  const result =
    report.fresh.length === 0 ? null : draft.fold({ type: 'outcomes', outcomes: report.fresh })
  return [...problems, ...report.problems, ...(result?.ok === false ? result.reasons : [])]
}
