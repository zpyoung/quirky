import {
  agentJournalItemRowOrigin,
  compareAgentJournalPositions
} from '../../../../src/shared/agent-session-journal-position'
import {
  agentJournalLinkageFields,
  isRootAgentJournalItem
} from '../../../../src/shared/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import { BRAINSTORM_MOBILE_INTERACTIVE_MOCK_CAPABILITY } from '../../../../src/shared/agent-session-brainstorm/brainstorm-capability'
import {
  BrainstormAnswer,
  type BrainstormEvent
} from '../../../../src/shared/agent-session-brainstorm/brainstorm-events'
import type {
  AgentJournalBrainstormStateItem,
  Thread
} from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import {
  validateBrainstormStep,
  type BrainstormStep
} from '../../../../src/shared/agent-session-brainstorm/brainstorm-steps'
import type { NativeChatMessage } from '../../../../src/shared/native-chat-types'

/** One `brainstorm-step` journal item, ready to draw. `step` is null when it fails the contract. */
export type MobileBrainstormStepEntry = {
  itemId: string
  stepId: string
  brainstormId: string
  state: 'open' | 'answered' | 'superseded'
  step: BrainstormStep | null
  answer: BrainstormAnswer | null
  /** Every thread the brainstorm holds; a card picks its sections' by block id. */
  threads: readonly Thread[]
}

export type MobileBrainstormSnapshot = {
  /** The newest `brainstorm-state` revision, which carries the decisions and the status. */
  state: AgentJournalBrainstormStateItem | null
  /** Every step item, by the id of the transcript row that stands for it. */
  steps: ReadonlyMap<string, MobileBrainstormStepEntry>
}

const NO_THREADS: readonly Thread[] = []

export const EMPTY_MOBILE_BRAINSTORM_SNAPSHOT: MobileBrainstormSnapshot = {
  state: null,
  steps: new Map()
}

/** The brainstorm's items from the journal. Steps are validated here because the journal arm only
 *  checks their `kind`: a step this build cannot read draws as unavailable and never as a card. */
export function selectMobileBrainstorm(
  items: readonly AgentJournalRenderItem[] | undefined
): MobileBrainstormSnapshot {
  let state: AgentJournalBrainstormStateItem | null = null
  const steps = new Map<string, MobileBrainstormStepEntry>()
  for (const item of items ?? []) {
    const { body } = item
    if (body.kind === 'brainstorm-state') {
      state = body
    } else if (body.kind === 'brainstorm-step') {
      const checked = validateBrainstormStep(body.step)
      const answer = body.answer ? BrainstormAnswer.safeParse(body.answer) : null
      steps.set(item.itemId, {
        itemId: item.itemId,
        stepId: body.stepId,
        brainstormId: body.brainstormId,
        state: body.state,
        step: checked.ok ? checked.step : null,
        answer: answer?.success ? answer.data : null,
        threads: NO_THREADS
      })
    }
  }
  if (state === null && steps.size === 0) {
    return EMPTY_MOBILE_BRAINSTORM_SNAPSHOT
  }
  if (state !== null) {
    for (const [id, entry] of steps) {
      steps.set(id, { ...entry, threads: state.threads })
    }
  }
  return { state, steps }
}

/** The threads pinned to one block, oldest first. */
export function mobileBrainstormBlockThreads(
  threads: readonly Thread[],
  blockId: string
): Thread[] {
  return threads.filter((thread) => thread.blockId === blockId)
}

export function mobileBrainstormHasInteractiveMock(capabilities: readonly string[]): boolean {
  return capabilities.includes(BRAINSTORM_MOBILE_INTERACTIVE_MOCK_CAPABILITY)
}

function stepRowText(entry: MobileBrainstormStepEntry): string {
  return `Brainstorm: ${entry.step?.title ?? 'step unavailable'}`
}

/**
 * The transcript with each brainstorm step standing at its place in the journal, and the text rows
 * a host projects for the brainstorm items removed. A step projects no row of its own, and a settled
 * turn would fold a system row away, so the row renderer draws these rows by id and ignores the fold.
 */
export function withMobileBrainstormRows(
  rows: NativeChatMessage[],
  items: readonly AgentJournalRenderItem[] | undefined,
  snapshot: MobileBrainstormSnapshot
): NativeChatMessage[] {
  if (!items || (snapshot.state === null && snapshot.steps.size === 0)) {
    return rows
  }
  const stateIds = new Set(
    items.flatMap((item) => (item.body.kind === 'brainstorm-state' ? [item.itemId] : []))
  )
  const kept = rows.filter((row) => !snapshot.steps.has(row.id) && !stateIds.has(row.id))
  for (const item of items) {
    const entry = snapshot.steps.get(item.itemId)
    if (!entry || !isRootAgentJournalItem(item)) {
      continue
    }
    const row: NativeChatMessage = {
      ...agentJournalItemRowOrigin(item),
      ...agentJournalLinkageFields(item),
      role: 'system',
      blocks: [{ type: 'text', text: stepRowText(entry) }]
    }
    const position = row.journalPosition
    let lastNotAfter = -1
    let positioned = false
    kept.forEach((each, index) => {
      if (each.journalPosition) {
        positioned = true
        if (!position || compareAgentJournalPositions(each.journalPosition, position) <= 0) {
          lastNotAfter = index
        }
      }
    })
    kept.splice(positioned ? lastNotAfter + 1 : kept.length, 0, row)
  }
  return kept
}

const VERDICT_LABELS = {
  'looks-right': 'Looks right',
  'needs-changes': 'Needs changes',
  skip: 'Skipped',
  'sign-off': 'Signed off',
  changes: 'Changes requested'
} as const

function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** What a settled step reads as on its one collapsed line. */
export function mobileBrainstormAnswerSummary(entry: MobileBrainstormStepEntry): string {
  if (entry.state === 'superseded') {
    return 'Replaced by a newer step'
  }
  const { answer, step } = entry
  if (!answer) {
    return 'Answered'
  }
  switch (answer.kind) {
    case 'questions': {
      const count = Object.keys(answer.answers).length
      return `${count} ${count === 1 ? 'answer' : 'answers'} sent`
    }
    case 'approaches': {
      const picked =
        step?.kind === 'approaches'
          ? step.approaches.find((each) => each.id === answer.pick)?.title
          : undefined
      return `Picked ${picked ?? answer.pick}`
    }
    case 'mock-review':
    case 'design-section':
    case 'spec-review':
      return VERDICT_LABELS[answer.verdict]
    case 'edit-card':
      return 'Resolved'
    case 'hand-off':
      return `${answer.where === 'worktree' ? 'New worktree' : 'This chat'}, ${answer.process}`
  }
}

export function mobileBrainstormCollapsedLine(entry: MobileBrainstormStepEntry): string {
  const title = entry.step?.title ?? 'Step'
  return `${oneLine(title, 48)}: ${mobileBrainstormAnswerSummary(entry)}`
}

/** The compact line an owner action reads as in the transcript, in place of its envelope. */
export function mobileBrainstormEventLabel(event: BrainstormEvent): string {
  switch (event.kind) {
    case 'brainstorm-start':
      return 'Brainstorm: started'
    case 'submit':
      return `Brainstorm: answered step ${event.stepId}`
    case 'comment':
      return 'Brainstorm: comment sent'
    case 'edit-request':
      return 'Brainstorm: change requested'
    case 'edit-decision':
      return `Brainstorm: change ${event.payload.decision === 'confirm' ? 'confirmed' : 'cancelled'}`
    case 'continue':
      return 'Brainstorm: continued without the rest'
    case 'brainstorm-reminder':
      return 'Brainstorm: reminder sent'
    case 'brainstorm-resume':
      return 'Brainstorm: resumed'
    case 'brainstorm-handoff':
      return 'Brainstorm: handed off'
  }
}
