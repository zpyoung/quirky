import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from './mobile-native-chat-scope-key'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import { useMobileChatOutbox } from './use-mobile-chat-outbox'
import { useMobileNativeChatDrafts } from './use-mobile-native-chat-drafts'
import { useMobileStructuredNativeChatSendBridge } from './use-mobile-structured-native-chat-send-bridge'

vi.mock('../platform/random-v4-uuid', () => {
  let id = 0
  return { randomV4Uuid: () => `queued-${++id}` }
})

type OutboxArgs = Parameters<typeof useMobileChatOutbox>[0]

function offlineOutbox(replay: OutboxArgs['replay']): OutboxArgs {
  return {
    key: 'host\0workspace\0tab',
    offline: true,
    canDrain: false,
    sessionId: 'session',
    send: async () => 'rejected',
    replay,
    appendDraft: () => true,
    onSendError: vi.fn()
  }
}

afterEach(() => {
  resetMobileNativeChatDraftStoreForTests()
})

it('drains a later same-text send without discarding the uncertain first send', async () => {
  const text = 'Continue'
  const replay = vi
    .fn<OutboxArgs['replay']>()
    .mockResolvedValueOnce('unknown')
    .mockResolvedValueOnce('accepted')
  const offline = offlineOutbox(replay)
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

it('drops a message the host queued and drains the next one', async () => {
  const replay = vi
    .fn<OutboxArgs['replay']>()
    .mockResolvedValueOnce('queued')
    .mockResolvedValueOnce('accepted')
  const offline = offlineOutbox(replay)
  const hook = await mountHookAsync(useMobileChatOutbox, offline)
  await act(async () => {
    await hook.current.send('First')
    await hook.current.send('Second')
  })
  expect(hook.current.cards.map((entry) => entry.text)).toEqual(['First', 'Second'])

  await hook.rerenderAsync({ ...offline, offline: false, canDrain: true })

  expect(hook.current.cards).toEqual([])
  expect(replay.mock.calls.map(([entry]) => entry.text)).toEqual(['First', 'Second'])
  hook.unmount()
})

it('keeps the prefix through a refused replay and Resume until the host queues it', async () => {
  const replay = vi
    .fn<OutboxArgs['replay']>()
    .mockResolvedValueOnce('rejected')
    .mockResolvedValueOnce('queued')
  const offline = offlineOutbox(replay)
  const hook = await mountHookAsync(useMobileChatOutbox, offline)
  await act(async () => {
    await hook.current.send(
      'check the build',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      '<ctx/>'
    )
  })

  await hook.rerenderAsync({ ...offline, offline: false, canDrain: true })
  expect(hook.current.cards.map(({ text, state }) => ({ text, state }))).toEqual([
    { text: 'check the build', state: 'paused' }
  ])

  await act(async () => hook.current.resume(hook.current.cards[0]?.id ?? ''))
  expect(hook.current.cards).toEqual([])
  expect(replay.mock.calls.map(([entry]) => [entry.prefix, entry.text])).toEqual([
    ['<ctx/>', 'check the build'],
    ['<ctx/>', 'check the build']
  ])
  hook.unmount()
})

function useStructuredChatSend(args: {
  offline: boolean
  sendStructured: (text: string) => Promise<MobileNativeChatSendOutcome>
}) {
  const scope = { hostId: 'host', worktreeId: 'folder:/avatar', tabId: 'tab-avatar' }
  const drafts = useMobileNativeChatDrafts({
    ...scope,
    sessionId: 'session',
    messages: [],
    transcriptSettled: true
  })
  const bridge = useMobileStructuredNativeChatSendBridge({
    agent: 'claude',
    sendStructured: args.sendStructured,
    captureSendOrigin: drafts.captureSendOrigin,
    clearDraftForSend: drafts.clearDraftForSend,
    restoreRejectedDraft: drafts.restoreRejectedDraft,
    onSendError: () => {}
  })
  const outbox = useMobileChatOutbox({
    key: mobileNativeChatScopeKey(scope.hostId, scope.worktreeId, scope.tabId),
    offline: args.offline,
    canDrain: false,
    sessionId: 'session',
    send: bridge.sendWithOutcome,
    replay: async () => 'rejected',
    appendDraft: drafts.appendComposerText,
    onSendError: () => {}
  })
  return { drafts, outbox }
}

it.each([
  { name: 'accepted', offline: false, outcome: 'accepted', left: '', sent: 1 },
  { name: 'queued by the host', offline: false, outcome: 'queued', left: '', sent: 1 },
  { name: 'refused', offline: false, outcome: 'rejected', left: 'check the build', sent: 1 },
  { name: 'queued offline', offline: true, outcome: 'accepted', left: '', sent: 0 }
] as const)(
  'leaves only typed text in the composer after a prefixed send is $name',
  async ({ offline, outcome, left, sent }) => {
    const sendStructured = vi.fn(async (_text: string) => outcome)
    const hook = await mountHookAsync(useStructuredChatSend, { offline, sendStructured })
    await act(async () => hook.current.drafts.setComposerText('check the build'))
    await act(async () => {
      await hook.current.outbox.send(
        'check the build',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        '<ctx/>'
      )
    })

    expect(hook.current.drafts.composerText).toBe(left)
    expect(sendStructured.mock.calls.map(([text]) => text)).toEqual(
      Array(sent).fill('<ctx/>\ncheck the build')
    )
    hook.unmount()
  }
)
