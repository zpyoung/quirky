import { describe, expect, it, vi } from 'vitest'
import { agentSessionFailureWords } from '../../../src/shared/agent-session-failure-words'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { rpcFail } from '../test-support/rpc-test-client'
import { ANSWERED_PROMPT_ITEMS } from './mobile-native-chat-answered-prompts.test-fixture'
import { journalSnapshot, structuredSessionHost } from './mobile-structured-session.test-fixture'

const SCOPE = { kind: 'turn' as const, turnItemId: 'turn-1' }
const CUT_TURN: AgentJournalRenderItem[] = [
  {
    itemId: 'user-1',
    revision: 0,
    sequence: 1,
    observedAt: 1,
    turnScope: { kind: 'thread' },
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'long job' }] }
  },
  {
    itemId: 'turn-1',
    revision: 1,
    sequence: 2,
    observedAt: 2,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'turn',
      turnId: 'turn-1',
      userItemId: 'user-1',
      state: 'interrupted',
      startedAt: 2,
      completedAt: 9
    }
  },
  {
    itemId: 'reply-1',
    revision: 0,
    sequence: 3,
    observedAt: 3,
    turnScope: SCOPE,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'half' }] }
  }
]

function retry(sequence: number, attempt: number): AgentJournalRenderItem {
  return {
    itemId: `retry-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'status',
      tone: 'warning',
      ...agentSessionFailureWords(
        {
          kind: 'providerRetrying',
          detail: { text: `Reconnecting... ${attempt}/5`, audience: 'person' },
          retry: { cause: 'stream disconnected before completion' }
        },
        { surface: 'row', agentName: 'Codex' }
      )
    }
  }
}

async function mountTranscript(agent: string, items: AgentJournalRenderItem[]) {
  return structuredSessionHost().mount({ agent }, journalSnapshot(items, items.length))
}

describe('useMobileStructuredAgentSession transcript', () => {
  it('subscribes when an older host refuses the hold, and shows the transcript (P2-24)', async () => {
    const host = structuredSessionHost({
      'agentSession.hold': rpcFail('Codex could not start.', 'agent_session_owner_restart_failed')
    })
    const hook = await host.mount(
      {},
      journalSnapshot(
        [
          {
            itemId: 'msg-1',
            revision: 1,
            sequence: 1,
            observedAt: 10,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'still here' }] }
          }
        ],
        1
      )
    )

    expect(host.subscribe).toHaveBeenCalledWith(
      'agentSession.subscribe',
      { sessionId: 'session-1' },
      expect.any(Function)
    )
    await vi.waitFor(() => expect(hook.current.session.messages.length).toBeGreaterThan(0))
    expect(hook.current.session.status).not.toBe('error')
  })

  it('draws one row for a run of provider retries, with what failed on its second line', async () => {
    const hook = await mountTranscript('codex', [retry(1, 1), retry(2, 2), retry(3, 3)])

    expect(hook.current.session.messages.map((message) => message.blocks)).toEqual([
      [
        expect.objectContaining({
          type: 'text',
          text: 'Codex is retrying: Reconnecting... 3/5.\nstream disconnected before completion'
        })
      ]
    ])
  })

  it('shows a cut turn no row explains with the one notice desktop shows, in that turn', async () => {
    const hook = await mountTranscript('codex', CUT_TURN)

    await vi.waitFor(() =>
      expect(hook.current.session.messages.at(-1)).toMatchObject({
        role: 'system',
        blocks: [
          {
            text: 'Codex stopped while this response was in progress. You can continue in this conversation.',
            tone: 'error'
          }
        ]
      })
    )
    // The turn bars place rows by the same items, so the notice joins the cut turn.
    expect(hook.current.turnJournal.items.at(-1)).toMatchObject({ turnScope: SCOPE })
  })

  it('draws an answered approval and question as receipts, never as their raw tool lines', async () => {
    const hook = await mountTranscript('claude', ANSWERED_PROMPT_ITEMS)
    await vi.waitFor(() => expect(hook.current.session.messages.length).toBeGreaterThan(0))

    const { session, receipts } = hook.current
    expect(
      session.messages.some((message) =>
        message.blocks.some(
          (block) => block.type === 'tool-call' && block.name === 'AskUserQuestion'
        )
      )
    ).toBe(false)
    expect(session.messages.flatMap((message) => receipts.get(message.id)?.kind ?? [])).toEqual([
      'approval',
      'question'
    ])
  })
})
