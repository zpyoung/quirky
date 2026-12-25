import { configurationDigest, type ConfigurationRef } from '../evidence/evidence-records'
import type { EvaluationRecords } from '../records/evaluation-records'
import { deploymentsOf } from './cohort-deployments'
import type { DeploymentPhase, SelectionState } from './deployment-record'
import { hasDoneHarm, type DeploymentState } from './deployment-state'
import { readableDeployment } from './stored-deployment'

const CAN_RESTORE: ReadonlySet<DeploymentPhase> = new Set([
  'starting-limited',
  'limited',
  'promoting',
  'promoted',
  'rolling-back'
])

/** The other deployments of the cohort that tried this configuration. Null is a damaged record. */
function triedAs(
  records: EvaluationRecords,
  { deployment }: DeploymentState,
  configuration: ConfigurationRef
): (DeploymentState | null)[] {
  return deploymentsOf(records, deployment.cohort, configuration)
    .filter(({ stateId }) => stateId !== deployment.id)
    .map((key) => readableDeployment(records, key)?.lifecycle ?? null)
}

const startedAt = ({ history }: DeploymentState): number =>
  history.find(({ event }) => event.type === 'start-limited')?.event.at ?? 0

/** Not when it ended earlier: whoever put its candidate back after that knew. */
function wasTakenBackSince(state: DeploymentState, since: number): boolean {
  const { stoppedAt, promotedAt, outcomes } = state
  return (
    stoppedAt !== null &&
    ((promotedAt !== null && stoppedAt >= since) ||
      (outcomes.some(({ recordedAt }) => recordedAt >= since) && hasDoneHarm(state)))
  )
}

/**
 * What a rollback has to return to now, when that differs from what the state says. A prior that
 * another deployment put there is followed down to the last configuration that still stands.
 */
export function changedRestoreTarget(
  records: EvaluationRecords,
  state: DeploymentState
): ConfigurationRef | null {
  if (!CAN_RESTORE.has(state.phase)) {
    return null
  }
  const { prior, candidate } = state.deployment
  const own = configurationDigest(candidate.configuration)
  const passed = new Set<string>()
  let target = prior
  let since = startedAt(state)
  for (;;) {
    const suppliers = triedAs(records, state, target).filter((entry) => entry !== null)
    const isStanding = suppliers.some(({ phase }) => phase === 'promoted')
    const ended = isStanding
      ? undefined
      : suppliers.findLast(
          (entry) => !passed.has(entry.deployment.id) && wasTakenBackSince(entry, since)
        )
    if (!ended) {
      // when nothing below stands, not even the candidate, the approved prior is the least bad
      const found = configurationDigest(target) === own ? prior : target
      return configurationDigest(found) === configurationDigest(state.restoreTo) ? null : found
    }
    passed.add(ended.deployment.id)
    target = ended.deployment.prior
    since = startedAt(ended)
  }
}

/** Whether its candidate can be in service because this deployment put it there. */
function hasPutInService(
  { phase, promotedAt, selection: known }: DeploymentState,
  selection: SelectionState
): boolean {
  return (
    promotedAt !== null &&
    (['promoting', 'promoted', 'rolling-back'].includes(phase) ||
      // it has ended since, and the view is from before that
      (known !== null && known.revision > selection.revision))
  )
}

/**
 * Whether what is in service is this promotion or one that was built on it, and not somebody's own
 * choice. Null when a damaged record leaves that open.
 */
export function isStillInUse(
  records: EvaluationRecords,
  state: DeploymentState,
  selection: SelectionState
): boolean | null {
  const own = configurationDigest(state.deployment.candidate.configuration)
  const passed = new Set<string>()
  let below = selection.active
  while (configurationDigest(below) !== own) {
    const tried = triedAs(records, state, below)
    const step = tried.find(
      (entry) =>
        entry !== null &&
        !passed.has(entry.deployment.id) &&
        (passed.size === 0 ? hasPutInService(entry, selection) : entry.promotedAt !== null)
    )
    if (!step) {
      return tried.includes(null) ? null : false
    }
    passed.add(step.deployment.id)
    below = step.deployment.prior
  }
  return true
}
