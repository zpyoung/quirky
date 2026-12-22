// The image-attachments suite stubs baseSend, so only this one observes the real send params.

import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook, type MountedHook } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'
// Type-only, so it is erased before the `./mobile-native-chat-send` mock below applies.
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'

const sendWithOutcome = vi.fn()
const clearInputWrite = vi.fn()
const typeCommandWithOutcome = vi.fn()
vi.mock('./mobile-native-chat-send', () => ({
  sendMobileNativeChatMessageWithOutcome: (...args: unknown[]) => sendWithOutcome(...args),
  typeMobileNativeChatCommandWithOutcome: (...args: unknown[]) => typeCommandWithOutcome(...args),
  clearMobileNativeChatInput: (...args: unknown[]) => clearInputWrite(...args),
  openMobileNativeChatSendBudget: () => Date.now() + 15_000,
  MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS: 15_000,
  MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS: 2_000
}))
vi.mock('./mobile-native-chat-stale-input', () => ({
  healMobileNativeChatStaleInput: () => Promise.resolve(true)
}))

import { useMobileNativeChatMessageSend } from './use-mobile-native-chat-message-send'
import {
  acquireMobileNativeChatTerminalWrite,
  releaseMobileNativeChatTerminalWrite,
  resetMobileNativeChatTerminalWritesForTests
} from './mobile-native-chat-terminal-write-lock'
import { buildAgentTuiClearInputForText } from '../../../src/shared/agent-tui-input-clear'

type Send = ReturnType<typeof useMobileNativeChatMessageSend>
type Args = Parameters<typeof useMobileNativeChatMessageSend>[0]
type ReadSeed = Args['readSeededLaunchDraftSeed']

const DRAFT = 'Linked Linear issue: ABC-123\nhttps://linear.app/x/issue/ABC-123'
const SEED = { text: DRAFT, createdAt: 1 }
const seeded: ReadSeed = () => SEED
const unseeded: ReadSeed = () => null

describe('useMobileNativeChatMessageSend', () => {
  let hook: MountedHook<void, Send>
  const acceptSend = vi.fn()
  const captureSendOrigin = vi.fn(() => ({ draftKey: 'k', pendingKey: 'p' }) as never)
  const clearDraftForSend = vi.fn()
  const restoreRejectedDraft = vi.fn()
  const holdUnconfirmedSend = vi.fn()
  const onCommandSend = vi.fn()
  const commandSendRef = { current: onCommandSend }
  const agentRef = { current: null as string | null }
  const onSendError = vi.fn()

  const mount = (readSeededLaunchDraftSeed: ReadSeed, agent: string | null = 'claude'): void => {
    agentRef.current = agent
    hook = mountHook<void, Send>(
      () =>
        useMobileNativeChatMessageSend({
          client: rpcTestClient([]),
          enabled: true,
          handleRef: { current: 'term' },
          deviceTokenRef: { current: 'device' },
          agentRef,
          commandSendRef,
          captureSendOrigin,
          readSeededLaunchDraftSeed,
          clearDraftForSend,
          restoreRejectedDraft,
          acceptSend,
          holdUnconfirmedSend,
          onSendError
        }),
      undefined
    )
  }

  /** Runs one hook action inside act and returns what it resolved to. */
  async function run<T>(action: (api: Send) => Promise<T>): Promise<T | undefined> {
    let result: T | undefined
    await act(async () => {
      result = await action(hook.current)
    })
    return result
  }
  const send = (text: string, images?: string[]) => run((api) => api.send(text, images))
  const answerQuestion = (text: string) => run((api) => api.answerQuestion(text))
  const sentArgs = () =>
    sendWithOutcome.mock.calls[0]![0] as {
      text?: string
      resolvedLaunchDraft?: { text: string; createdAt: number }
    }
  const clearArgs = () => (clearInputWrite.mock.calls[0]?.[0] ?? {}) as { clearInput?: string }
  const expectClearBeforeBody = () =>
    expect(clearInputWrite.mock.invocationCallOrder[0]).toBeLessThan(
      sendWithOutcome.mock.invocationCallOrder[0]!
    )

  beforeEach(() => {
    sendWithOutcome.mockReset()
    sendWithOutcome.mockResolvedValue('accepted')
    clearInputWrite.mockReset()
    clearInputWrite.mockResolvedValue(true)
    typeCommandWithOutcome.mockReset()
    typeCommandWithOutcome.mockResolvedValue('accepted')
    acceptSend.mockReset()
    captureSendOrigin.mockClear()
    clearDraftForSend.mockReset()
    restoreRejectedDraft.mockReset()
    holdUnconfirmedSend.mockReset()
    onCommandSend.mockReset()
    onSendError.mockReset()
    commandSendRef.current = onCommandSend
    resetMobileNativeChatTerminalWritesForTests()
  })

  it('sizes the pre-clear to every line of a parked launch draft', async () => {
    mount(seeded)
    await send('hello')
    expect(clearArgs().clearInput).toBe(buildAgentTuiClearInputForText(DRAFT))
  })

  it('issues the burst as its OWN write, before the body', async () => {
    // Bundled into the body write it arrived as literal Ctrl+U text.
    mount(seeded)
    await send('hello')
    expect(clearInputWrite).toHaveBeenCalledTimes(1)
    expect(sendWithOutcome).toHaveBeenCalledTimes(1)
    expectClearBeforeBody()
  })

  it('aborts without sending the body when the clear is rejected', async () => {
    // Sending on top of an uncleared line is exactly the concatenation bug.
    clearInputWrite.mockResolvedValue(false)
    mount(seeded)
    await expect(send('hello')).resolves.toBe(false)
    expect(sendWithOutcome).not.toHaveBeenCalled()
  })

  it('keeps the body write free of the dedicated terminal control', async () => {
    // A Ctrl+U written immediately before body text in the SAME write arrives as
    // a literal control character, so it would head the received message.
    mount(seeded)
    await send('hello')
    expect(sentArgs()).not.toHaveProperty('clearInputFirst')
    expect(sentArgs().resolvedLaunchDraft).toEqual({ text: DRAFT, createdAt: 1 })
  })

  it('writes a single Ctrl+U separately when no launch draft is parked', async () => {
    mount(unseeded)
    await send('hello')
    expect(clearArgs().clearInput).toBe('\x15')
    expect(sentArgs()).not.toHaveProperty('clearInputFirst')
    expect(sentArgs().resolvedLaunchDraft).toBeUndefined()
  })

  it('writes the ordinary clear before the body', async () => {
    mount(unseeded)
    await send('hello')
    expect(clearInputWrite).toHaveBeenCalledTimes(1)
    expectClearBeforeBody()
  })

  it('reads the draft at send time, so a retired seed stops widening the clear', async () => {
    let parked: typeof SEED | null = SEED
    mount(() => parked)
    await send('first')
    parked = null
    await send('second')
    expect(clearInputWrite).toHaveBeenCalledTimes(2)
    expect(clearInputWrite.mock.calls[0]![0]).toMatchObject({
      clearInput: buildAgentTuiClearInputForText(DRAFT)
    })
    expect(clearInputWrite.mock.calls[1]![0]).toMatchObject({ clearInput: '\x15' })
  })

  it('does not clear an image send after the image was pasted', async () => {
    // A second clear here would wipe the image that was just pasted.
    mount(seeded)
    await send('caption', ['file:///a.png'])
    expect(clearInputWrite).not.toHaveBeenCalled()
    expect(sentArgs()).not.toHaveProperty('clearInputFirst')
    expect(sentArgs().resolvedLaunchDraft).toEqual({ text: DRAFT, createdAt: 1 })
  })

  it('does not resolve a composer seed from a question-card answer', async () => {
    mount(seeded)
    await answerQuestion('1')
    expect(sentArgs().resolvedLaunchDraft).toBeUndefined()
  })

  it('creates an optimistic echo for an ordinary chat send', async () => {
    mount(unseeded)
    await send('hello')
    expect(acceptSend).toHaveBeenCalledTimes(1)
    expect(onCommandSend).not.toHaveBeenCalled()
  })

  // Commands never echo as user turns, so a pending bubble could never be retired.
  it('never creates an optimistic echo for a catalog command send', async () => {
    mount(unseeded)
    await send('/clear')
    expect(acceptSend).not.toHaveBeenCalled()
    expect(onCommandSend).toHaveBeenCalledWith('/clear')
  })

  it.each(['claude', 'openclaude'] as const)(
    'keeps %s composer slash sends pasted',
    async (agent) => {
      // `/model` is not in Claude's autocomplete catalog, but the session-option
      // recorder still recognizes it without claiming a generic command ran.
      mount(unseeded, agent)
      await send('/model sonnet')
      expect(acceptSend).not.toHaveBeenCalled()
      expect(onCommandSend).toHaveBeenCalledWith('/model sonnet')
      expect(sendWithOutcome).toHaveBeenCalledOnce()
      expect(typeCommandWithOutcome).not.toHaveBeenCalled()
    }
  )

  it('types Codex composer slash sends instead of pasting them', async () => {
    mount(unseeded, 'codex')
    await send('/model')
    expect(acceptSend).not.toHaveBeenCalled()
    expect(onCommandSend).toHaveBeenCalledWith('/model')
    expect(typeCommandWithOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ command: '/model', terminal: 'term' })
    )
    expect(sendWithOutcome).not.toHaveBeenCalled()
  })

  it('keeps Codex skill sends pasted', async () => {
    mount(unseeded, 'codex')
    await send('$ref-oss')
    expect(acceptSend).not.toHaveBeenCalled()
    expect(onCommandSend).toHaveBeenCalledWith('$ref-oss')
    expect(sendWithOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ text: '$ref-oss', terminal: 'term' })
    )
    expect(typeCommandWithOutcome).not.toHaveBeenCalled()
  })

  it('holds only chat sends for transcript confirmation on a lost ack', async () => {
    sendWithOutcome.mockResolvedValue('unknown')
    mount(unseeded)
    await send('/clear')
    expect(holdUnconfirmedSend).not.toHaveBeenCalled()
    await send('hello')
    expect(holdUnconfirmedSend).toHaveBeenCalledTimes(1)
  })

  it.each(['claude', 'openclaude'] as const)(
    'keeps %s session-option commands pasted',
    async (agent) => {
      mount(seeded, agent)
      await expect(
        run((api) => api.dispatchCommand('/model sonnet', { delivery: 'type' }))
      ).resolves.toBe('accepted')
      expect(acceptSend).not.toHaveBeenCalled()
      expect(onCommandSend).not.toHaveBeenCalled()
      expect(sentArgs().resolvedLaunchDraft).toBeUndefined()
    }
  )

  it('routes typed picker commands around the pasted composer-text send', async () => {
    mount(unseeded, 'codex')
    await expect(run((api) => api.dispatchCommand('/model', { delivery: 'type' }))).resolves.toBe(
      'accepted'
    )
    expect(typeCommandWithOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ command: '/model', terminal: 'term' })
    )
    expect(sendWithOutcome).not.toHaveBeenCalled()
  })

  it('types Codex session-option commands without caller delivery metadata', async () => {
    mount(unseeded, 'codex')
    await run((api) => api.dispatchCommand('/model'))

    expect(typeCommandWithOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ command: '/model', terminal: 'term' })
    )
    expect(sendWithOutcome).not.toHaveBeenCalled()
  })

  it('binds classification to the agent that started the send', async () => {
    const delivery = deferredPromise<MobileNativeChatSendOutcome>()
    sendWithOutcome.mockReturnValue(delivery.promise)
    mount(unseeded, 'claude')
    let sending!: Promise<boolean>
    act(() => {
      sending = hook.current.send('$skill')
    })
    agentRef.current = 'codex'
    await act(async () => {
      delivery.resolve('accepted')
      await sending
    })
    expect(acceptSend).toHaveBeenCalledTimes(1)
  })

  it('records a command against the tab that started the send', async () => {
    const delivery = deferredPromise<MobileNativeChatSendOutcome>()
    sendWithOutcome.mockReturnValue(delivery.promise)
    const originalRecorder = vi.fn()
    const nextRecorder = vi.fn()
    mount(unseeded)
    commandSendRef.current = originalRecorder
    let sending!: Promise<boolean>
    act(() => {
      sending = hook.current.send('/clear')
    })
    commandSendRef.current = nextRecorder
    await act(async () => {
      delivery.resolve('accepted')
      await sending
    })
    expect(originalRecorder).toHaveBeenCalledWith('/clear')
    expect(nextRecorder).not.toHaveBeenCalled()
  })

  it('rejects a question answer while another composed write holds the terminal', async () => {
    mount(unseeded)
    // An image paste sequence is mid-flight into the same PTY.
    expect(acquireMobileNativeChatTerminalWrite('term')).toBe(true)

    await expect(answerQuestion('1')).resolves.toBe(false)
    expect(sendWithOutcome).not.toHaveBeenCalled()
    expect(onSendError).toHaveBeenCalledWith('Answer not sent')

    releaseMobileNativeChatTerminalWrite('term')
    await expect(answerQuestion('1')).resolves.toBe(true)
    // The answer released its own hold on the way out.
    expect(acquireMobileNativeChatTerminalWrite('term')).toBe(true)
    releaseMobileNativeChatTerminalWrite('term')
  })

  // The host writes these bytes verbatim, so trailing whitespace would glue the next send on.
  it('trims trailing whitespace without changing leading prompt content', async () => {
    mount(unseeded)
    await send('  run the tests \n')
    expect(sentArgs().text).toBe('  run the tests')
    expect(captureSendOrigin).toHaveBeenCalledWith('  run the tests', undefined)
    expect(acceptSend.mock.calls[0]![1]).toBe('  run the tests')
  })

  it('trims trailing whitespace on a question answer too', async () => {
    mount(unseeded)
    await answerQuestion('\n 1 ')
    expect(sentArgs().text).toBe('\n 1')
  })

  // The trim is a wire concern only; a rejected send hands back what the user typed.
  it('restores the untrimmed draft when the send is rejected', async () => {
    const draft = 'first line\n\nsecond line\n\n'
    sendWithOutcome.mockResolvedValue('rejected')
    mount(unseeded)

    await send(draft)

    expect(sentArgs().text).toBe('first line\n\nsecond line')
    expect(restoreRejectedDraft.mock.calls[0]![1]).toBe(draft)
    expect(clearDraftForSend.mock.calls[0]![1]).toBe(draft)
  })

  it('restores the untrimmed draft when the launch-draft pre-clear is rejected', async () => {
    const draft = 'ship it   '
    clearInputWrite.mockResolvedValue(false)
    mount(seeded)

    await send(draft)

    expect(sendWithOutcome).not.toHaveBeenCalled()
    expect(restoreRejectedDraft.mock.calls[0]![1]).toBe(draft)
  })
})
