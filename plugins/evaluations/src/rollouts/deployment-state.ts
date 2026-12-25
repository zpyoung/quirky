import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { z } from 'zod'
import {
  actorSchema,
  cohortKey,
  configurationDigest,
  configurationRefSchema,
  decisionReason,
  decisionReasonSchema,
  epochMsSchema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { approvalSchema } from './approval-checks'
import { cohortEvidence, type CohortEvidence } from './cohort-evidence'
import { deploymentEventSchema } from './deployment-events'
import {
  deploymentPhaseSchema,
  deploymentProblems,
  deploymentSchema,
  isSpecificCohort,
  selectionStateSchema,
  type Deployment,
  type DeploymentPhase
} from './deployment-record'
import { recordedOutcomeSchema } from './live-outcome'
import { assignmentSchema } from './run-assignment'
import { sampleAdvisories } from './sample-advisories'
import { selectionCommandSchema } from './selection-command'
import { evidenceStopReasons } from './stop-conditions'

const historyEntrySchema = z.strictObject({
  event: deploymentEventSchema,
  from: deploymentPhaseSchema,
  to: deploymentPhaseSchema,
  reasons: z.array(decisionReasonSchema),
  command: selectionCommandSchema.nullable()
})

/** Built only from the deployment and its events, so the history can rebuild it. */
export const deploymentStateSchema = z.strictObject({
  version: z.literal(1),
  deployment: deploymentSchema,
  phase: deploymentPhaseSchema,
  approvals: z.array(approvalSchema),
  /** Whoever qualified the candidate, once a trial was started. */
  evaluators: z.array(actorSchema),
  /** When the evidence behind the last start or promotion was complete. Older approvals don't count. */
  evidenceAt: epochMsSchema.nullable(),
  /** When the promotion was recorded, and so when its approvals had to be valid. */
  promotedAt: epochMsSchema.nullable(),
  /** As last reported by the execution owner. */
  selection: selectionStateSchema.nullable(),
  /** What a rollback returns to: `prior`, or what came before it once `prior` was taken back too. */
  restoreTo: configurationRefSchema,
  /** Stored to be sent, and not answered yet. */
  command: selectionCommandSchema.nullable(),
  trialStartedAt: epochMsSchema.nullable(),
  /** When a rollback or conflict ended new assignments. */
  stoppedAt: epochMsSchema.nullable(),
  assignments: z.array(assignmentSchema),
  outcomes: z.array(recordedOutcomeSchema),
  /** Runs that used the candidate before a rollback. Their delivered changes remain. */
  exposedRunIds: z.array(tokenSchema),
  /** Why it is in this phase. */
  reasons: z.array(decisionReasonSchema),
  history: z.array(historyEntrySchema)
})

export type DeploymentState = z.infer<typeof deploymentStateSchema>

const CLOSED: ReadonlySet<DeploymentPhase> = new Set(['rolled-back', 'stopped', 'cancelled'])
const HARMFUL = new Set(['critical_regression', 'quality_worse', 'limit_failed'])

export function isClosed({ phase }: Pick<DeploymentState, 'phase'>): boolean {
  return CLOSED.has(phase)
}

export function stateEvidence(state: DeploymentState, now: number): CohortEvidence {
  const { deployment, assignments, outcomes } = state
  return cohortEvidence({ deployment, assignments, outcomes, now })
}

/** Also counts harm that was only reported after the stop. */
export function hasDoneHarm(state: DeploymentState): boolean {
  const evidence = stateEvidence(state, state.stoppedAt ?? 0)
  return [...state.reasons, ...evidenceStopReasons(state.deployment, 'promoted', evidence)].some(
    ({ code }) => HARMFUL.has(code)
  )
}

/** One open record per candidate and cohort, and no second try for one that did harm there. */
function competingProblems(
  deployment: Deployment,
  existing: readonly DeploymentState[]
): DecisionReason[] {
  const candidate = configurationDigest(deployment.candidate.configuration)
  return existing.flatMap((state) => {
    const isSame =
      cohortKey(state.deployment.cohort) === cohortKey(deployment.cohort) &&
      configurationDigest(state.deployment.candidate.configuration) === candidate
    if (!isSame) {
      return []
    }
    const { id } = state.deployment
    return !isClosed(state)
      ? [decisionReason('candidate_already_deployed', id)]
      : hasDoneHarm(state)
        ? [decisionReason('candidate_failed_before', id)]
        : []
  })
}

/** Advisories are for the owner to read. They refuse nothing. */
export function openDeployment(
  deployment: Deployment,
  existing: readonly DeploymentState[]
):
  | { ok: true; replayed?: true; state: DeploymentState; advisories: DecisionReason[] }
  | { ok: false; reasons: DecisionReason[] } {
  const stored = existing.find((state) => state.deployment.id === deployment.id)
  if (stored) {
    return canonicalJson(stored.deployment) === canonicalJson(deployment)
      ? { ok: true, replayed: true, state: stored, advisories: sampleAdvisories(deployment) }
      : { ok: false, reasons: [decisionReason('deployment_conflict', deployment.id)] }
  }
  const reasons = [
    ...deploymentProblems(deployment),
    ...(isSpecificCohort(deployment.cohort) ? competingProblems(deployment, existing) : [])
  ]
  return reasons.length > 0
    ? { ok: false, reasons }
    : {
        ok: true,
        advisories: sampleAdvisories(deployment),
        state: {
          version: 1,
          deployment,
          phase: 'draft',
          approvals: [],
          evaluators: [],
          evidenceAt: null,
          promotedAt: null,
          selection: null,
          restoreTo: deployment.prior,
          command: null,
          trialStartedAt: null,
          stoppedAt: null,
          assignments: [],
          outcomes: [],
          exposedRunIds: [],
          reasons: [],
          history: []
        }
      }
}
