import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'
import { useMobileChatOutbox } from './use-mobile-chat-outbox'

vi.mock('../platform/random-v4-uuid', () => {
  let id = 0
  return { randomV4Uuid: () => `queued-${++id}` }
})

afterEach(() => {
  resetMobileNativeChatDraftStoreForTests()
})

it('drains a later same-text send without discarding the uncertain first send', async () => {
  const text = 'Continue'
  const replay = vi
    .fn<Parameters<typeof useMobileChatOutbox>[0]['replay']>()
    .mockResolvedValueOnce('unknown')
    .mockResolvedValueOnce('accepted')
  const offline = {
    key: 'host\0workspace\0tab',
    offline: true,
    canDrain: false,
    sessionId: 'session',
    send: async () => 'rejected' as const,
    replay,
    appendDraft: () => true,
    onSendError: vi.fn()
  }
  const hook = await mountHookAsync(useMobileChatOutbox, offline)
  await act(async () => {
    await hook.current.send(text)
    await hook.current.send(text)
  })
  const queued = hook.current.cards
  expect(queued.map((entry) => entry.text)).toEqual([text, text])

  const connected = { ...offline, offline: false, canDrain: true }
  await hook.rerenderAsync(connected)

  expect(hook.current.cards).toEqual([
    expect.objectContaining({ id: queued[0]?.id, text, state: 'uncertain' })
  ])
  // The store reset in afterEach must not notify a mounted screen.
  hook.unmount()
})
