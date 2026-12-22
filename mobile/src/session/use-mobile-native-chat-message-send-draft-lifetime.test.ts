import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'

const transport = vi.hoisted(() => ({
  heal: vi.fn<() => Promise<boolean>>(),
  clearInput: vi.fn<() => Promise<boolean>>(),
  send: vi.fn<() => Promise<'accepted' | 'rejected'>>(),
  command: vi.fn(),
  error: vi.fn()
}))

vi.mock('./mobile-native-chat-stale-input', () => ({
  healMobileNativeChatStaleInput: transport.heal
}))
vi.mock('./mobile-native-chat-send', () => ({
  healMobileNativeChatStaleInput: transport.heal,
  clearMobileNativeChatInput: transport.clearInput,
  sendMobileNativeChatMessageWithOutcome: transport.send,
  typeMobileNativeChatCommandWithOutcome: transport.command,
  openMobileNativeChatSendBudget: () => Date.now() + 15_000,
  MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS: 15_000,
  MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS: 2_000
}))

import { useMobileNativeChatDrafts } from './use-mobile-native-chat-drafts'
import { useMobileNativeChatMessageSend } from './use-mobile-native-chat-message-send'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'

type HookState = {
  drafts: ReturnType<typeof useMobileNativeChatDrafts>
  sender: ReturnType<typeof useMobileNativeChatMessageSend>
}

// The transport is mocked, so any request is unscripted and rejects.
const client = rpcTestClient([])

describe('mobile native-chat send across screen lifetimes', () => {
  let screen: MountedHook<string, HookState>

  afterEach(() => {
    resetMobileNativeChatDraftStoreForTests()
    vi.clearAllMocks()
  })

  function useSessionScreen(scope: string): HookState {
    const drafts = useMobileNativeChatDrafts({
      hostId: 'r1-host',
      worktreeId: 'r1-workspace',
      tabId: scope,
      sessionId: 'r1-session',
      messages: [],
      chatActive: true,
      transcriptLoading: false,
      transcriptSettled: true
    })
    const sender = useMobileNativeChatMessageSend({
      client,
      enabled: true,
      handleRef: { current: 'r1-terminal' },
      deviceTokenRef: { current: 'r1-device' },
      agentRef: { current: 'claude' },
      commandSendRef: { current: () => {} },
      captureSendOrigin: drafts.captureSendOrigin,
      readSeededLaunchDraftSeed: drafts.readSeededLaunchDraftSeed,
      clearDraftForSend: drafts.clearDraftForSend,
      restoreRejectedDraft: drafts.restoreRejectedDraft,
      acceptSend: drafts.acceptSend,
      holdUnconfirmedSend: drafts.holdUnconfirmedSend,
      onSendError: transport.error
    })
    return { drafts, sender }
  }

  async function mount(scope: string) {
    screen = await mountHookAsync(useSessionScreen, scope)
  }

  const current = () => screen.current
  const composerText = () => current().drafts.composerText
  const edit = (text: string) => act(async () => current().drafts.setComposerText(text))

  async function remount(scope: string) {
    screen.unmount()
    await mount(scope)
    expect(current().drafts.getComposerEditGeneration()).toBe(0)
  }

  /** Holds the stale-input heal and the body write until the test settles them. */
  function holdTransport() {
    const heal = deferredPromise<boolean>()
    const delivery = deferredPromise<'accepted' | 'rejected'>()
    transport.heal.mockImplementation(() => heal.promise)
    transport.clearInput.mockResolvedValue(true)
    transport.send.mockImplementation(() => delivery.promise)
    return { heal, delivery }
  }

  /** Starts a composer send without awaiting it. */
  async function startSend(text: string): Promise<{ result: Promise<boolean> }> {
    let result!: Promise<boolean>
    await act(async () => {
      result = current().sender.send(text)
    })
    return { result }
  }

  it.each([
    {
      name: 'preserves deliberately retyped same text after Back/unmount and same-scope remount',
      scope: 'remount-same-text',
      shouldRemount: true,
      replacement: 'ping'
    },
    {
      name: 'preserves deliberately retyped same text when the original screen stays mounted',
      scope: 'same-mount-same-text',
      shouldRemount: false,
      replacement: 'ping'
    },
    {
      name: 'preserves different new text after Back/unmount and same-scope remount',
      scope: 'remount-different-text',
      shouldRemount: true,
      replacement: 'new draft'
    }
  ])('$name', async ({ scope, shouldRemount, replacement }) => {
    const { heal, delivery } = holdTransport()
    await mount(scope)
    await edit('ping')
    const oldMount = current()
    expect(oldMount.drafts.captureSendOrigin('ping')?.draftEditGeneration).toBe(1)
    const original = await startSend('ping')
    expect(transport.heal).toHaveBeenCalledTimes(1)
    expect(transport.send).not.toHaveBeenCalled()
    expect(composerText()).toBe('ping')

    if (shouldRemount) {
      await remount(scope)
      expect(current()).not.toBe(oldMount)
      expect(composerText()).toBe('ping')
    }
    await edit('replacement in progress')
    await edit(replacement)
    expect(composerText()).toBe(replacement)
    const currentGeneration = current().drafts.getComposerEditGeneration()

    await act(async () => heal.resolve(true))
    expect(transport.clearInput).toHaveBeenCalledTimes(1)
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(transport.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'ping', terminal: 'r1-terminal' })
    )
    const afterHeal = composerText()

    await act(async () => {
      delivery.resolve('accepted')
      expect(await original.result).toBe(true)
    })
    expect(current().drafts.getComposerEditGeneration()).toBe(currentGeneration)
    expect({ afterHeal, afterDelivery: composerText() }).toEqual({
      afterHeal: replacement,
      afterDelivery: replacement
    })
  })

  it('times the echo at the press it is given, not when the host took the send', async () => {
    const { heal, delivery } = holdTransport()
    heal.resolve(true)
    await mount('press-time')
    const pressedAt = Date.now() - 10_000
    let sending: Promise<unknown> | undefined
    await act(async () => {
      sending = current().sender.sendWithOutcome('ping', undefined, undefined, undefined, pressedAt)
    })
    await act(async () => {
      delivery.resolve('accepted')
      await sending
    })
    expect(current().drafts.pending.map((item) => item.sentAt)).toEqual([pressedAt])
  })

  it('clears an unchanged remounted draft when the original send finishes healing', async () => {
    const { heal, delivery } = holdTransport()
    await mount('unchanged')
    await edit('ping')
    const original = await startSend('ping')
    await remount('unchanged')
    expect(composerText()).toBe('ping')

    await act(async () => heal.resolve(true))
    expect(composerText()).toBe('')
    expect(current().drafts.getComposerEditGeneration()).toBe(0)
    await act(async () => {
      delivery.resolve('accepted')
      expect(await original.result).toBe(true)
    })
    expect(composerText()).toBe('')
  })

  it('restores a definitely rejected send after newer typing on a remounted screen', async () => {
    const { heal, delivery } = holdTransport()
    heal.resolve(true)
    await mount('rejected')
    await edit('ping')
    const original = await startSend('ping')
    expect(composerText()).toBe('')
    await remount('rejected')
    await edit('new draft')

    await act(async () => {
      delivery.resolve('rejected')
      expect(await original.result).toBe(false)
    })
    expect(composerText()).toBe('new draft\n\nping')
    expect(transport.error).toHaveBeenCalledTimes(1)
  })
})
