import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { selectionStateSchema, type Deployment, type SelectionState } from './deployment-record'
import type { DeploymentState } from './deployment-state'

/**
 * A request. Only the execution owner applies it, as one compare-and-swap on `expectedRevision`,
 * and at most once per `commandId`.
 */
export const selectionCommandSchema = z.strictObject({
  commandId: tokenSchema,
  deploymentId: tokenSchema,
  expectedRevision: z.number().int().nonnegative(),
  next: selectionStateSchema
})

export type SelectionCommand = z.infer<typeof selectionCommandSchema>

function command(
  { id }: Deployment,
  transition: readonly string[],
  selection: SelectionState,
  change: Partial<Pick<SelectionState, 'active' | 'trialDeploymentId'>>
): SelectionCommand {
  return {
    commandId: `selection_${canonicalDigest('selection-command', [id, ...transition]).slice(0, 40)}`,
    deploymentId: id,
    expectedRevision: selection.revision,
    next: { ...selection, ...change, revision: selection.revision + 1 }
  }
}

export function startTrialCommand(
  deployment: Deployment,
  selection: SelectionState
): SelectionCommand {
  return command(deployment, ['start-trial'], selection, { trialDeploymentId: deployment.id })
}

export function promoteCommand(
  deployment: Deployment,
  selection: SelectionState
): SelectionCommand {
  return command(deployment, ['promote'], selection, {
    active: deployment.candidate.configuration,
    trialDeploymentId: null
  })
}

/**
 * Takes back only what this deployment set. Someone else's edit stays. Null when nothing is left to
 * take back; `isFence` still writes, so an earlier command that is on its way can't land later.
 */
export function planRestore(
  { deployment, restoreTo }: Pick<DeploymentState, 'deployment' | 'restoreTo'>,
  selection: SelectionState,
  isFence: boolean
): { command: SelectionCommand | null; reasons: DecisionReason[] } {
  const active = configurationDigest(selection.active)
  const isCandidateActive = active === configurationDigest(deployment.candidate.configuration)
  const isTrialOurs = selection.trialDeploymentId === deployment.id
  const target = configurationDigest(restoreTo)
  const isPriorActive = active === deployment.parent.digest
  const isEdited = !isCandidateActive && !isPriorActive && active !== target
  return {
    command:
      // an earlier restore may have landed before its target was taken back too
      isCandidateActive || (isPriorActive && active !== target) || isTrialOurs || isFence
        ? command(deployment, ['restore', target], selection, {
            ...(isEdited ? {} : { active: restoreTo }),
            ...(isTrialOurs ? { trialDeploymentId: null } : {})
          })
        : null,
    reasons: isEdited ? [decisionReason('selection_edited_elsewhere', active)] : []
  }
}
