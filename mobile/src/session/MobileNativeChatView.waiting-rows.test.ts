import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import {
  installChatViewHooks,
  list,
  listIds,
  render
} from './MobileNativeChatView.harness.test-fixture'

installChatViewHooks()

function user(id: string, text: string, queued = false): NativeChatMessage {
  return {
    id,
    role: 'user',
    blocks: [{ type: 'text', text }],
    timestamp: 1,
    source: 'hook',
    ...(queued ? { queued: true as const } : {})
  }
}

function row(itemId: string, sequence: number, body: AgentJournalRenderItem['body']) {
  return {
    itemId,
    revision: 0,
    sequence,
    observedAt: sequence,
    turnScope: { kind: 'thread' as const },
    body
  }
}

async function renderView(
  folded: NativeChatMessage[],
  items: AgentJournalRenderItem[]
): Promise<{ listed: string[]; footer: string[] }> {
  await render({
    folded,
    structuredActivityUi: true,
    agentWorking: true,
    turnJournal: { items, submissions: [] }
  })
  let footer: ReactTestRenderer | null = null
  act(() => {
    footer = create(list().props.ListFooterComponent)
  })
  const drawn = footer!.root
    .findAll((node) => String(node.type) === 'LiveStatus' || String(node.type) === 'ChatMessage')
    .map((node) => (String(node.type) === 'LiveStatus' ? 'status' : node.props.message.id))
  act(() => footer!.unmount())
  return { listed: listIds(), footer: drawn }
}

it('draws a message waiting behind a running /compact after the live status, not in the list', async () => {
  const drawn = await renderView(
    [user('compact', '/compact'), user('held', 'Say DONE', true)],
    [
      row('compact', 1, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '/compact' }],
        command: { name: 'compact' }
      }),
      row('command-turn', 2, {
        kind: 'turn',
        turnId: 'compact:1',
        state: 'running',
        userItemId: 'compact',
        startedAt: 1
      }),
      row('held', 3, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Say DONE' }]
      })
    ]
  )

  expect(drawn).toEqual({ listed: ['compact'], footer: ['status', 'held'] })
})

it('keeps a steer on its way into an ordinary running turn in the list, above the live status', async () => {
  const drawn = await renderView(
    [user('ask', 'List three fruits'), user('steer', 'Make it four', true)],
    [
      row('ask', 1, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'List three fruits' }]
      }),
      row('turn', 2, {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'running',
        userItemId: 'ask',
        startedAt: 1
      }),
      row('steer', 3, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Make it four' }]
      })
    ]
  )

  expect(drawn).toEqual({ listed: ['ask', 'steer'], footer: ['status'] })
})
