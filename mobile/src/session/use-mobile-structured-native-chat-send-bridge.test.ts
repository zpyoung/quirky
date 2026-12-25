import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentId } from '../../../src/shared/agent-session-provider-handle'
import type { RpcClient } from '../transport/rpc-client'
import { dispatchMobileStructuredCommand } from './mobile-structured-composer-command'
import type { MobileNativeChatSendOrigin } from './use-mobile-native-chat-drafts'
import { useMobileStructuredNativeChatSendBridge } from './use-mobile-structured-native-chat-send-bridge'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))

const ORIGIN: MobileNativeChatSendOrigin = {
  draftKey: 'draft',
  draftEditGeneration: 0,
  pendingKey: 'pending',
  normalizedText: 'command',
  baselineOccurrences: 0,
  baselineTailMessageId: null,
  baselineResolved: true,
  sentAt: 0
}

describe('useMobileStructuredNativeChatSendBridge', () => {
  let renderer: ReactTestRenderer | null = null
  let sendWithOutcome: ReturnType<typeof useMobileStructuredNativeChatSendBridge>['sendWithOutcome']
  const captureSendOrigin = vi.fn(() => ORIGIN)
  const clearDraftForSend = vi.fn()
  const onSendError = vi.fn()
  const restoreRejectedDraft = vi.fn()
  const sendStructured = vi.fn()

  function Harness({ agent }: { agent: StructuredAgentId }): null {
    sendWithOutcome = useMobileStructuredNativeChatSendBridge({
      agent,
      captureSendOrigin,
      clearDraftForSend,
      onSendError,
      restoreRejectedDraft,
      sendStructured
    }).sendWithOutcome
    return null
  }

  function mount(agent: StructuredAgentId): void {
    act(() => {
      renderer = create(createElement(Harness, { agent }))
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  // The structured session draws, or holds, what the host took; the composer stays cleared.
  it.each(['accepted', 'unknown', 'queued'] as const)(
    'leaves a %s send of a command the active agent owns to the structured session',
    async (outcome) => {
      sendStructured.mockResolvedValue(outcome)
      mount('claude')

      await expect(sendWithOutcome('/review')).resolves.toBe(outcome)

      expect(sendStructured).toHaveBeenCalledWith('/review')
      expect(restoreRejectedDraft).not.toHaveBeenCalled()
    }
  )

  it('keeps host-command reconciliation for Codex', async () => {
    sendStructured.mockResolvedValue('unknown')
    mount('codex')

    await expect(sendWithOutcome('/review')).resolves.toBe('unknown')

    expect(restoreRejectedDraft).toHaveBeenCalledWith(ORIGIN, '/review')
  })

  it('puts back a prompt that starts with a command Codex chats cannot run', async () => {
    const sendRequest = vi.fn<RpcClient['sendRequest']>()
    sendStructured.mockImplementation((text: string) =>
      dispatchMobileStructuredCommand({
        text,
        hasAttachments: false,
        client: {
          sendRequest,
          subscribe: () => () => {},
          updateTerminalSubscriptionViewport: () => {},
          getState: () => 'connected',
          getReconnectAttempt: () => 0,
          getLastConnectedAt: () => null,
          onStateChange: () => () => {},
          notifyForeground: () => {},
          close: () => {}
        },
        sessionId: 'session',
        fence: 1,
        pending: { current: false },
        controller: {
          agent: 'codex',
          snapshot: [],
          invokeAction: async () => true,
          setOption: async () => true
        },
        busy: () => null,
        waitsInLine: () => false,
        onError: onSendError,
        timeoutMs: 15000
      })
    )
    mount('codex')
    const text = '/review check the error handling in the upload path'

    await expect(sendWithOutcome(text)).resolves.toBe('rejected')

    expect(restoreRejectedDraft).toHaveBeenCalledWith(ORIGIN, text)
    expect(onSendError).toHaveBeenCalledWith(
      expect.stringContaining('/review is not available in chat sessions'),
      undefined
    )
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it("reads another agent's sends by that agent's commands, never Codex's", async () => {
    sendStructured.mockResolvedValue('unknown')
    mount('grok')

    await expect(sendWithOutcome('/review')).resolves.toBe('unknown')

    expect(restoreRejectedDraft).not.toHaveBeenCalled()
  })

  it('sends a prefixed command as a message, not a host command', async () => {
    sendStructured.mockResolvedValue('unknown')
    mount('codex')

    await expect(
      sendWithOutcome('/review', undefined, undefined, undefined, undefined, undefined, '<ctx/>')
    ).resolves.toBe('unknown')

    expect(sendStructured).toHaveBeenCalledWith('<ctx/>\n/review')
    expect(restoreRejectedDraft).not.toHaveBeenCalled()
  })

  it('puts a refused send back in the composer', async () => {
    sendStructured.mockResolvedValue('rejected')
    mount('claude')

    await expect(sendWithOutcome('hello')).resolves.toBe('rejected')

    expect(restoreRejectedDraft).toHaveBeenCalledWith(ORIGIN, 'hello')
  })
})
