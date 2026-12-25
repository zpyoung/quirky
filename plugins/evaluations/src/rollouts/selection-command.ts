import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type DecisionReason
} from '../evidence/evidence-records'
import type { Deployment, SelectionState } from './deployment-record'

/**
 * A request. Only the execution owner applies it, as one compare-and-swap on `expectedRevision`,
 * and at most once per `commandId`.
 */
export type SelectionCommand = {
  commandId: string
  deploymentId: string
  expectedRevision: number
  next: SelectionState
}

function command(
  { id }: Deployment,
  transition: 'start-trial' | 'promote' | 'restore',
  selection: SelectionState,
  change: Partial<Pick<SelectionState, 'active' | 'trialDeploymentId'>>
): SelectionCommand {
  return {
    commandId: `selection_${canonicalDigest('selection-command', [id, transition]).slice(0, 40)}`,
    deploymentId: id,
    expectedRevision: selection.revision,
    next: { ...selection, ...change, revision: selection.revision + 1 }
  }
}

export function startTrialCommand(
  deployment: Deployment,
  selection: SelectionState
): SelectionCommand {
  return command(deployment, 'start-trial', selection, { trialDeploymentId: deployment.id })
}

export function promoteCommand(
  deployment: Deployment,
  selection: SelectionState
): SelectionCommand {
  return command(deployment, 'promote', selection, {
    active: deployment.candidate.configuration,
    trialDeploymentId: null
  })
}

/**
 * Takes back only what this deployment set. Someone else's edit stays. Null when nothing is left to
 * take back; `isFence` still writes, so an earlier command that is on its way can't land later.
 */
export function planRestore(
  deployment: Deployment,
  selection: SelectionState,
  isFence: boolean
): { command: SelectionCommand | null; reasons: DecisionReason[] } {
  const active = configurationDigest(selection.active)
  const isCandidateActive = active === configurationDigest(deployment.candidate.configuration)
  const isTrialOurs = selection.trialDeploymentId === deployment.id
  const isEdited = !isCandidateActive && active !== deployment.parent.digest
  return {
    command:
      isCandidateActive || isTrialOurs || isFence
        ? command(deployment, 'restore', selection, {
            ...(isEdited ? {} : { active: deployment.prior }),
            ...(isTrialOurs ? { trialDeploymentId: null } : {})
          })
        : null,
    reasons: isEdited ? [decisionReason('selection_edited_elsewhere', active)] : []
  }
}
