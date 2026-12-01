// The brainstorm's state changes that need no IO: what an answer settles, how the rail and the
// mock counts are derived, and where a comment thread lives.

import type {
  BrainstormAnswer,
  BrainstormEvent
} from '../../../shared/agent-session-brainstorm/brainstorm-events'
import {
  parseBrainstormBlockId,
  type AgentJournalBrainstormStateItem,
  type AgentJournalBrainstormStepItem,
  type Decision,
  type Thread
} from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import {
  BRAINSTORM_STAGES,
  type BrainstormQuestion,
  type BrainstormStep,
  type Stage
} from '../../../shared/agent-session-brainstorm/brainstorm-steps'

const TITLE_MAX_LENGTH = 80

export type NewBrainstormFacts = {
  brainstormId: string
  idea: string
  slug: string
  workspaceKind: 'git' | 'folder'
  agentHasQuirk: boolean
}

export function initialBrainstormState(facts: NewBrainstormFacts): AgentJournalBrainstormStateItem {
  return {
    kind: 'brainstorm-state',
    brainstormId: facts.brainstormId,
    title: facts.idea.trim().slice(0, TITLE_MAX_LENGTH),
    slug: facts.slug,
    workspaceKind: facts.workspaceKind,
    agentHasQuirk: facts.agentHasQuirk,
    stage: 'context',
    stages: railStages(false),
    readOnly: true,
    decisions: [],
    threads: [],
    mocks: [],
    done: false
  }
}

/** The rail shows `ux-review` only once the brainstorm has something to review. */
function railStages(uxReviewShown: boolean): Stage[] {
  return BRAINSTORM_STAGES.filter((stage) => stage !== 'ux-review' || uxReviewShown)
}

export function withRailStages(
  state: AgentJournalBrainstormStateItem,
  steps: Iterable<AgentJournalBrainstormStepItem>
): AgentJournalBrainstormStateItem {
  const uxReviewShown =
    state.mocks.length > 0 ||
    state.decisions.some((decision) => decision.stage === 'ux-review') ||
    [...steps].some((item) => item.step.kind === 'mock-review')
  return { ...state, stages: railStages(uxReviewShown) }
}

export function nextStepId(steps: ReadonlyMap<string, unknown>): string {
  const newest = Math.max(0, ...[...steps.keys()].map(Number).filter(Number.isInteger))
  return String(newest + 1).padStart(4, '0')
}

function optionLabels(question: BrainstormQuestion, ids: readonly string[]): string[] {
  const options = 'options' in question ? question.options : []
  return ids.map((id) => options.find((option) => option.id === id)?.label ?? id)
}

/** What the owner's answers to a questions or approaches step settle, for the decisions list. A
 *  skipped or missing answer stays open. */
export function decisionsFromAnswer(step: BrainstormStep, answer: BrainstormAnswer): Decision[] {
  if (step.kind === 'questions' && answer.kind === 'questions') {
    return step.questions.map((question) => {
      const given = answer.answers[question.id]
      const values = [
        ...optionLabels(question, given?.selected ?? []),
        ...(given?.other ? [given.other] : []),
        ...(given?.text ? [given.text] : [])
      ]
      const settled = given?.skipped !== true && values.length > 0
      return {
        id: question.id,
        stage: step.stage,
        area: question.header ?? question.id,
        label: question.prompt,
        value: settled ? values.join(', ') : '',
        status: settled ? 'confirmed' : 'open'
      }
    })
  }
  if (step.kind === 'approaches' && answer.kind === 'approaches') {
    const picked = step.approaches.find((approach) => approach.id === answer.pick)
    return [
      {
        id: 'approach',
        stage: step.stage,
        area: 'Approach',
        label: 'Approach',
        value: picked?.title ?? answer.pick,
        status: 'confirmed'
      }
    ]
  }
  return []
}

/** Incoming decisions replace the ones with the same id and add the rest. */
export function upsertDecisions(
  current: readonly Decision[],
  incoming: readonly Decision[]
): Decision[] {
  const replaced = new Map(incoming.map((decision) => [decision.id, decision]))
  const kept = current.map((decision) => replaced.get(decision.id) ?? decision)
  const known = new Set(current.map((decision) => decision.id))
  return [...kept, ...incoming.filter((decision) => !known.has(decision.id))]
}

/** The ids of confirmed decisions that `incoming` would change in value or status. */
export function confirmedDecisionsChangedBy(
  current: readonly Decision[],
  incoming: readonly Decision[]
): string[] {
  const proposed = new Map(incoming.map((decision) => [decision.id, decision]))
  return current
    .filter((decision) => {
      const next = proposed.get(decision.id)
      return (
        decision.status === 'confirmed' &&
        next !== undefined &&
        (next.value !== decision.value || next.status !== decision.status)
      )
    })
    .map((decision) => decision.id)
}

/**
 * Reopens the decisions an edit makes obsolete: those an invalidated step settled, and those an
 * invalidated entry names by id, label or area. The decision being edited is never reopened.
 */
export function withInvalidatedDecisionsOpen(
  decisions: readonly Decision[],
  invalidates: readonly { label: string; step_id?: string | undefined }[],
  steps: ReadonlyMap<string, AgentJournalBrainstormStepItem>,
  editedId: string
): Decision[] {
  const obsolete = new Set<string>()
  for (const entry of invalidates) {
    const settled = entry.step_id ? steps.get(entry.step_id) : undefined
    if (settled?.answer) {
      for (const decision of decisionsFromAnswer(settled.step, settled.answer)) {
        obsolete.add(decision.id)
      }
    }
    for (const decision of decisions) {
      if (
        decision.id === entry.label ||
        decision.label === entry.label ||
        decision.area === entry.label
      ) {
        obsolete.add(decision.id)
      }
    }
  }
  obsolete.delete(editedId)
  return decisions.map((decision) =>
    obsolete.has(decision.id) ? { ...decision, status: 'open' as const } : decision
  )
}

function listLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

function fieldOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.entries(value).find(([name]) => name === key)?.[1]
    : undefined
}

/** Screen, state and gap counts of an agent's inventory, which is either a list of screens or an
 *  object holding `screens` and `gaps`. Whatever it lacks counts as none. */
export function mockCounts(inventory: unknown): { screens: number; states: number; gaps: number } {
  const screens = Array.isArray(inventory) ? inventory : fieldOf(inventory, 'screens')
  const list = Array.isArray(screens) ? screens : []
  const perScreenGaps = list.reduce<number>(
    (sum, screen) => sum + listLength(fieldOf(screen, 'gaps')),
    0
  )
  return {
    screens: list.length,
    states: list.reduce<number>((sum, screen) => sum + listLength(fieldOf(screen, 'states')), 0),
    gaps: listLength(fieldOf(inventory, 'gaps')) + perScreenGaps
  }
}

export function withMock(
  state: AgentJournalBrainstormStateItem,
  version: number,
  inventory: unknown
): AgentJournalBrainstormStateItem {
  const others = state.mocks.filter((mock) => mock.version !== version)
  const mocks = [...others, { version, ...mockCounts(inventory) }].sort(
    (left, right) => left.version - right.version
  )
  return { ...state, mocks }
}

export type OwnerComment = { blockId: string; text: string; threadId?: string }

/** The thread a comment joins, created on its block when it names none or an unknown one. */
export function withOwnerComment(
  state: AgentJournalBrainstormStateItem,
  comment: OwnerComment,
  newThreadId: string,
  at: string
): { state: AgentJournalBrainstormStateItem; threadId: string } {
  const message = { from: 'owner' as const, text: comment.text, at }
  const existing = state.threads.find((thread) => thread.id === comment.threadId)
  if (existing) {
    const threads = state.threads.map((thread) =>
      thread.id === existing.id ? { ...thread, messages: [...thread.messages, message] } : thread
    )
    return { state: { ...state, threads }, threadId: existing.id }
  }
  const parsed = parseBrainstormBlockId(comment.blockId)
  const created: Thread = {
    id: newThreadId,
    blockId: comment.blockId,
    ...(parsed?.kind === 'step' ? { stepId: parsed.stepId } : {}),
    messages: [message]
  }
  return { state: { ...state, threads: [...state.threads, created] }, threadId: created.id }
}

export function withAgentReply(
  state: AgentJournalBrainstormStateItem,
  threadId: string,
  text: string,
  resolution: Thread['resolution'],
  at: string
): AgentJournalBrainstormStateItem | null {
  if (!state.threads.some((thread) => thread.id === threadId)) {
    return null
  }
  const threads = state.threads.map((thread) =>
    thread.id === threadId
      ? {
          ...thread,
          messages: [...thread.messages, { from: 'agent' as const, text, at }],
          ...(resolution ? { resolution } : {})
        }
      : thread
  )
  return { ...state, threads }
}

export function resumeSnapshot(
  state: AgentJournalBrainstormStateItem,
  steps: Iterable<AgentJournalBrainstormStepItem>
): Extract<BrainstormEvent, { kind: 'brainstorm-resume' }>['payload']['snapshot'] {
  const open = [...steps].find((item) => item.state === 'open' && item.step.kind !== 'edit-card')
  return {
    stage: state.stage,
    decisions: state.decisions,
    ...(open ? { openStepId: open.stepId } : {}),
    ...(state.specPath ? { specPath: state.specPath } : {})
  }
}

export function openStepOf(
  steps: Iterable<AgentJournalBrainstormStepItem>,
  edit: boolean
): AgentJournalBrainstormStepItem | undefined {
  return [...steps].find(
    (item) => item.state === 'open' && (item.step.kind === 'edit-card') === edit
  )
}
