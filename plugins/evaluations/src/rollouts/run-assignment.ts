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
import { trialLimitProblem, type TrialSpend } from './deployment-budget'
import type { SelectionState, TrialTerms } from './deployment-record'

/** Only what is known before dispatch. */
const assignableRunSchema = z.strictObject({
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

function drawArm(
  { id, salt, exposure }: TrialTerms,
  taskId: string
): { arm: 'candidate' | 'baseline'; drawn: number } {
  const digest = canonicalDigest('trial-assignment', [id, salt, taskId])
  const drawn = Number.parseInt(digest.slice(0, 12), 16) % PERMILLE
  return { arm: drawn < exposure.permille ? 'candidate' : 'baseline', drawn }
}

type AssignmentInput = {
  deployment: TrialTerms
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
  /** How many of those Evaluations has reviewed, as it last said. */
  reviewedRuns: number
  /** Of both arms. Null is unknown. */
  spend: TrialSpend | null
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
  if (input.candidateRuns - input.reviewedRuns >= exposure.maximumUnreviewed) {
    return exclude(prior, 'review_outstanding')
  }
  const limitProblem = trialLimitProblem(deployment.limits, input.spend)
  if (limitProblem) {
    return exclude(prior, limitProblem.code, limitProblem.subject)
  }
  const { arm, drawn } = drawArm(deployment, run.taskId)
  return {
    arm,
    configuration: arm === 'candidate' ? candidate.configuration : prior,
    reason: decisionReason('randomized', String(drawn))
  }
}

/**
 * The execution owner draws with this, in the transaction that stores the run, so runs start while
 * Evaluations is off. A stored assignment always wins: nothing later moves a run.
 */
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

/** Why a draw the owner reports isn't what was approved. Retries keep the arm of their task. */
export function drawProblem(
  terms: TrialTerms,
  trialStartedAt: number | null,
  assignment: Assignment,
  earlier: readonly Assignment[],
  /** At least as many as the owner knew of. */
  reviewedRuns: number
): DecisionReason | null {
  const { arm, taskId, runId, configuration, assignedAt } = assignment
  if (arm === 'excluded') {
    return null
  }
  const { prior, candidate, exposure, observationWindowMs } = terms
  const pinned = earlier.find((entry) => entry.taskId === taskId)
  const expected = arm === 'candidate' ? candidate.configuration : prior
  const isOutside =
    assignedAt >= exposure.endsAt ||
    (trialStartedAt !== null &&
      (assignedAt < trialStartedAt || assignedAt >= trialStartedAt + observationWindowMs))
  const candidateRuns = earlier.filter((entry) => entry.arm === 'candidate').length
  const checks: [boolean, string][] = [
    [
      configuration === null ||
        configurationDigest(configuration) !== configurationDigest(expected),
      'configuration_not_approved'
    ],
    [arm !== (pinned?.arm ?? drawArm(terms, taskId).arm), 'arm_not_as_drawn'],
    [!pinned && isOutside, 'assigned_outside_window'],
    [!pinned && candidateRuns >= exposure.maximumRuns, 'exposure_cap_exceeded'],
    [!pinned && candidateRuns - reviewedRuns >= exposure.maximumUnreviewed, 'review_not_awaited']
  ]
  const code = checks.find(([isProblem]) => isProblem)?.[1]
  return code === undefined ? null : decisionReason(code, runId)
}
