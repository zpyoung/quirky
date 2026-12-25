import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import {
  cohortKey,
  configurationDigest,
  decisionReason,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import type { Approval } from './approval-checks'
import { cohortEvidence, type CohortEvidence } from './cohort-evidence'
import type { DeploymentEvent } from './deployment-events'
import {
  deploymentProblems,
  isSpecificCohort,
  type Deployment,
  type DeploymentPhase,
  type SelectionState
} from './deployment-record'
import type { RecordedOutcome } from './live-outcome'
import type { Assignment } from './run-assignment'
import { sampleAdvisories } from './sample-advisories'
import type { SelectionCommand } from './selection-command'
import { evidenceStopReasons } from './stop-conditions'

export type HistoryEntry = {
  event: DeploymentEvent
  from: DeploymentPhase
  to: DeploymentPhase
  reasons: DecisionReason[]
  command: SelectionCommand | null
  assignment: Assignment | null
}

/** Built only from the deployment and its events, so the history can rebuild it. */
export type DeploymentState = {
  version: 1
  deployment: Deployment
  phase: DeploymentPhase
  approvals: Approval[]
  /** Whoever qualified the candidate, once a trial was started. */
  evaluators: Actor[]
  /** When the evidence behind the last start or promotion was complete. Older approvals don't count. */
  evidenceAt: number | null
  /** When the promotion was recorded, and so when its approvals had to be valid. */
  promotedAt: number | null
  /** As last reported by the execution owner. */
  selection: SelectionState | null
  /** Sent and not answered yet. */
  command: SelectionCommand | null
  trialStartedAt: number | null
  /** When a rollback or conflict ended new assignments. */
  stoppedAt: number | null
  assignments: Assignment[]
  outcomes: RecordedOutcome[]
  /** Runs that used the candidate before a rollback. Their delivered changes remain. */
  exposedRunIds: string[]
  /** Why it is in this phase. */
  reasons: DecisionReason[]
  history: HistoryEntry[]
}

const CLOSED: ReadonlySet<DeploymentPhase> = new Set(['rolled-back', 'stopped', 'cancelled'])
const HARMFUL = new Set(['critical_regression', 'quality_worse', 'limit_failed'])

function isClosed({ phase }: Pick<DeploymentState, 'phase'>): boolean {
  return CLOSED.has(phase)
}

export function stateEvidence(state: DeploymentState, now: number): CohortEvidence {
  const { deployment, assignments, outcomes } = state
  return cohortEvidence({ deployment, assignments, outcomes, now })
}

/** Also counts harm that was only reported after the stop. */
function hasDoneHarm(state: DeploymentState): boolean {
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
