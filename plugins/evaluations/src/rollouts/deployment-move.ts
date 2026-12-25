import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import {
  cohortKey,
  configurationDigest,
  decisionReason,
  type DecisionReason
} from '../evidence/evidence-records'
import { approvalProblems, usableApprovalIds, type ApprovalPhase } from './approval-checks'
import type { DeploymentEvent } from './deployment-events'
import type { DeploymentPhase, SelectionState } from './deployment-record'
import type { DeploymentState } from './deployment-state'
import { planRestore, type SelectionCommand } from './selection-command'

export type EventOf<Type extends DeploymentEvent['type']> = Extract<DeploymentEvent, { type: Type }>

export type Move =
  | { refused: DecisionReason[] }
  | {
      /** Nothing is recorded. */
      unchanged: DecisionReason[]
      isReplay: boolean
    }
  | {
      change: Partial<Omit<DeploymentState, 'version' | 'deployment' | 'history'>>
      reasons: DecisionReason[]
      command?: SelectionCommand
    }

export const refused = (...reasons: DecisionReason[]): Move => ({ refused: reasons })
export const wrongPhase = (phase: DeploymentPhase): Move =>
  refused(decisionReason('phase_not_allowed', phase))

const STALE = 'selection_stale'

export const isStale = (reasons: readonly DecisionReason[]): boolean =>
  reasons.some(({ code }) => code === STALE)

export function selectionProblems(
  state: DeploymentState,
  event: DeploymentEvent
): DecisionReason[] {
  // a confirmation is checked against the command it answers, so it may arrive after newer reads
  if (!('selection' in event) || event.type === 'applied') {
    return []
  }
  const { selection } = event
  const { selection: known, command } = state
  if (selection.cohortKey !== cohortKey(state.deployment.cohort)) {
    return [decisionReason('selection_other_cohort', selection.cohortKey)]
  }
  // below the revision of our own command it can only have been put back, as from a backup
  const wasPutBack =
    event.type === 'conflict' && command !== null && selection.revision < command.expectedRevision
  if (known === null || wasPutBack || selection.revision > known.revision) {
    return []
  }
  return selection.revision < known.revision || canonicalJson(selection) !== canonicalJson(known)
    ? [decisionReason(STALE, String(selection.revision))]
    : []
}

export const exposedRuns = ({ assignments }: DeploymentState): string[] =>
  assignments.flatMap(({ arm, runId }) => (arm === 'candidate' ? [runId] : []))

/** Said once, when new assignments end. */
export function exposureReasons(state: DeploymentState): DecisionReason[] {
  const runIds = exposedRuns(state)
  return runIds.length > 0 && state.stoppedAt === null
    ? [decisionReason('delivered_changes_remain', String(runIds.length), runIds)]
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
  const { command, reasons: edits } = planRestore(state, selection, isFence)
  const reasons = [
    ...causes.filter(({ code }) => !edits.some((edit) => edit.code === code)),
    ...edits,
    ...exposureReasons(state)
  ]
  return {
    change: {
      phase: command ? 'rolling-back' : 'rolled-back',
      selection,
      command,
      stoppedAt: state.stoppedAt ?? at,
      exposedRunIds: exposedRuns(state),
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
  const { phase, deployment } = state
  // another promotion on top may be going back to this candidate just now, unknown to `selection`
  const isCovered =
    phase === 'promoted' &&
    configurationDigest(selection.active) !==
      configurationDigest(deployment.candidate.configuration)
  return restore(state, selection, at, causes, isInFlight(state) || isCovered)
}

/** Whatever restore is under way may land, so the new one is fenced against it. */
export function retarget(
  state: DeploymentState,
  { restoreTo, at }: EventOf<'restore-target'>
): Move {
  const { phase, selection } = state
  const reasons = [decisionReason('restore_target_changed', configurationDigest(restoreTo))]
  const move =
    phase === 'rolling-back' && selection
      ? restore({ ...state, restoreTo }, selection, at, state.reasons, true)
      : null
  return move && 'change' in move
    ? { ...move, change: { ...move.change, restoreTo }, reasons }
    : { change: { restoreTo }, reasons }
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
