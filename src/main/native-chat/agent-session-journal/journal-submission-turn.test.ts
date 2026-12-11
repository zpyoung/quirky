import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session-journal-types'
import { journalTurnForSubmission } from './journal-submission-turn'

const SEND = agentJournalSubmissionKey('send')
const STEER = agentJournalSubmissionKey('steer')

it('matches the opener through its provider alias and a steer through its explicit scope', () => {
  const items = new Map<string, AgentJournalRenderItem>()
  const itemFences = new Map<string, number>()
  const submissions = new Map<string, AgentJournalSubmission>()
  const state = { items, itemFences, submissions, itemExecutionOwners: new Map<string, number>() }
  function submitted(clientMessageId: string, providerItemId: string | null) {
    submissions.set(clientMessageId, {
      clientMessageId,
      fence: 2,
      payloadFingerprint: clientMessageId,
      dispatchState: 'accepted',
      providerItemId,
      reason: null,
      submittedAt: 1,
      resolvedAt: 2
    })
  }
  function write(
    itemId: string,
    body: AgentJournalRenderItem['body'],
    turnScope?: AgentJournalRenderItem['turnScope'],
    fence = 2,
    agentId?: string
  ) {
    itemFences.set(itemId, fence)
    items.set(itemId, {
      itemId,
      body,
      sequence: items.size + 1,
      revision: 1,
      observedAt: 1,
      ...(turnScope ? { turnScope } : {}),
      ...(agentId ? { agentId } : {})
    })
  }
  const message: AgentJournalMessageItem = { kind: 'message', role: 'user', blocks: [] }
  write('unrelated', {
    kind: 'turn',
    state: 'running',
    turnId: 'unrelated',
    userItemId: 'old-send'
  })
  write(SEND, { ...message, blocks: [{ type: 'text', text: 'Start' }] }, { kind: 'thread' })
  submitted('send', 'provider-echo')
  submitted('steer', null)
  const opener = {
    kind: 'turn',
    state: 'running',
    turnId: 'owned',
    userItemId: 'provider-echo'
  } as const
  write('older-generation', opener, undefined, 1)
  write('subagent-turn', opener, undefined, 2, 'subagent')
  expect(journalTurnForSubmission(state, 'send')).toBeNull()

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
  expect(journalTurnForSubmission(state, 'send')).toEqual({
    turnId: 'owned',
    turnItemId: 'own-turn-item'
  })
  expect(journalTurnForSubmission(state, 'steer')).toEqual({
    turnId: 'owned',
    turnItemId: 'own-turn-item'
  })

  write('conflicting-root', opener)
  expect(journalTurnForSubmission(state, 'send')).toBeNull()
  write(STEER, message, { kind: 'turn', turnItemId: 'older-generation' })
  expect(journalTurnForSubmission(state, 'steer')).toBeNull()
})
