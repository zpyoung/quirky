import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState } from '../transport/types'
import type * as MobileClipboardImage from './mobile-clipboard-image'
import { useMobileTerminalPaste } from './use-mobile-terminal-paste'

const pasteboard = vi.hoisted(() => {
  const state: { image: { data: string } | null } = { image: null }
  return state
})

vi.mock('react', () => ({
  useCallback: (callback: unknown) => callback,
  useRef: (current: unknown) => ({ current }),
  useMemo: (factory: () => unknown) => factory()
}))
vi.mock('expo-clipboard', () => ({
  getStringAsync: async () => '',
  getImageAsync: async () => pasteboard.image
}))
vi.mock('expo-file-system', () => ({ File: class {}, Paths: {} }))
vi.mock('../terminal/worker-terminal-takeover-report', () => ({
  reportWorkerTerminalUserInput: vi.fn()
}))
vi.mock('./mobile-clipboard-image', async (importOriginal) => ({
  ...(await importOriginal<typeof MobileClipboardImage>()),
  prepareMobileClipboardImageBase64: async () => 'png',
  saveMobileClipboardImageAsTempFile: async () => '/tmp/shot.png'
}))

function setup() {
  const client = rpcTestClient([])
  const { sendRequest } = client
  const activeHandleRef = { current: 'term-1' }
  const connStateRef: { current: ConnectionState } = { current: 'connected' }
  const onError = vi.fn()
  const showToast = vi.fn()
  let beforeSend = (): boolean => true
  const options: Parameters<typeof useMobileTerminalPaste>[0] = {
    agent: null,
    activeHandle: 'term-1',
    activeHandleRef,
    activeSessionTabTypeRef: { current: 'terminal' },
    canSend: true,
    client,
    clientRef: { current: client },
    connState: 'connected',
    connStateRef,
    deviceTokenRef: { current: null },
    flushPendingLiveInputBeforeExternalSend: async () => beforeSend(),
    getActiveWorktreeConnectionId: async () => null,
    onError,
    onSuccess: vi.fn(),
    ptyModesRef: { current: new Map() },
    refreshCanPaste: vi.fn(),
    showToast
  }
  return {
    options,
    sendRequest,
    onError,
    showToast,
    activeHandleRef,
    connStateRef,
    setBeforeSend: (fn: () => boolean) => {
      beforeSend = fn
    }
  }
}

describe('mobile terminal paste that sends nothing', () => {
  beforeEach(() => {
    pasteboard.image = { data: 'png' }
  })

  it.each<[string, (screen: ReturnType<typeof setup>) => void, string]>([
    [
      'the clipboard image read comes back empty',
      () => {
        pasteboard.image = null
      },
      "Couldn't read the clipboard"
    ],
    [
      'the connection drops while the image uploads',
      (screen) =>
        screen.setBeforeSend(() => {
          screen.connStateRef.current = 'reconnecting'
          return false
        }),
      'Paste failed (disconnected)'
    ],
    [
      'the terminal changes while the image uploads',
      (screen) =>
        screen.setBeforeSend(() => {
          screen.activeHandleRef.current = 'term-2'
          return false
        }),
      'Paste canceled (terminal changed)'
    ],
    [
      'typed input queued ahead of the paste fails to send',
      (screen) => screen.setBeforeSend(() => false),
      'Paste failed'
    ]
  ])('says so when %s', async (_name, arrange, toast) => {
    const screen = setup()
    arrange(screen)
    await useMobileTerminalPaste(screen.options)()
    expect(screen.sendRequest).not.toHaveBeenCalled()
    expect(screen.onError).toHaveBeenCalled()
    expect(screen.showToast).toHaveBeenCalledWith(toast, 1500)
  })
})
