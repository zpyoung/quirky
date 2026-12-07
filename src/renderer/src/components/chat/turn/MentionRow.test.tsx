// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { isAdmissibleAgentJournalItemBody } from '../../../../../shared/agent-session-journal-schemas'
import type { AgentJournalMentionItem } from '../../../../../shared/agent-session-mention-item'
import { MentionRow } from './MentionRow'

afterEach(cleanup)

function outgoing(delivery: string): AgentJournalMentionItem {
  const body: unknown = {
    kind: 'mention',
    direction: 'outgoing',
    pingId: 'ping_1764800000000_0000000000000001',
    origin: 'user',
    peer: { handle: 'neon', sessionId: 'qs_b', terminalHandle: null, agent: 'codex', name: null },
    text: 'check the failing test',
    hop: 0,
    delivery
  }
  if (!isAdmissibleAgentJournalItemBody(body) || body.kind !== 'mention') {
    throw new Error('the journal schema refused the mention item')
  }
  return body
}

function renderRow(body: AgentJournalMentionItem) {
  return render(
    <MentionRow item={{ itemId: 'm1', revision: 1, sequence: 1, observedAt: 0, body }} />
  )
}

describe('MentionRow', () => {
  it('says a ping deleted from the queue or dropped unsent was not delivered', () => {
    renderRow(outgoing('undelivered'))
    expect(screen.getByText('· not delivered')).toBeInTheDocument()
  })

  it('admits and draws a status a newer host adds as no status, keeping the ping itself', () => {
    const { container } = renderRow(outgoing('bounced-by-a-newer-host'))
    expect(screen.getByText('check the failing test')).toBeInTheDocument()
    expect(container.textContent).not.toContain('·')
  })
})
