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
