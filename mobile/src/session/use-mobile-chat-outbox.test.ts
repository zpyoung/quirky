import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'
import { useMobileChatOutbox, type MobileChatOutboxControls } from './use-mobile-chat-outbox'

vi.mock('../platform/random-v4-uuid', () => {
  let id = 0
  return { randomV4Uuid: () => `queued-${++id}` }
})

const held: { controls?: MobileChatOutboxControls; renderer?: ReactTestRenderer } = {}

afterEach(() => {
  act(() => held.renderer?.unmount())
  delete held.renderer
  delete held.controls
  resetMobileNativeChatDraftStoreForTests()
})

function Screen({ args }: { args: Parameters<typeof useMobileChatOutbox>[0] }) {
  held.controls = useMobileChatOutbox(args)
  return null
}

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
  await act(async () => {
    held.renderer = create(createElement(Screen, { args: offline }))
  })
  await act(async () => {
    await held.controls?.send(text)
    await held.controls?.send(text)
  })
  const queued = held.controls?.cards
  expect(queued?.map((entry) => entry.text)).toEqual([text, text])

  const connected = { ...offline, offline: false, canDrain: true }
  await act(async () => {
    held.renderer?.update(createElement(Screen, { args: connected }))
  })

  expect(held.controls?.cards).toEqual([
    expect.objectContaining({ id: queued?.[0]?.id, text, state: 'uncertain' })
  ])
})
