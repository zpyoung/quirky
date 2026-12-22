import { act } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { RpcClient } from '../transport/rpc-client'
import { foldMobileNativeChatMessages } from './mobile-native-chat-render-data'
import { useMobileNativeChatMessageDetail } from './use-mobile-native-chat-message-detail'

const reads = vi.hoisted(() => vi.fn())
vi.mock('./mobile-native-chat-item-read', () => ({ readMobileNativeChatItem: reads }))
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC is mocked; only this client's object identity is used.
const source = { client: {} as RpcClient, sessionId: 'session' }
it('prepares full raw user rows with their neighboring images and fences late same-head detail', async () => {
  const row = (id: string, text: string): NativeChatMessage => ({
    id,
    role: 'user',
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text }]
  })
  const image = row('image', '[Image: source: /repo/p.png]')
  const prompt: NativeChatMessage = { ...row('prompt', '[Image #1] head…'), shortened: true }
  const skill: NativeChatMessage = {
    ...row(
      'skill',
      '<command-name>/plugin:example</command-name><command-args>head…</command-args>'
    ),
    shortened: true
  }
  const messages = [image, prompt, skill]
  const item = (id: string, text: string, shortened = false): AgentJournalRenderItem => ({
    itemId: id,
    sequence: 1,
    observedAt: 1,
    revision: 2,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
    ...(shortened ? { shortened: true as const } : {})
  })
  const hook = await mountHookAsync(
    (rows: NativeChatMessage[]) => useMobileNativeChatMessageDetail(rows, source),
    messages
  )
  const load = (id: string) =>
    act(async () => {
      await hook.current.detail?.load(id)
    })
  const folded = () => foldMobileNativeChatMessages(hook.current.messages, 'claude')
  reads.mockResolvedValueOnce(item('prompt', '[Image #1] head TAIL'))
  await load('prompt')
  expect(folded()[0]?.blocks).toEqual([
    { type: 'image-ref', path: '/repo/p.png' },
    { type: 'text', text: 'head TAIL' }
  ])
  reads.mockResolvedValueOnce(
    item(
      'skill',
      '<command-name>/plugin:example</command-name><command-args>full</command-args>',
      true
    )
  )
  await load('skill')
  expect(folded()[1]?.blocks).toEqual([{ type: 'text', text: '/example full' }])
  expect(hook.current.detail?.state('skill')).toBe('partial')
  const pending = deferredPromise<AgentJournalRenderItem>()
  reads.mockReturnValueOnce(pending.promise)
  const stale = hook.current.detail?.load('prompt')
  const newer = { ...prompt }
  await hook.rerenderAsync([image, newer, skill])
  await act(async () => {
    pending.resolve(item('prompt', 'STALE'))
    await stale
  })
  expect(hook.current.messages[1]).toBe(newer)
  reads.mockResolvedValueOnce(null)
  await expect(hook.current.detail?.load('prompt')).rejects.toThrow('Message unavailable')
  expect(hook.current.detail?.state('prompt')).toBe('available')
})
