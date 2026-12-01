// The owner's answers and edits. Each one is recorded first, then delivered as at most one event
// turn: a draft never produces one.

import type {
  BrainstormAnswer,
  BrainstormOwnerAction
} from '../../../shared/agent-session-brainstorm/brainstorm-events'
import type {
  AgentJournalBrainstormStepItem,
  Decision
} from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { ActiveBrainstorm, BrainstormOwnerActionResult } from './brainstorm-host-types'
import {
  decisionsFromAnswer,
  upsertDecisions,
  withInvalidatedDecisionsOpen,
  withOwnerComment,
  withRailStages
} from './brainstorm-state-transitions'
import type { BrainstormSessionRuntime } from './brainstorm-session-runtime'

const OK: BrainstormOwnerActionResult = { ok: true }
const STALE: BrainstormOwnerActionResult = { ok: false, reason: 'stale-step' }
const NOT_OPEN: BrainstormOwnerActionResult = { ok: false, reason: 'not-open' }

function openStep(
  active: ActiveBrainstorm,
  stepId: string
): AgentJournalBrainstormStepItem | undefined {
  const item = active.steps.get(stepId)
  return item?.state === 'open' ? item : undefined
}

function answered(
  runtime: BrainstormSessionRuntime,
  item: AgentJournalBrainstormStepItem,
  answer: BrainstormAnswer
): AgentJournalBrainstormStepItem {
  return { ...item, state: 'answered', answer, answeredAt: runtime.iso() }
}

async function submit(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm,
  stepId: string,
  answer: BrainstormAnswer
): Promise<BrainstormOwnerActionResult> {
  const item = openStep(active, stepId)
  if (!item) {
    return STALE
  }
  if (item.step.kind === 'edit-card') {
    return NOT_OPEN
  }
  if (item.step.kind !== answer.kind) {
    return STALE
  }
  const settled = answered(runtime, item, answer)
  const answeredDecisions = decisionsFromAnswer(item.step, answer)
  for (const decision of answeredDecisions) {
    active.confirmedEdits?.delete(decision.id)
  }
  active.state = withRailStages(
    {
      ...active.state,
      decisions: upsertDecisions(active.state.decisions, answeredDecisions)
    },
    active.steps.values()
  )
  await runtime.persist(active, [settled])
  runtime.deliver(active, {
    kind: 'submit',
    brainstormId: active.state.brainstormId,
    stepId,
    payload: { answer }
  })
  return OK
}

async function confirmEdit(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm,
  stepId: string,
  decision: 'confirm' | 'cancel'
): Promise<BrainstormOwnerActionResult> {
  const item = openStep(active, stepId)
  if (!item || item.step.kind !== 'edit-card') {
    return STALE
  }
  const { step } = item
  const changed = [answered(runtime, item, { kind: 'edit-card' })]
  if (decision === 'confirm') {
    const target = active.state.decisions.find((each) => each.id === step.decision_id)
    const revised: Decision[] = target ? [{ ...target, value: step.to, status: 'confirmed' }] : []
    active.state = {
      ...active.state,
      decisions: withInvalidatedDecisionsOpen(
        upsertDecisions(active.state.decisions, revised),
        step.invalidates,
        active.steps,
        step.decision_id
      )
    }
    ;(active.confirmedEdits ??= new Set()).add(step.decision_id)
    for (const invalidated of step.invalidates) {
      const redone = invalidated.step_id ? active.steps.get(invalidated.step_id) : undefined
      if (redone?.state === 'answered') {
        changed.push({ ...redone, state: 'superseded' })
      }
    }
  }
  await runtime.persist(active, changed)
  runtime.deliver(active, {
    kind: 'edit-decision',
    brainstormId: active.state.brainstormId,
    stepId,
    payload: { decision }
  })
  return OK
}

async function comment(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm,
  action: Extract<BrainstormOwnerAction, { kind: 'comment' }>
): Promise<BrainstormOwnerActionResult> {
  const { state, threadId } = withOwnerComment(
    active.state,
    action,
    `thread-${runtime.newId().slice(0, 8)}`,
    runtime.iso()
  )
  active.state = state
  await runtime.persist(active)
  runtime.deliver(active, {
    kind: 'comment',
    brainstormId: state.brainstormId,
    payload: { blockId: action.blockId, threadId, text: action.text }
  })
  return { ok: true, threadId }
}

/** Runs one owner action on a brainstorm that has not finished. */
export async function runBrainstormOwnerAction(
  runtime: BrainstormSessionRuntime,
  active: ActiveBrainstorm,
  action: Exclude<BrainstormOwnerAction, { kind: 'resume' }>
): Promise<BrainstormOwnerActionResult> {
  const brainstormId = active.state.brainstormId
  switch (action.kind) {
    case 'submit':
      return submit(runtime, active, action.stepId, action.answer)
    case 'confirm-edit':
      return confirmEdit(runtime, active, action.stepId, action.decision)
    case 'comment':
      return comment(runtime, active, action)
    case 'draft':
      if (!openStep(active, action.stepId)) {
        return STALE
      }
      await runtime.store.writeDraft(active.dir, action.stepId, action.draft)
      return OK
    case 'change':
      if (!active.state.decisions.some((each) => each.id === action.decisionId)) {
        return NOT_OPEN
      }
      runtime.deliver(active, {
        kind: 'edit-request',
        brainstormId,
        payload: {
          decisionId: action.decisionId,
          ...(action.to === undefined ? {} : { to: action.to }),
          ...(action.note === undefined ? {} : { note: action.note })
        }
      })
      return OK
    case 'continue':
      if (active.state.status?.interruptible !== true) {
        return NOT_OPEN
      }
      active.state = { ...active.state, status: { ...active.state.status, interruptible: false } }
      await runtime.persist(active)
      runtime.deliver(active, { kind: 'continue', brainstormId, payload: {} })
      return OK
    case 'remind':
      active.turnsWithoutStep = 1
      if (active.state.stalled) {
        const { stalled: _stalled, ...rest } = active.state
        active.state = rest
        await runtime.persist(active)
      }
      runtime.deliver(active, { kind: 'brainstorm-reminder', brainstormId, payload: {} })
      return OK
  }
}
