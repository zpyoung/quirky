import { expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import {
  attach,
  CALLER,
  envelope,
  hostTestState
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-harness'
import {
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestMessage
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { avatarConversationContinuity } from './avatar-conversation-continuity'
import { AVATAR_TOOL_FULL_NAME } from './avatar-launch-binding'

it('reads the real host journal after a clear, retaining user provenance and launch receipts', async () => {
  await attach()
  const { host } = hostTestState()
  const journal = await host.conversationJournal(HOST_TEST_SESSION)
  for (const [text, userSend] of [
    ['Search both digest repos and merge ShopScout after review', true],
    ['HOST_INBOX_WAKE', false]
  ] as const) {
    const body = hostTestMessage(text)
    expect(
      await host.send(CALLER, {
        envelope: envelope('agentSession.send', { body }),
        body,
        ...(userSend ? { userSend: true } : {})
      })
    ).toMatchObject({ ok: true })
  }
  await vi.waitFor(() => {
    expect(journal.submissions()).toHaveLength(2)
    expect(
      journal.submissions().every((submission) => submission.dispatchState === 'accepted')
    ).toBe(true)
  })
  await journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal: 100 },
    {
      kind: 'tool-call',
      name: AVATAR_TOOL_FULL_NAME,
      state: 'completed',
      input: {
        verb: 'agent.launch',
        args: { worktree: 'digest-search', prompt: 'Search both repos' }
      },
      output: {
        head: '{"sessionId":"existing-search-agent"}',
        byteLength: 37,
        digest: 'fixture',
        truncated: false
      }
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  expect(
    await host.conversationCommand(CALLER, {
      command: 'clear',
      envelope: envelope('agentSession.conversationCommand', { command: 'clear' })
    })
  ).toMatchObject({ ok: true })

  const continuity = await avatarConversationContinuity(host, HOST_TEST_SESSION)
  expect(continuity).toContain('Search both digest repos and merge ShopScout after review')
  expect(continuity).toContain('existing-search-agent')
  expect(continuity).toContain('digest-search')
  expect(continuity).not.toContain('HOST_INBOX_WAKE')
})
