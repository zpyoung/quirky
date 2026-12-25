import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  cohortKey,
  configurationDigest,
  configurationRefSchema,
  decisionReason,
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  type ConfigurationRef,
  type DecisionReason
} from '../evidence/evidence-records'
import type { Deployment, DeploymentPhase, SelectionState } from './deployment-record'

/** Only what is known before dispatch. */
export const assignableRunSchema = z.strictObject({
  runId: tokenSchema,
  /** The issue or piece of work. Its retries stay in one arm. */
  taskId: tokenSchema,
  cohort: taskCohortSchema,
  userChoice: configurationRefSchema.nullable(),
  /** Also true when a launch was sent and nobody knows what became of it. */
  isStarted: z.boolean(),
  providers: sha256Schema.nullable()
})

export const assignmentSchema = z
  .strictObject({
    version: z.literal(1),
    runId: tokenSchema,
    taskId: tokenSchema,
    deploymentId: tokenSchema,
    arm: z.enum(['candidate', 'baseline', 'excluded']),
    /** Null when this deployment has no say, so ordinary selection decides. */
    configuration: configurationRefSchema.nullable(),
    assignedAt: epochMsSchema,
    reasons: z.array(decisionReasonSchema)
  })
  .refine(({ arm, configuration }) => arm === 'excluded' || configuration !== null, 'arm_unpinned')

export type AssignableRun = z.infer<typeof assignableRunSchema>
export type Assignment = z.infer<typeof assignmentSchema>

const PERMILLE = 1000

function bucket({ id, salt }: Deployment, taskId: string): number {
  return (
    Number.parseInt(canonicalDigest('trial-assignment', [id, salt, taskId]).slice(0, 12), 16) %
    PERMILLE
  )
}

type AssignmentInput = {
  deployment: Deployment
  trialStartedAt: number
  selection: SelectionState
  run: AssignableRun
  existing: Assignment | null
  /** This deployment's assignments of the task's other runs. */
  earlierForTask: readonly Assignment[]
  /** The task's assignments in other deployments. Null means they couldn't be read. */
  otherTrials: readonly Assignment[] | null
  /** Every candidate assignment so far, finished or not. */
  candidateRuns: number
  now: number
}

type Placement = Pick<Assignment, 'arm' | 'configuration'> & { reason: DecisionReason }

function place(input: AssignmentInput): Placement {
  const { deployment, selection, run, earlierForTask, otherTrials, now } = input
  const exclude = (
    configuration: ConfigurationRef | null,
    code: string,
    subject: string | null = null
  ): Placement => ({
    arm: 'excluded',
    configuration,
    reason: decisionReason(code, subject)
  })
  if (run.isStarted) {
    return exclude(null, 'run_already_started')
  }
  if (run.userChoice) {
    return exclude(run.userChoice, 'user_choice', configurationDigest(run.userChoice))
  }
  const key = cohortKey(run.cohort)
  if (key === null || key !== cohortKey(deployment.cohort)) {
    return exclude(null, key === null ? 'cohort_unknown' : 'cohort_mismatch', key)
  }
  if (selection.trialDeploymentId !== deployment.id) {
    return exclude(null, 'trial_not_active', selection.trialDeploymentId)
  }
  const { prior, candidate, stopRules, exposure } = deployment
  const [own] = earlierForTask
  if (own) {
    return {
      arm: own.arm,
      configuration: own.configuration ?? prior,
      reason: decisionReason('pinned_to_earlier_run', own.runId)
    }
  }
  if (run.providers !== stopRules.providers) {
    return exclude(
      prior,
      run.providers === null ? 'provider_unknown' : 'provider_drift',
      run.providers
    )
  }
  if (otherTrials === null) {
    return exclude(prior, 'earlier_assignments_unknown')
  }
  const other = otherTrials.find(({ arm }) => arm !== 'excluded')
  if (other) {
    return exclude(prior, 'task_in_other_trial', other.deploymentId)
  }
  if (now >= input.trialStartedAt + deployment.observationWindowMs || now >= exposure.endsAt) {
    return exclude(prior, 'observation_window_closed')
  }
  // past the cap both arms close: sending the rest to the baseline would bias it
  if (input.candidateRuns >= exposure.maximumRuns) {
    return exclude(prior, 'exposure_cap_reached')
  }
  const drawn = bucket(deployment, run.taskId)
  return drawn < exposure.permille
    ? {
        arm: 'candidate',
        configuration: candidate.configuration,
        reason: decisionReason('randomized', String(drawn))
      }
    : {
        arm: 'baseline',
        configuration: prior,
        reason: decisionReason('randomized', String(drawn))
      }
}

/** A stored assignment always wins, so a restart or a changed trial never moves a run. */
export function assignRun(input: AssignmentInput): { assignment: Assignment; isNew: boolean } {
  const { deployment, run, existing, now } = input
  if (existing) {
    return { assignment: existing, isNew: false }
  }
  const { reason, ...placement } = place(input)
  return {
    assignment: {
      version: 1,
      runId: run.runId,
      taskId: run.taskId,
      deploymentId: deployment.id,
      ...placement,
      assignedAt: now,
      reasons: [reason]
    },
    isNew: true
  }
}

/** For a run that never launched. It leaves both arms, because the draw put it in the candidate's. */
export function reassignToPrior(
  { prior }: Deployment,
  { configuration, ...stored }: Assignment,
  now: number
): Assignment {
  const before = configuration && configurationDigest(configuration)
  return {
    ...stored,
    arm: 'excluded',
    configuration: prior,
    assignedAt: now,
    reasons: [decisionReason('reassigned_after_stop', before)]
  }
}

/**
 * Asked right before launch, with the assignment and the phase of its deployment as read back from
 * the store in the step that records the launch. A null phase is unreadable. After
 * `deployment_not_live` in a stopped trial, the owner sends the run through `assign` again.
 */
export function dispatchProblem(
  launch: Pick<AssignableRun, 'runId' | 'isStarted'> & { configuration: ConfigurationRef },
  stored: Assignment | null,
  phase: DeploymentPhase | null
): DecisionReason | null {
  if (stored === null) {
    return decisionReason('assignment_not_persisted', launch.runId)
  }
  if (stored.runId !== launch.runId) {
    return decisionReason('assignment_other_run', stored.runId)
  }
  const digest = configurationDigest(launch.configuration)
  if (stored.configuration !== null && configurationDigest(stored.configuration) !== digest) {
    return decisionReason('configuration_not_assigned', digest)
  }
  const isLive = phase === 'limited' || phase === 'promoted'
  return stored.arm === 'candidate' && !launch.isStarted && !isLive
    ? decisionReason('deployment_not_live', phase)
    : null
}
