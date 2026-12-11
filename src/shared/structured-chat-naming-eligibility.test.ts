import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem, AgentJournalSnapshot } from './agent-session-journal-types'
import { agentJournalSubmissionKey } from './agent-session-journal-item-key'
import { formatAgentMentionTurn } from './agent-mention-turn-text'
import { formatScreenContextEnvelope } from './avatar/avatar-envelopes'
import { firstStructuredChatNamingPrompt } from './structured-chat-naming-eligibility'
import { firstStructuredAgentSessionPrompt } from './structured-agent-session-first-prompt'
import { projectStructuredAgentSessionStatusSummary } from './structured-agent-session-projection'

function message(
  text: string,
  overrides: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  return {
    itemId: agentJournalSubmissionKey('first'),
    sequence: 1,
    revision: 1,
    observedAt: 200,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
    ...overrides
  }
}

function snapshot(): AgentJournalSnapshot {
  return {
    sessionId: 'chat',
    cursor: { epoch: 'epoch', sequence: 1 },
    items: [message('Repair login')],
    submissions: [
      {
        clientMessageId: 'first',
        fence: 1,
        payloadFingerprint: 'payload',
        dispatchState: 'pending',
        providerItemId: null,
        reason: null,
        submittedAt: 200,
        resolvedAt: null
      }
    ]
  }
}

describe('first-turn chat naming eligibility', () => {
  it('names the chat from what was asked, never the screen context sent with it', () => {
    const envelope = formatScreenContextEnvelope({
      windowId: 'window-1',
      label: 'refactor-invoices · billing-api',
      view: 'terminal',
      worktreeId: 'wt-billing',
      hostId: 'local',
      tab: null,
      file: null
    })
    const state = snapshot()
    state.items[0] = message(`${envelope}\nStart the invoice rounding fix`)
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Start the invoice rounding fix')
    state.items[0] = message(envelope)
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
  })

  it('ignores an attributed ping without treating the same literal user text as a ping', () => {
    const state = snapshot()
    const text = 'Check the invoice rounding rules'
    const pingId = 'ping_abcdefgh'
    const wrapped = formatAgentMentionTurn({
      sender: { handle: 'alpha', agent: 'claude', name: null, kind: 'structured' },
      pingId,
      origin: 'user',
      replyTo: null,
      text
    })
    const ping = message(wrapped, {
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: wrapped }],
        from: {
          kind: 'agent',
          senders: [],
          orchestration: {
            message: 'ping',
            pingId,
            replyTo: null,
            hop: 1,
            origin: 'user',
            handle: 'alpha'
          }
        }
      }
    })

    state.items[0] = ping
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
    expect(firstStructuredAgentSessionPrompt(state.items)).toBe('')
    expect(projectStructuredAgentSessionStatusSummary(state.items).latestPrompt).toBe('')
    state.items[0] = message(wrapped)
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe(wrapped)

    // An older attributed ping does not take the first-user slot; the user submission still
    // needs the current host's exact receipt. The ping can also stay newest in the preview.
    const real = message('Repair login', { sequence: 2 })
    state.items = [{ ...ping, itemId: 'provider-ping' }, real]
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Repair login')
    expect(firstStructuredChatNamingPrompt(state, 201)).toBe('')
    expect(firstStructuredAgentSessionPrompt(state.items)).toBe('Repair login')
    expect(
      projectStructuredAgentSessionStatusSummary([
        real,
        { ...ping, itemId: 'later-ping', sequence: 3 }
      ]).latestPrompt
    ).toBe('Repair login')
  })

  it('allows an admitted pending send or its accepted provider echo', () => {
    const state = snapshot()
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Repair login')
    state.items[0] = message('Repair login', { itemId: 'provider-message' })
    state.submissions = state.submissions.map((send) => ({
      ...send,
      dispatchState: 'accepted',
      providerItemId: 'provider-message'
    }))
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Repair login')
  })

  it('expires when a second root user message exists', () => {
    const state = snapshot()
    state.items.push(message('Second turn', { itemId: 'second' }))
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
  })

  it('does not promote later prose after an empty first message', () => {
    const state = snapshot()
    state.items[0] = message('')
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
    state.items.push(message('Second turn', { itemId: 'second' }))
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
  })

  it('ignores commands, assistant output, and child messages when counting user inputs', () => {
    const state = snapshot()
    state.items.push(message('Child', { agentId: 'child', itemId: 'child' }))
    state.items.push(
      message('Assistant', {
        itemId: 'assistant',
        body: { kind: 'message', role: 'assistant', blocks: [] }
      })
    )
    state.items.push(
      message('/compact', {
        itemId: 'command',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: '/compact' }],
          command: { name: 'compact' }
        }
      })
    )
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Repair login')
  })

  it('does nothing without a root user message or matching submission', () => {
    const state = snapshot()
    state.items = []
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
    state.items = [message('Repair login')]
    state.submissions = []
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
    state.submissions = snapshot().submissions.map((send) => ({
      ...send,
      clientMessageId: 'other'
    }))
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
  })

  it('does not retry a first turn submitted before this host run', () => {
    const state = snapshot()
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Repair login')
    expect(firstStructuredChatNamingPrompt(state, 201)).toBe('')
    expect(firstStructuredChatNamingPrompt(state, 300)).toBe('')
  })

  it('skips recovered submissions even if their clock appears new', () => {
    const state = snapshot()
    state.submissions = state.submissions.map((send) => ({ ...send, recovered: true }))
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
  })

  it.each(['rejected', 'unknown'] as const)('skips %s dispatches', (dispatchState) => {
    const state = snapshot()
    state.submissions = state.submissions.map((send) => ({ ...send, dispatchState }))
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('')
  })

  it.each(['completed', 'interrupted', 'unverifiable'] as const)(
    'keeps a captured first working event eligible after a %s first turn',
    (turnState) => {
      const state = snapshot()
      state.items.push(
        message('', {
          itemId: 'turn',
          body: {
            kind: 'turn',
            turnId: 'turn',
            userItemId: agentJournalSubmissionKey('first'),
            state: turnState
          }
        })
      )
      expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Repair login')
    }
  )

  it('does not cancel a captured first working event for a settled legacy lifecycle row', () => {
    const state = snapshot()
    state.items[0] = message('Repair login', { turnScope: { kind: 'turn', turnItemId: 'turn' } })
    state.items.push(
      message('', {
        itemId: 'turn',
        body: {
          kind: 'status',
          text: 'Finished',
          turnLifecycle: { turnId: 'turn', state: 'completed' }
        }
      })
    )
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Repair login')
  })

  it('allows a running first turn and ignores a settled child turn', () => {
    const state = snapshot()
    state.items.push(
      message('', {
        itemId: 'turn',
        body: {
          kind: 'turn',
          turnId: 'turn',
          userItemId: agentJournalSubmissionKey('first'),
          state: 'running'
        }
      })
    )
    state.items.push(
      message('', {
        itemId: 'child-turn',
        agentId: 'child',
        body: {
          kind: 'turn',
          turnId: 'child-turn',
          userItemId: agentJournalSubmissionKey('first'),
          state: 'completed'
        }
      })
    )
    expect(firstStructuredChatNamingPrompt(state, 100)).toBe('Repair login')
  })
})
