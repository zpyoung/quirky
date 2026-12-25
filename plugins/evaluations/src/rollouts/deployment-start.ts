import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { decisionReason } from '../evidence/evidence-records'
import type { Approval } from './approval-checks'
import {
  approvalsFor,
  refused,
  restore,
  stop,
  wrongPhase,
  type EventOf,
  type Move
} from './deployment-move'
import { deploymentDigest, latestStart } from './deployment-record'
import type { DeploymentState } from './deployment-state'
import { qualificationProblems } from './qualification'
import { planRestore, startTrialCommand } from './selection-command'

export function recordApproval(state: DeploymentState, approval: Approval, at: number): Move {
  const { phase, selection } = state
  const known = state.approvals.find(({ id }) => id === approval.id)
  if (known && canonicalJson(known) !== canonicalJson(approval)) {
    return refused(decisionReason('approval_conflict', approval.actor.id, [approval.id]))
  }
  const reasons = [
    decisionReason(
      approval.decision === 'rejected' ? 'approval_rejected' : 'approval_recorded',
      approval.actor.id,
      [approval.id]
    )
  ]
  if (known) {
    return { unchanged: reasons, isReplay: true }
  }
  if (!['draft', 'shadow', 'starting-limited', 'limited', 'promoting'].includes(phase)) {
    return wrongPhase(phase)
  }
  if (approval.subjectDigest !== deploymentDigest(state.deployment)) {
    return refused(decisionReason('approval_other_subject', approval.actor.id, [approval.id]))
  }
  const approvals = [...state.approvals, approval]
  if (approval.decision === 'approved' || phase === 'draft' || !selection) {
    return { change: { approvals }, reasons }
  }
  if (phase === 'shadow') {
    return { change: { approvals, phase: 'cancelled', reasons }, reasons }
  }
  const move = stop(state, selection, at, reasons)
  return 'change' in move ? { ...move, change: { ...move.change, approvals } } : move
}

export function startShadow(state: DeploymentState, event: EventOf<'start-shadow'>): Move {
  if (state.phase !== 'draft') {
    return wrongPhase(state.phase)
  }
  if (state.deployment.shadow !== 'required') {
    return refused(decisionReason('shadow_not_applicable'))
  }
  const { problems, ids } = approvalsFor(state, 'shadow', event.selection, event.at)
  const reasons = [decisionReason('shadow_started', null, ids)]
  return problems.length > 0
    ? refused(...problems)
    : { change: { phase: 'shadow', selection: event.selection, reasons }, reasons }
}

export function startLimited(state: DeploymentState, event: EventOf<'start-limited'>): Move {
  const { deployment, phase } = state
  const { selection, evidence, at } = event
  if (phase !== 'shadow' && phase !== 'draft') {
    return wrongPhase(phase)
  }
  const evaluators = evidence.verdict ? [evidence.verdict.evaluator] : []
  const evidenceAt = evidence.verdict?.decidedAt ?? null
  const approvals = approvalsFor(state, 'limited', selection, at, {
    evaluators,
    notBefore: evidenceAt
  })
  const problems = [
    ...(phase === 'draft' && deployment.shadow === 'required'
      ? [decisionReason('shadow_required')]
      : []),
    ...approvals.problems,
    ...qualificationProblems({ ...evidence, deployment, now: at }),
    ...(at >= latestStart(deployment) ? [decisionReason('exposure_too_short')] : [])
  ]
  if (problems.length > 0) {
    return refused(...problems)
  }
  const command = startTrialCommand(deployment, selection)
  const reasons = [
    decisionReason('trial_authorized', evidence.verdict?.id ?? null, [
      ...approvals.ids,
      ...(evidence.verdict ? [evidence.verdict.id] : [])
    ])
  ]
  return {
    change: { phase: 'starting-limited', selection, evaluators, evidenceAt, command, reasons },
    reasons,
    command
  }
}

export function applied(state: DeploymentState, event: EventOf<'applied'>): Move {
  const { phase, command } = state
  if (command?.commandId !== event.commandId) {
    return refused(decisionReason('command_not_pending', event.commandId))
  }
  if (canonicalJson(command.next) !== canonicalJson(event.selection)) {
    return refused(decisionReason('selection_mismatch', event.commandId))
  }
  const { selection: known } = state
  const isKnownNewer = known !== null && known.revision > event.selection.revision
  const landed = { selection: isKnownNewer ? known : event.selection, command: null }
  const reasons = [decisionReason('command_applied', event.commandId)]
  return phase === 'starting-limited'
    ? { change: { ...landed, phase: 'limited', trialStartedAt: event.appliedAt }, reasons }
    : {
        change: { ...landed, phase: phase === 'promoting' ? 'promoted' : 'rolled-back' },
        reasons
      }
}

/** Nothing was written. A start or promotion ends; a restore is planned again on what is there. */
export function conflicted(state: DeploymentState, event: EventOf<'conflict'>): Move {
  const { command, phase, deployment } = state
  const { selection, at } = event
  if (command?.commandId !== event.commandId) {
    return refused(decisionReason('command_not_pending', event.commandId))
  }
  // without another write, an earlier command may still land and the fence has to stay
  if (selection.revision === command.expectedRevision) {
    return refused(decisionReason('selection_unchanged', event.commandId))
  }
  if (phase === 'rolling-back') {
    const move = restore(state, selection, at, state.reasons, false)
    return 'change' in move
      ? { ...move, reasons: [decisionReason('selection_conflict', event.commandId)] }
      : move
  }
  const causes = [decisionReason('selection_conflict', event.commandId)]
  // before a promotion was sent, an active candidate is someone else's choice
  const isOurs =
    selection.trialDeploymentId === deployment.id ||
    (phase === 'promoting' && planRestore(state, selection, false).command !== null)
  return isOurs
    ? restore(state, selection, at, causes, false)
    : {
        change: { phase: 'stopped', selection, command: null, stoppedAt: at, reasons: causes },
        reasons: causes
      }
}

/** A start or promotion ends here. A restore is never given up, so it stays to be asked again. */
export function refusedByOwner(state: DeploymentState, event: EventOf<'refused'>): Move {
  return state.command?.commandId !== event.commandId
    ? refused(decisionReason('command_not_pending', event.commandId))
    : state.phase === 'rolling-back'
      ? refused(decisionReason('restore_refused', event.commandId), event.reason)
      : stop(state, event.selection, event.at, [event.reason])
}
