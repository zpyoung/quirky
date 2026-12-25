import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { cohortKey, decisionReason, type DecisionReason } from '../evidence/evidence-records'
import { approvalProblems, usableApprovalIds, type ApprovalPhase } from './approval-checks'
import type { DeploymentEvent } from './deployment-events'
import type { DeploymentPhase, SelectionState } from './deployment-record'
import type { DeploymentState } from './deployment-state'
import type { Assignment } from './run-assignment'
import { planRestore, type SelectionCommand } from './selection-command'

export type EventOf<Type extends DeploymentEvent['type']> = Extract<DeploymentEvent, { type: Type }>

export type Move =
  | { refused: DecisionReason[] }
  | {
      /** Nothing is recorded. */
      unchanged: DecisionReason[]
      isReplay: boolean
      assignment?: Assignment
    }
  | {
      change: Partial<Omit<DeploymentState, 'version' | 'deployment' | 'history'>>
      reasons: DecisionReason[]
      command?: SelectionCommand
      assignment?: Assignment
    }

export const refused = (...reasons: DecisionReason[]): Move => ({ refused: reasons })
export const wrongPhase = (phase: DeploymentPhase): Move =>
  refused(decisionReason('phase_not_allowed', phase))

export function selectionProblems(
  state: DeploymentState,
  selection: SelectionState
): DecisionReason[] {
  const known = state.selection
  if (selection.cohortKey !== cohortKey(state.deployment.cohort)) {
    return [decisionReason('selection_other_cohort', selection.cohortKey)]
  }
  if (known === null || selection.revision > known.revision) {
    return []
  }
  return selection.revision < known.revision || canonicalJson(selection) !== canonicalJson(known)
    ? [decisionReason('selection_stale', String(selection.revision))]
    : []
}

/** New assignments end here, before the restore lands. Runs under way keep their configuration. */
export function restore(
  state: DeploymentState,
  selection: SelectionState,
  at: number,
  causes: readonly DecisionReason[],
  isFence: boolean
): Move {
  const { command, reasons: edits } = planRestore(state.deployment, selection, isFence)
  const exposedRunIds = state.assignments.flatMap(({ arm, runId }) =>
    arm === 'candidate' ? [runId] : []
  )
  const reasons = [
    ...causes.filter(({ code }) => !edits.some((edit) => edit.code === code)),
    ...edits,
    ...(exposedRunIds.length > 0 && state.stoppedAt === null
      ? [decisionReason('delivered_changes_remain', String(exposedRunIds.length), exposedRunIds)]
      : [])
  ]
  return {
    change: {
      phase: command ? 'rolling-back' : 'rolled-back',
      selection,
      command,
      stoppedAt: state.stoppedAt ?? at,
      exposedRunIds,
      reasons
    },
    reasons,
    ...(command ? { command } : {})
  }
}

export const isInFlight = ({ phase }: DeploymentState): boolean =>
  phase === 'starting-limited' || phase === 'promoting'

export function stop(
  state: DeploymentState,
  selection: SelectionState,
  at: number,
  causes: readonly DecisionReason[]
): Move {
  return restore(state, selection, at, causes, isInFlight(state))
}

/** Why the approvals don't suffice, and which ones the decision rests on. */
export function approvalsFor(
  state: DeploymentState,
  phase: ApprovalPhase,
  selection: SelectionState,
  now: number,
  options: { evaluators?: DeploymentState['evaluators']; notBefore?: number | null } = {}
): { problems: DecisionReason[]; ids: string[] } {
  const input = {
    deployment: state.deployment,
    phase,
    approvals: state.approvals,
    evaluators: options.evaluators ?? state.evaluators,
    notBefore: options.notBefore ?? null,
    selection,
    now
  }
  return { problems: approvalProblems(input), ids: usableApprovalIds(input) }
}
