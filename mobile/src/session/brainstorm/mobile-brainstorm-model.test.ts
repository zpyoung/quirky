import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../src/shared/native-chat-types'
import {
  mobileBrainstormCollapsedLine,
  selectMobileBrainstorm,
  withMobileBrainstormRows
} from './mobile-brainstorm-model'

const BRAINSTORM_ID = '00000000-0000-4000-8000-000000000001'

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalRenderItem['body']
): AgentJournalRenderItem {
  return { itemId, revision: 0, sequence, observedAt: sequence, body }
}

function row(id: string, sequence: number): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text: id }],
    timestamp: sequence,
    source: 'transcript',
    journalPosition: { sequence, index: 0 }
  }
}

const doneStep = { v: 1, kind: 'done', stage: 'hand-off', title: 'All set', message_md: 'Done.' }

/** The journal arm checks only a step's `kind`, so a test can hand it a step that breaks the contract. */
function stepItem(itemId: string, sequence: number, step: unknown, state: 'open' | 'answered') {
  const body: AgentJournalRenderItem['body'] = JSON.parse(
    JSON.stringify({
      kind: 'brainstorm-step',
      brainstormId: BRAINSTORM_ID,
      stepId: itemId,
      step,
      state
    })
  )
  return item(itemId, sequence, body)
}

describe('selectMobileBrainstorm', () => {
  it('reads an invalid step as unavailable instead of drawing a card', () => {
    const snapshot = selectMobileBrainstorm([
      stepItem('s1', 1, doneStep, 'open'),
      stepItem('s2', 2, { v: 1, kind: 'questions', title: 'No questions' }, 'open')
    ])

    expect(snapshot.steps.get('s1')?.step?.kind).toBe('done')
    expect(snapshot.steps.get('s2')?.step).toBeNull()
  })

  it('collapses an answered step to one line naming the answer', () => {
    const answered = selectMobileBrainstorm([stepItem('s1', 1, doneStep, 'answered')]).steps.get(
      's1'
    )

    expect(answered && mobileBrainstormCollapsedLine(answered)).toBe('All set: Answered')
  })
})

describe('withMobileBrainstormRows', () => {
  it('stands each step at its journal place and drops the text rows a host projects for it', () => {
    const items = [
      item('m1', 1, { kind: 'message', role: 'assistant', blocks: [] }),
      stepItem('s1', 2, doneStep, 'open'),
      item('m2', 3, { kind: 'message', role: 'assistant', blocks: [] })
    ]
    const snapshot = selectMobileBrainstorm(items)

    const rows = withMobileBrainstormRows(
      [row('m1', 1), row('s1', 2), row('m2', 3)],
      items,
      snapshot
    )

    expect(rows.map((each) => each.id)).toEqual(['m1', 's1', 'm2'])
    expect(rows[1]?.blocks).toEqual([{ type: 'text', text: 'Brainstorm: All set' }])
  })

  it('leaves a chat without a brainstorm untouched', () => {
    const rows = [row('m1', 1)]

    expect(withMobileBrainstormRows(rows, [], selectMobileBrainstorm([]))).toBe(rows)
  })
})
