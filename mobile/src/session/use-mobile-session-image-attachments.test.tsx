import { mountHook } from '../test-support/mounted-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rpcTestClient } from '../test-support/rpc-test-client'
import { useMobileSessionImageAttachments } from './use-mobile-session-image-attachments'

const mocks = vi.hoisted(() => ({
  useMobileImageAttachment: vi.fn(),
  useMobileNativeChatImageAttachments: vi.fn(),
  useMobileNativeChatFileAttachments: vi.fn(() => ({
    files: [],
    attachFiles: vi.fn(),
    removeFiles: vi.fn()
  }))
}))

vi.mock('./use-mobile-image-attachment', () => ({
  useMobileImageAttachment: mocks.useMobileImageAttachment
}))

vi.mock('./use-mobile-native-chat-image-attachments', () => ({
  useMobileNativeChatImageAttachments: mocks.useMobileNativeChatImageAttachments
}))

vi.mock('./use-mobile-native-chat-file-attachments', () => ({
  useMobileNativeChatFileAttachments: mocks.useMobileNativeChatFileAttachments
}))

type HookArgs = Parameters<typeof useMobileSessionImageAttachments>[0]

function baseArgs(overrides: Partial<HookArgs> = {}): HookArgs {
  return {
    client: rpcTestClient([]),
    activeHandle: 'term-1',
    activeHandleRef: { current: null },
    canSend: true,
    connState: 'connected',
    deviceTokenRef: { current: null },
    nativeChatScopeKey: 'scope-1',
    nativeChatInputLeaseReady: false,
    getActiveWorktreeConnectionId: async () => 'conn-1',
    beforeTerminalSend: async () => true,
    nativeChatBaseSend: vi.fn().mockResolvedValue('accepted'),
    structuredNativeChat: true,
    nativeChatSessionId: 'session-1',
    readSeededLaunchDraft: () => null,
    showToast: vi.fn(),
    onNativeChatSendError: vi.fn(),
    onSuccess: vi.fn(),
    onError: vi.fn(),
    ...overrides
  }
}

describe('useMobileSessionImageAttachments', () => {
  beforeEach(() => {
    mocks.useMobileImageAttachment.mockReturnValue({ attachImage: vi.fn(), isAttaching: false })
    mocks.useMobileNativeChatImageAttachments.mockReturnValue({
      attachments: [],
      isAttaching: false,
      attachImage: vi.fn(),
      removeAttachment: vi.fn(),
      sendNativeChat: vi.fn()
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it.each<[string, Partial<HookArgs>, boolean, boolean]>([
    [
      'enables native-chat image sends for connected structured sessions without a terminal lease',
      {},
      true,
      true
    ],
    [
      'keeps terminal-backed native-chat image sends gated on the input lease',
      {
        activeHandleRef: { current: 'term-1' },
        nativeChatInputLeaseReady: false,
        structuredNativeChat: false
      },
      false,
      false
    ],
    [
      'disables structured native-chat image sends while disconnected',
      { connState: 'connecting', nativeChatInputLeaseReady: true, structuredNativeChat: true },
      false,
      true
    ]
  ])('%s', (_name, overrides, enabled, structuredNativeChat) => {
    mountHook(useMobileSessionImageAttachments, baseArgs(overrides))

    expect(mocks.useMobileNativeChatImageAttachments).toHaveBeenCalledWith(
      expect.objectContaining({ enabled, structuredNativeChat })
    )
  })
})
