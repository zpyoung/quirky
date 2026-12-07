import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import { buildOwnerConsultContext } from './consult-context-builder'

let sequence = 0

function item(itemId: string, body: AgentJournalItemBody): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, body, sequence, observedAt: sequence }
}

const message = (itemId: string, role: 'user' | 'assistant', text: string) =>
  item(itemId, { kind: 'message', role, blocks: [{ type: 'text', text }] })

const chat = [
  message('m1', 'user', 'Fix the reattach quarantine.'),
  item('t1', {
    kind: 'tool-call',
    name: 'Read',
    input: { file_path: 'src/main/pty/reattach.ts' },
    state: 'completed'
  }),
  message('m2', 'assistant', 'The flag is set after swapPty().'),
  item('c1', {
    kind: 'turn-changes',
    turnId: 'turn-1',
    source: 'edit-tools',
    files: [{ path: 'src/main/pty/reattach.ts', status: 'modified', added: 2, removed: 1 }]
  }),
  message('m3', 'user', 'Move it before the swap.'),
  message('m4', 'assistant', 'Moved it before swapPty().')
]

function build(sinceItemId: string | null) {
  return buildOwnerConsultContext({
    items: chat,
    ownerText: '@@sol is moving the flag inside the lock enough?',
    peer: { agent: 'omp', model: 'sol-1' },
    sinceItemId,
    transcriptPath: '/tmp/consult.md'
  })
}

describe('buildOwnerConsultContext (SC-13)', () => {
  it('sends a new peer the whole chat with tool activity dropped, then the owner message', () => {
    const context = build(null)
    expect(context.text).toContain('Fix the reattach quarantine.')
    expect(context.text).toContain('Moved it before swapPty().')
    expect(context.text).not.toContain('[tool]')
    expect(context.text).not.toContain('reattach.ts (+')
    expect(context.text.indexOf('Moved it before swapPty().')).toBeLessThan(
      context.text.indexOf('is moving the flag inside the lock enough?')
    )
    expect(context.lastContextItemId).toBe('m4')
  })

  it('sends an open peer only what happened after its last consult', () => {
    const context = build('m2')
    expect(context.text).not.toContain('Fix the reattach quarantine.')
    expect(context.text).toContain('Move it before the swap.')
    expect(context.text).toContain('Moved it before swapPty().')
    expect(context.lastContextItemId).toBe('m4')
  })

  it('falls back to the whole chat when the catch-up cursor is gone, as after a rewind', () => {
    expect(build('rewound-away').text).toContain('Fix the reattach quarantine.')
  })
})
