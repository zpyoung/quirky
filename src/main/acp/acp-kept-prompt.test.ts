import { expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemIdentity,
  AgentJournalSubmission
} from '../../shared/agent-session-journal-types'
import { createJournalReducerState } from '../native-chat/agent-session-journal/journal-reducer'
import { structuredAgentSessionCommandTurn } from '../../shared/structured-agent-session-command-turn-identity'
import { createLegacyProviderTimelineIdentityScheme } from '../native-chat/agent-session-timeline/provider-timeline-identity'
import { readAcpKeptPrompt } from './acp-kept-prompt'

const providerSessionId = 'provider-1'
const fence = 7

function fixture() {
  const state = createJournalReducerState('chat-1', 'epoch')
  const load = { state, damage: null, newer: null }
  return {
    read: () => readAcpKeptPrompt(load, fence, providerSessionId),
    submission(
      clientMessageId: string,
      handedOverAt: number,
      dispatchState: AgentJournalSubmission['dispatchState']
    ) {
      state.submissions.set(clientMessageId, {
        clientMessageId,
        handedOverAt,
        fence,
        payloadFingerprint: clientMessageId,
        dispatchState,
        providerItemId: null,
        reason: null,
        submittedAt: handedOverAt - 1,
        resolvedAt: null
      })
    },
    turn(identity: AgentJournalItemIdentity, turnId: string, clientMessageId: string) {
      const itemId = agentJournalItemKey(identity)
      state.itemFences.set(itemId, fence)
      state.items.set(itemId, {
        itemId,
        revision: 1,
        sequence: 3,
        observedAt: 100,
        body: {
          kind: 'turn',
          turnId,
          state: 'running',
          userItemId: agentJournalSubmissionKey(clientMessageId),
          startedAt: 100
        }
      })
    }
  }
}

it('matches the kept prompt to its existing turn rather than a newer queued steer', () => {
  const rig = fixture()
  const identities = createLegacyProviderTimelineIdentityScheme({
    agent: 'grok',
    sessionId: 'chat-1'
  })
  const address = {
    namespace: providerSessionId,
    key: { source: 'provider', value: 'prompt:original' }
  } as const
  const identity = identities.turn(address)
  rig.submission('original', 100, 'accepted')
  rig.submission('steer', 200, 'pending')
  rig.turn(identity, identities.turnId(address), 'original')

  expect(rig.read()).toMatchObject({
    submission: { clientMessageId: 'original' },
    running: { identity, nativeTurn: 'prompt:original', compacting: false }
  })
})

it('keeps a running compact attached to the host-written turn', () => {
  const rig = fixture()
  const turn = structuredAgentSessionCommandTurn('command')
  rig.submission('command', 100, 'accepted')
  rig.turn(turn.identity, turn.turnId, 'command')
  expect(rig.read()).toMatchObject({
    submission: { clientMessageId: 'command' },
    running: { identity: turn.identity, nativeTurn: turn.turnId, compacting: true }
  })
})

it('refuses to guess which of two handed-over sends owns an unopened prompt', () => {
  const rig = fixture()
  rig.submission('first', 100, 'pending')
  rig.submission('second', 200, 'pending')
  expect(rig.read).toThrow('could not be reattached')
})
