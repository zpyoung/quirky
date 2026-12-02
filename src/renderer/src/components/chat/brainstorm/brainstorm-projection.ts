import type {
  AgentJournalBrainstormStateItem,
  AgentJournalBrainstormStepItem,
  Thread
} from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import {
  BRAINSTORM_STAGES,
  validateBrainstormStep,
  type BrainstormStep,
  type Stage
} from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'

export type BrainstormStepEntry = {
  itemId: string
  revision: number
  body: AgentJournalBrainstormStepItem
}

export type BrainstormView = {
  state: AgentJournalBrainstormStateItem | null
  /** The steps of the current brainstorm, oldest first, each at its newest revision. */
  steps: BrainstormStepEntry[]
  /** The step waiting on the owner, if any. An edit card never counts: it interrupts one. */
  openStep: BrainstormStepEntry | null
}

function isNewer(next: AgentJournalRenderItem, held: AgentJournalRenderItem): boolean {
  return next.revision !== held.revision
    ? next.revision > held.revision
    : next.sequence >= held.sequence
}

/**
 * The newest brainstorm in the journal as the panel, chip and cards read it. A brainstorm's state
 * and steps are revised in place, so only the newest revision of each identity is kept.
 */
export function selectBrainstorm(items: readonly AgentJournalRenderItem[]): BrainstormView {
  let stateItem: (AgentJournalRenderItem & { body: AgentJournalBrainstormStateItem }) | null = null
  for (const item of items) {
    if (item.body.kind === 'brainstorm-state') {
      const held = stateItem
      if (!held || item.sequence >= held.sequence) {
        stateItem = { ...item, body: item.body }
      }
    }
  }
  if (!stateItem) {
    return { state: null, steps: [], openStep: null }
  }
  const brainstormId = stateItem.body.brainstormId
  const byStep = new Map<
    string,
    AgentJournalRenderItem & { body: AgentJournalBrainstormStepItem }
  >()
  for (const item of items) {
    if (item.body.kind !== 'brainstorm-step' || item.body.brainstormId !== brainstormId) {
      continue
    }
    const held = byStep.get(item.body.stepId)
    if (!held || isNewer(item, held)) {
      byStep.set(item.body.stepId, { ...item, body: item.body })
    }
  }
  const steps = [...byStep.values()]
    .sort((left, right) => left.body.stepId.localeCompare(right.body.stepId))
    .map(({ itemId, revision, body }) => ({ itemId, revision, body }))
  let openStep: BrainstormStepEntry | null = null
  for (const entry of steps) {
    if (entry.body.state === 'open' && entry.body.step.kind !== 'edit-card') {
      openStep = entry
    }
  }
  return { state: stateItem.body, steps, openStep }
}

/** The step as a typed value, or null when this build cannot read it and the card falls back to a
 *  plain row. */
export function readBrainstormStep(raw: unknown): BrainstormStep | null {
  const result = validateBrainstormStep(raw)
  return result.ok ? result.step : null
}

/** The rail's stages: `ux-review` appears only once a mock review, a decision or a mock exists. */
export function visibleBrainstormStages(
  state: AgentJournalBrainstormStateItem,
  steps: readonly BrainstormStepEntry[]
): Stage[] {
  const base = state.stages.length > 0 ? state.stages : [...BRAINSTORM_STAGES]
  const hasUxReview =
    state.mocks.length > 0 ||
    state.decisions.some((decision) => decision.stage === 'ux-review') ||
    steps.some((entry) => entry.body.step.kind === 'mock-review')
  return base.filter((stage) => stage !== 'ux-review' || hasUxReview)
}

export function threadFor(
  state: AgentJournalBrainstormStateItem | null,
  blockId: string
): Thread | undefined {
  return state?.threads.find((thread) => thread.blockId === blockId)
}

/** The decision a pending change confirmation is about, if its edit card is open. */
export function decisionsBeingChanged(steps: readonly BrainstormStepEntry[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const entry of steps) {
    const step = entry.body.state === 'open' ? readBrainstormStep(entry.body.step) : null
    if (step?.kind === 'edit-card') {
      ids.add(step.decision_id)
    }
  }
  return ids
}
