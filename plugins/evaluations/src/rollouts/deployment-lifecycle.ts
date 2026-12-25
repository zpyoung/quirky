import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { DeploymentEvent } from './deployment-events'
import { isStale, retarget, selectionProblems, type Move } from './deployment-move'
import type { Deployment } from './deployment-record'
import {
  applied,
  conflicted,
  recordApproval,
  refusedByOwner,
  startLimited,
  startShadow
} from './deployment-start'
import { openDeployment, type DeploymentState } from './deployment-state'
import {
  check,
  edited,
  endByActor,
  promote,
  recordAssignment,
  recordOutcomes
} from './deployment-trial'
import type { SelectionCommand } from './selection-command'

export type DeploymentOutcome =
  | { ok: true; replayed?: true; reasons: DecisionReason[] }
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
    case 'refused':
      return refusedByOwner(state, event)
    case 'assigned':
      return recordAssignment(state, event)
    case 'outcomes':
      return recordOutcomes(state, event)
    case 'restore-target':
      return retarget(state, event)
    case 'check':
      return check(state, event)
    case 'promote':
      return promote(state, event)
    case 'edited':
      return edited(state, event)
    case 'rollback':
    case 'disable':
    case 'cancel':
      return endByActor(state, event)
  }
}

/** Time, money, approvals and providers end a deployment whatever became of the selection. */
function stopAnyway(
  state: DeploymentState,
  event: DeploymentEvent,
  problems: DecisionReason[]
): Move {
  const { selection } = state
  const move =
    event.type === 'check' && selection && isStale(problems)
      ? decide(state, { ...event, selection })
      : null
  return move && 'change' in move && move.change.phase ? move : { refused: problems }
}

/** A refused event changes nothing. An equal event returns what it did. */
export function foldDeployment(state: DeploymentState, event: DeploymentEvent): DeploymentStep {
  const refuse = (reasons: DecisionReason[]): DeploymentStep => ({
    state,
    outcome: { ok: false, reasons },
    command: null
  })
  const earlier = state.history.find((entry) => entry.event.eventId === event.eventId)
  if (earlier) {
    const { reasons, command } = earlier
    return canonicalJson(earlier.event) === canonicalJson(event)
      ? {
          state,
          outcome: { ok: true, replayed: true, reasons },
          command: command?.commandId === state.command?.commandId ? state.command : null
        }
      : refuse([decisionReason('event_conflict', event.eventId)])
  }
  const problems = selectionProblems(state, event)
  const move = problems.length > 0 ? stopAnyway(state, event, problems) : decide(state, event)
  if ('refused' in move) {
    return refuse(move.refused)
  }
  if ('unchanged' in move) {
    return {
      state,
      outcome: {
        ok: true,
        ...(move.isReplay ? { replayed: true } : {}),
        reasons: move.unchanged
      },
      command: null
    }
  }
  const { change, reasons, command = null } = move
  const next = { ...state, ...change }
  return {
    state: {
      ...next,
      history: [...state.history, { event, from: state.phase, to: next.phase, reasons, command }]
    },
    outcome: { ok: true, reasons },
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
