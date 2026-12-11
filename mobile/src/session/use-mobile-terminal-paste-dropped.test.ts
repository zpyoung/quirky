import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { sendLegacyMobileTerminalInput } from '../terminal/mobile-terminal-input-sender'
import type * as MobileClipboardImage from './mobile-clipboard-image'
import {
  BRACKETED_PASTE_START,
  BRACKETED_PASTE_END
} from '../../../src/shared/terminal-bracketed-paste-text'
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

function setup(bracketedPasteMode = false) {
  const sendRequest = vi.fn()
  const client: RpcClient = {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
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
    sendTerminalUserInput: sendLegacyMobileTerminalInput,
    showToast
  }
  options.ptyModesRef.current.set('term-1', {
    bracketedPasteMode,
    altScreen: false,
    mouseTrackingMode: 'none',
    sgrMouseMode: false,
    sgrMousePixelsMode: false,
    applicationCursorKeysMode: false,
    kittyKeyboardFlags: 0,
    modifyOtherKeys: 0
  })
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

  it('says so when the clipboard image read comes back empty', async () => {
    pasteboard.image = null
    const { options, sendRequest, onError, showToast } = setup()
    await useMobileTerminalPaste(options)()
    expect(sendRequest).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith("Couldn't read the clipboard", 1500)
  })

  it('says so when the connection drops while the image uploads', async () => {
    const { options, sendRequest, onError, showToast, connStateRef, setBeforeSend } = setup()
    setBeforeSend(() => {
      connStateRef.current = 'reconnecting'
      return false
    })
    await useMobileTerminalPaste(options)()
    expect(sendRequest).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('Paste failed (disconnected)', 1500)
  })

  it('says so when the terminal changes while the image uploads', async () => {
    const { options, sendRequest, onError, showToast, activeHandleRef, setBeforeSend } = setup()
    setBeforeSend(() => {
      activeHandleRef.current = 'term-2'
      return false
    })
    await useMobileTerminalPaste(options)()
    expect(sendRequest).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('Paste canceled (terminal changed)', 1500)
  })

  it('says so when typed input queued ahead of the paste fails to send', async () => {
    const { options, sendRequest, onError, showToast, setBeforeSend } = setup()
    setBeforeSend(() => false)
    await useMobileTerminalPaste(options)()
    expect(sendRequest).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('Paste failed', 1500)
  })
})

describe('mobile terminal text paste', () => {
  const accepted = { ok: true, result: { send: { accepted: true } } }

  it.each([false, true])('normalizes pasted newlines with bracketed mode %s', async (bracketed) => {
    const { options, sendRequest } = setup(bracketed)
    sendRequest.mockResolvedValue(accepted)

    await useMobileTerminalPaste(options)('first\r\nsecond\nthird')

    const expected = 'first\rsecond\rthird'
    expect(sendRequest).toHaveBeenCalledExactlyOnceWith(
      'terminal.send',
      {
        terminal: 'term-1',
        text: bracketed ? BRACKETED_PASTE_START + expected + BRACKETED_PASTE_END : expected,
        enter: false
      },
      { failWhenDisconnected: true }
    )
  })

  it('reports partial delivery and does not send the closing marker across a disconnect', async () => {
    const { options, sendRequest, showToast, connStateRef } = setup(true)
    sendRequest.mockImplementationOnce(async () => {
      connStateRef.current = 'reconnecting'
      return accepted
    })

    await useMobileTerminalPaste(options)('x'.repeat(64 * 1024 + 100))

    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenCalledWith(
      'Paste interrupted. Some text may have reached the terminal.',
      1500
    )
    expect(options.onSuccess).not.toHaveBeenCalled()
  })

  it('closes the original paste after a refused chunk while the connection still owns it', async () => {
    const { options, sendRequest, showToast } = setup(true)
    sendRequest
      .mockResolvedValueOnce(accepted)
      .mockResolvedValueOnce({ ok: true, result: { send: { accepted: false } } })
      .mockResolvedValueOnce(accepted)

    await useMobileTerminalPaste(options)('x'.repeat(64 * 1024 + 100))

    expect(sendRequest).toHaveBeenCalledTimes(3)
    expect(sendRequest).toHaveBeenLastCalledWith(
      'terminal.send',
      { terminal: 'term-1', text: BRACKETED_PASTE_END, enter: false },
      { failWhenDisconnected: true }
    )
    expect(showToast).toHaveBeenCalledWith(
      'Paste interrupted. Some text may have reached the terminal.',
      1500
    )
  })

  it('does not repeat an end marker when the final receipt is lost', async () => {
    const { options, sendRequest, showToast } = setup(true)
    sendRequest
      .mockResolvedValueOnce(accepted)
      .mockRejectedValueOnce(new Error('receipt unavailable'))

    await useMobileTerminalPaste(options)('x'.repeat(64 * 1024 + 100))

    expect(sendRequest).toHaveBeenCalledTimes(2)
    expect(sendRequest).toHaveBeenLastCalledWith(
      'terminal.send',
      expect.objectContaining({ text: expect.stringContaining(BRACKETED_PASTE_END) }),
      { failWhenDisconnected: true }
    )
    expect(showToast).toHaveBeenCalledWith(
      'Paste interrupted. Some text may have reached the terminal.',
      1500
    )
  })
})
