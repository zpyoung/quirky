import { z } from 'zod'
import {
  decisionReason,
  epochMsSchema,
  evidenceRefSchema,
  measuredValueSchema,
  sha256Schema,
  tokenSchema,
  type DecisionReason,
  type EvidenceRef
} from '../evidence/evidence-records'

export const liveOutcomeSchema = z.strictObject({
  version: z.literal(1),
  outcomeId: tokenSchema,
  runId: tokenSchema,
  status: z.enum(['pending', 'final']),
  measurements: z.record(tokenSchema, measuredValueSchema),
  constraints: z
    .array(z.strictObject({ id: tokenSchema, status: z.enum(['passed', 'failed', 'unknown']) }))
    .max(64)
    .refine((entries) => new Set(entries.map(({ id }) => id)).size === entries.length),
  /** What actually served the run. Null means nobody recorded it. */
  providers: sha256Schema.nullable(),
  evidence: z.array(evidenceRefSchema).max(16),
  observedAt: epochMsSchema,
  /** Required to correct a final outcome. */
  supersedes: tokenSchema.nullable()
})

export const recordedOutcomeSchema = z.strictObject({
  outcome: liveOutcomeSchema,
  recordedAt: epochMsSchema,
  /** Recorded after a stop. It stays visible and reopens nothing. */
  isLate: z.boolean()
})

export type LiveOutcome = z.infer<typeof liveOutcomeSchema>
export type RecordedOutcome = z.infer<typeof recordedOutcomeSchema>
export type MeasuredValue = LiveOutcome['measurements'][string]

/** The latest outcome of the run that no other outcome corrects. */
export function currentOutcome(
  outcomes: readonly RecordedOutcome[],
  runId: string
): LiveOutcome | null {
  const ofRun = outcomes.filter(({ outcome }) => outcome.runId === runId)
  const corrected = new Set(ofRun.map(({ outcome }) => outcome.supersedes))
  return ofRun.findLast(({ outcome }) => !corrected.has(outcome.outcomeId))?.outcome ?? null
}

/** A worker's own claim, a simulation, a dataset or a report from before the run proves nothing. */
function isIndependent(
  { origin, nature, partition, quality, observedAt }: EvidenceRef,
  assignedAt: number
): boolean {
  return (
    origin !== 'worker-claim' &&
    nature === 'measured' &&
    partition === 'live' &&
    quality !== 'unavailable' &&
    observedAt >= assignedAt
  )
}

/** Truncated evidence can still show a failure. */
export function confirmsFailure({ evidence }: LiveOutcome, assignedAt: number): boolean {
  return evidence.some((entry) => isIndependent(entry, assignedAt))
}

export function supportsPass({ evidence }: LiveOutcome, assignedAt: number): boolean {
  return evidence.some((entry) => isIndependent(entry, assignedAt) && entry.quality !== 'partial')
}

/** Independent evidence says how each check went. The follow-up may still be open. */
export function isReviewed(
  outcome: LiveOutcome,
  assignedAt: number,
  constraintIds: readonly string[]
): boolean {
  return constraintIds.every((id) => {
    const status = outcome.constraints.find((entry) => entry.id === id)?.status
    return (
      (status === 'failed' && confirmsFailure(outcome, assignedAt)) ||
      (status === 'passed' && supportsPass(outcome, assignedAt))
    )
  })
}

/** Why an outcome can't be recorded for a run assigned at `assignedAt`. */
export function outcomeProblems(input: {
  outcome: LiveOutcome
  assignedAt: number
  metricIds: readonly string[]
  constraintIds: readonly string[]
  recorded: readonly RecordedOutcome[]
  now: number
}): DecisionReason[] {
  const { outcome, recorded } = input
  const { outcomeId, supersedes, observedAt } = outcome
  const current = currentOutcome(recorded, outcome.runId)
  const problems: DecisionReason[] = []
  const report = (isProblem: boolean, code: string, subject: string | null): void => {
    if (isProblem) {
      problems.push(decisionReason(code, subject, [outcomeId]))
    }
  }
  report(
    recorded.some((entry) => entry.outcome.outcomeId === outcomeId),
    'outcome_conflict',
    outcomeId
  )
  report(observedAt > input.now, 'outcome_from_future', null)
  report(observedAt < input.assignedAt, 'outcome_before_assignment', null)
  report(current !== null && observedAt < current.observedAt, 'outcome_stale', outcomeId)
  for (const id of Object.keys(outcome.measurements)) {
    report(!input.metricIds.includes(id), 'metric_undeclared', id)
  }
  for (const { id } of outcome.constraints) {
    report(!input.constraintIds.includes(id), 'constraint_undeclared', id)
  }
  if (supersedes !== null) {
    report(supersedes !== current?.outcomeId, 'supersedes_other_outcome', supersedes)
  } else {
    report(current?.status === 'final', 'outcome_needs_supersedes', current?.outcomeId ?? null)
  }
  return problems
}
