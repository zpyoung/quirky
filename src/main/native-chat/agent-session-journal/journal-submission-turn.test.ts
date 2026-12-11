import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import { journalTurnIdForSubmission } from './journal-submission-turn'

const SEND = agentJournalSubmissionKey('send')
const STEER = agentJournalSubmissionKey('steer')

it('matches the opener through its provider alias and a steer through its explicit scope', () => {
  const items = new Map<string, AgentJournalRenderItem>()
  function write(
    itemId: string,
    body: AgentJournalRenderItem['body'],
    turnScope?: AgentJournalRenderItem['turnScope']
  ) {
    items.set(itemId, {
      itemId,
      body,
      sequence: items.size + 1,
      revision: 1,
      observedAt: 1,
      ...(turnScope ? { turnScope } : {})
    })
  }
  const message = { kind: 'message', role: 'user', blocks: [] } as const
  write('unrelated', {
    kind: 'turn',
    state: 'running',
    turnId: 'unrelated',
    userItemId: 'old-send'
  })
  write(SEND, { ...message, blocks: [{ type: 'text', text: 'Start' }] }, { kind: 'thread' })
  const state = { items, aliases: new Map([['provider-echo', SEND]]) }
  expect(journalTurnIdForSubmission(state, 'send')).toBeNull()

  write('own-turn-item', {
    kind: 'turn',
    state: 'running',
    turnId: 'owned',
    userItemId: 'provider-echo'
  })
  write(
    STEER,
    { ...message, blocks: [{ type: 'text', text: 'Adjust' }] },
    { kind: 'turn', turnItemId: 'own-turn-item' }
  )
  expect(journalTurnIdForSubmission(state, 'send')).toBe('owned')
  expect(journalTurnIdForSubmission(state, 'steer')).toBe('owned')
})
