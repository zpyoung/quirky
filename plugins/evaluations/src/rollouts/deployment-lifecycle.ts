import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { DeploymentEvent } from './deployment-events'
import { selectionProblems, type Move } from './deployment-move'
import type { Deployment } from './deployment-record'
import { applied, conflicted, recordApproval, startLimited, startShadow } from './deployment-start'
import { openDeployment, type DeploymentState } from './deployment-state'
import { assign, check, endByActor, promote, recordOutcome } from './deployment-trial'
import type { Assignment } from './run-assignment'
import type { SelectionCommand } from './selection-command'

export type DeploymentOutcome =
  | { ok: true; replayed?: true; assignment: Assignment | null; reasons: DecisionReason[] }
  | { ok: false; reasons: DecisionReason[] }

export type DeploymentStep = {
  state: DeploymentState
  outcome: DeploymentOutcome
  /** Send it to the execution owner, which alone may apply it. */
  command: SelectionCommand | null
}

function decide(state: DeploymentState, event: DeploymentEvent): Move {
  switch (event.type) {
    case 'approve':
      return recordApproval(state, event.approval, event.at)
    case 'start-shadow':
      return startShadow(state, event)
    case 'start-limited':
      return startLimited(state, event)
    case 'applied':
      return applied(state, event)
    case 'conflict':
      return conflicted(state, event)
    case 'assign':
      return assign(state, event)
    case 'outcome':
      return recordOutcome(state, event)
    case 'check':
      return check(state, event)
    case 'promote':
      return promote(state, event)
    case 'rollback':
    case 'disable':
    case 'cancel':
      return endByActor(state, event)
  }
}

/** A refused event changes nothing. An equal event returns what it did, with the run's assignment of now. */
export function foldDeployment(state: DeploymentState, event: DeploymentEvent): DeploymentStep {
  const refuse = (reasons: DecisionReason[]): DeploymentStep => ({
    state,
    outcome: { ok: false, reasons },
    command: null
  })
  const earlier = state.history.find((entry) => entry.event.eventId === event.eventId)
  if (earlier) {
    const { assignment, reasons, command } = earlier
    const current = state.assignments.find(({ runId }) => runId === assignment?.runId)
    return canonicalJson(earlier.event) === canonicalJson(event)
      ? {
          state,
          outcome: {
            ok: true,
            replayed: true,
            assignment: current ?? assignment,
            reasons: current?.reasons ?? reasons
          },
          command: command?.commandId === state.command?.commandId ? state.command : null
        }
      : refuse([decisionReason('event_conflict', event.eventId)])
  }
  // a confirmation is checked against the command it answers, so it may arrive after newer reads
  const problems =
    'selection' in event && event.type !== 'applied'
      ? selectionProblems(state, event.selection)
      : []
  if (problems.length > 0) {
    return refuse(problems)
  }
  const move = decide(state, event)
  if ('refused' in move) {
    return refuse(move.refused)
  }
  if ('unchanged' in move) {
    return {
      state,
      outcome: {
        ok: true,
        ...(move.isReplay ? { replayed: true } : {}),
        assignment: move.assignment ?? null,
        reasons: move.unchanged
      },
      command: null
    }
  }
  const { change, reasons, command = null, assignment = null } = move
  const next = { ...state, ...change }
  return {
    state: {
      ...next,
      history: [
        ...state.history,
        { event, from: state.phase, to: next.phase, reasons, command, assignment }
      ]
    },
    outcome: { ok: true, assignment, reasons },
    command
  }
}

/** Null when the history doesn't belong to the deployment or was altered. */
export function replayDeployment(
  deployment: Deployment,
  events: readonly DeploymentEvent[]
): DeploymentState | null {
  const opened = openDeployment(deployment, [])
  return events.reduce<DeploymentState | null>(
    (state, event) => {
      const step = state && foldDeployment(state, event)
      return step?.outcome.ok && !step.outcome.replayed ? step.state : null
    },
    opened.ok ? opened.state : null
  )
}
