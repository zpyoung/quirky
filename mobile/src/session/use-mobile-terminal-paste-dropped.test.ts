import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import {
  MobileTerminalInputSender,
  sendLegacyMobileTerminalInput
} from '../terminal/mobile-terminal-input-sender'
import type * as MobileClipboardImage from './mobile-clipboard-image'
import {
  BRACKETED_PASTE_START,
  BRACKETED_PASTE_END
} from '../../../src/shared/terminal-bracketed-paste-text'
import {
  TerminalOpenInputSession,
  TerminalSend,
  TerminalSendOrderedInput
} from '../../../src/shared/rpc-contract/terminal-unary-params'
import { TerminalInputSequenceLedger } from '../../../src/main/runtime/rpc/methods/terminal/terminal-input-sequence-ledger'
import {
  TERMINAL_INPUT_SESSION_METHOD,
  withTerminalInputSequence
} from '../../../src/main/runtime/rpc/methods/terminal/terminal-send-input-sequence'
import type { RpcContext } from '../../../src/main/runtime/rpc/core'
import { buildTerminalSendPayload } from '../../../src/main/runtime/terminal-send-payload'
import { useMobileTerminalPaste } from './use-mobile-terminal-paste'

const pasteboard = vi.hoisted(() => {
  const state: { text: string; image: { data: string } | null } = { text: '', image: null }
  return state
})

vi.mock('react', () => ({
  useCallback: (callback: unknown) => callback,
  useRef: (current: unknown) => ({ current }),
  useMemo: (factory: () => unknown) => factory()
}))
vi.mock('expo-clipboard', () => ({
  getStringAsync: async () => pasteboard.text,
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

beforeEach(() => {
  pasteboard.text = ''
})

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
    client,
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

  it('does not use a legacy handle as proof that the original paste is still live', async () => {
    const { options, sendRequest, showToast } = setup(true)
    sendRequest
      .mockResolvedValueOnce(accepted)
      .mockResolvedValueOnce({ ok: true, result: { send: { accepted: false } } })

    await useMobileTerminalPaste(options)('x'.repeat(64 * 1024 + 100))

    expect(sendRequest).toHaveBeenCalledTimes(2)
    expect(sendRequest).not.toHaveBeenCalledWith(
      'terminal.send',
      expect.objectContaining({ text: BRACKETED_PASTE_END }),
      expect.anything()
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

function inertTerminal(ptyId: string, generation = 1) {
  const writes: string[] = []
  const ordinaryInput: string[] = []
  return {
    binding: { ptyId, generation, processIncarnation: `fixture-${generation}` },
    writes,
    ordinaryInput,
    bracketOpen: false,
    accept(text: string) {
      writes.push(text)
      if (text.startsWith(BRACKETED_PASTE_START)) {
        if (this.bracketOpen) {
          throw new Error('nested paste on fixture terminal')
        }
        this.bracketOpen = true
      }
      if (text.endsWith(BRACKETED_PASTE_END)) {
        if (!this.bracketOpen) {
          throw new Error('unmatched end marker on fixture terminal')
        }
        this.bracketOpen = false
      } else if (!this.bracketOpen) {
        ordinaryInput.push(text)
      }
    }
  }
}

describe.each([true, false])('phone paste with ordered input %s', (ordered) => {
  it.each([true, false])(
    'writes exact boundary bytes with bracketed paste %s',
    async (bracketed) => {
      const { client, options, sendRequest } = setup(bracketed)
      const terminal = 'term-1'
      const phone = { id: 'fixture-phone', type: 'mobile' } as const
      options.deviceTokenRef.current = phone.id
      const sink = inertTerminal('current-pty')
      const bindingAt = (handle: string) => {
        if (handle !== terminal) {
          throw new Error(`unknown fixture terminal ${handle}`)
        }
        return sink.binding
      }
      const runtime = {
        getTerminalPromptRequestBinding: bindingAt,
        resolveLiveLeafForHandle: bindingAt
      }
      const context: RpcContext = {
        // SAFETY: only the two binding reads above are used by the production input sequencer.
        runtime: runtime as unknown as RpcContext['runtime'],
        caller: { kind: 'paired-device', deviceId: 'fixture-device' },
        clientId: phone.id
      }
      const admit = withTerminalInputSequence(async (params, _context, beforeWrite) => {
        const { ptyId } = bindingAt(params.terminal)
        beforeWrite?.(ptyId)
        const payload = buildTerminalSendPayload({
          text: params.text,
          enter: params.enter === true,
          interrupt: params.interrupt === true
        })
        if (payload === null) {
          throw new Error('missing fixture input')
        }
        sink.accept(payload)
        return {
          send: {
            handle: params.terminal,
            accepted: true,
            bytesWritten: Buffer.byteLength(payload)
          }
        }
      })
      let inputSessionId: string | null = null
      sendRequest.mockImplementation(async (method: string, params: unknown) => {
        if (method === 'terminal.openInputSession') {
          const result = await TERMINAL_INPUT_SESSION_METHOD.handler(
            TerminalOpenInputSession.parse(params),
            context
          )
          inputSessionId = result.inputSessionId
          return { ok: true, result }
        }
        if (method !== 'terminal.send' && method !== 'terminal.sendOrderedInput') {
          throw new Error(`unexpected fixture RPC ${method}`)
        }
        const schema =
          method === 'terminal.sendOrderedInput' ? TerminalSendOrderedInput : TerminalSend
        return { ok: true, result: await admit(schema.parse(params), context) }
      })

      const sender = new MobileTerminalInputSender()
      const send: typeof options.sendTerminalUserInput = (rpc, params, request, admission) =>
        sender.request(rpc, params, ordered, request, admission)
      await expect(send(client, { terminal, client: phone, text: 'prior-input' })).resolves.toBe(
        'accepted'
      )

      const start = bracketed ? '\x1b[200~' : ''
      const end = bracketed ? '\x1b[201~' : ''
      const chunkBytes = bracketed ? 65_530 : 65_536
      // The first CRLF crosses the raw byte cutoff; the next chunk starts with a separate LF.
      const left = 'x'.repeat(chunkBytes - start.length - 7)
      const right = 'y'.repeat(chunkBytes - 5)
      pasteboard.text = `LF\nCR\r${left}\r\n\n${right}🙂tail\r\n`
      await useMobileTerminalPaste({ ...options, sendTerminalUserInput: send })()

      const chunks = [`${start}LF\rCR\r${left}\r`, `\r${right}🙂`, `tail\r${end}`]
      const legacyOptions = { failWhenDisconnected: true }
      const inputFrame = (text: string, seq: number, enter?: false) => [
        ordered ? 'terminal.sendOrderedInput' : 'terminal.send',
        {
          terminal,
          client: phone,
          text,
          ...(enter === false && { enter }),
          ...(ordered && { inputSequence: { sessionId: inputSessionId, seq } })
        },
        legacyOptions
      ]
      expect(sendRequest.mock.calls).toEqual([
        ...(ordered
          ? [['terminal.openInputSession', { terminal, client: phone }, legacyOptions]]
          : []),
        inputFrame('prior-input', 1),
        ...chunks.map((text, index) => inputFrame(text, index + 2, false))
      ])
      expect(sink.writes.map((text) => Buffer.from(text))).toEqual(
        ['prior-input', ...chunks].map((text) => Buffer.from(text))
      )
      expect(sink.bracketOpen).toBe(false)
      expect(options.onSuccess).toHaveBeenCalledTimes(1)
      expect(options.onError).not.toHaveBeenCalled()
    }
  )
})

it.each([
  'disconnect',
  'pane switch',
  'replaced incarnation',
  'retired sender',
  'changed owner'
] as const)(
  'settles a partial ordered phone paste after %s without replaying it',
  async (interruption) => {
    const { client, options, sendRequest, connStateRef, activeHandleRef, showToast } = setup(true)
    const phone = 'fixture-phone'
    const nextPhone = 'another-fixture-phone'
    const originalHandle = 'term-1'
    const otherHandle = 'term-2'
    options.deviceTokenRef.current = phone
    const original = inertTerminal('original')
    const otherPane = inertTerminal('other')
    const successor = inertTerminal(original.binding.ptyId, 2)
    const terminals = new Map([
      [originalHandle, original],
      [otherHandle, otherPane]
    ])
    const terminalAt = (handle: string) => {
      const terminal = terminals.get(handle)
      if (!terminal) {
        throw new Error(`unknown fixture terminal ${handle}`)
      }
      return terminal
    }
    const sender = new MobileTerminalInputSender()
    const ledger = new TerminalInputSequenceLedger()
    let generation = 1
    const rpc = {
      ...client,
      getGeneration: () => generation,
      getState: () => connStateRef.current
    }
    options.clientRef.current = rpc
    const send: typeof options.sendTerminalUserInput = (client, params, request, admission) =>
      sender.request(client, params, true, request, admission)
    const paste = useMobileTerminalPaste({ ...options, client: rpc, sendTerminalUserInput: send })
    const chunkBytes = 64 * 1024 - BRACKETED_PASTE_END.length
    const first = 'a'.repeat(chunkBytes - BRACKETED_PASTE_START.length)
    const second = 'b'.repeat(chunkBytes)
    const third = 'c'.repeat(chunkBytes)
    const frames: { terminal: string; owner: string; token: string; seq: number; text: string }[] =
      []
    sendRequest.mockImplementation(async (method: string, params: unknown) => {
      if (method === 'terminal.openInputSession') {
        const { terminal, client } = TerminalOpenInputSession.parse(params)
        const inputSessionId = ledger.openStrictSession(client.id, terminalAt(terminal).binding)
        return { ok: true, result: { inputSessionId } }
      }
      expect(method).toBe('terminal.sendOrderedInput')
      const { terminal, client, inputSequence, text } = TerminalSendOrderedInput.parse(params)
      if (!client || text === undefined) {
        throw new Error('fixture input missing owner or text')
      }
      const { sessionId: token, seq } = inputSequence
      frames.push({ terminal, owner: client.id, token, seq, text })
      const admission = await ledger.admitStrict({
        owner: client.id,
        ptyId: terminalAt(terminal).binding.ptyId,
        token,
        seq,
        bytes: Buffer.byteLength(text),
        fingerprint: JSON.stringify(params),
        assertBinding(binding) {
          if (binding !== terminalAt(terminal).binding) {
            throw new Error('fixture stream replaced')
          }
        },
        async send() {
          terminalAt(terminal).accept(text)
          return 'applied'
        }
      })
      if (text === second) {
        switch (interruption) {
          case 'pane switch':
            activeHandleRef.current = otherHandle
            break
          case 'replaced incarnation':
            terminals.set(originalHandle, successor)
            activeHandleRef.current = otherHandle
            break
          case 'retired sender':
            activeHandleRef.current = otherHandle
            sender.cancel(originalHandle)
            break
          case 'changed owner':
            options.deviceTokenRef.current = nextPhone
            break
        }
      } else if (text === third && interruption === 'disconnect') {
        connStateRef.current = 'reconnecting'
        generation += 1
        sender.cancelAll()
        throw new Error('fixture dropped the receipt after admission')
      }
      return {
        ok: true,
        result: {
          inputSettlement:
            admission.kind === 'applied'
              ? 'accepted'
              : admission.kind === 'delivery-unknown'
                ? 'unconfirmed'
                : 'refused'
        }
      }
    })

    await paste(`${first}${second}${third}unsent-suffix`)
    expect(options.onSuccess).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Paste interrupted. Some text may have reached the terminal.',
      1500
    )

    const originalPrefix = [BRACKETED_PASTE_START + first, second]
    const closeOnOriginal = interruption === 'pane switch'
    const attemptedClose = closeOnOriginal || interruption === 'replaced incarnation'
    const frameTexts = [...originalPrefix]
    const admitted = [...originalPrefix]
    if (interruption === 'disconnect') {
      frameTexts.push(third)
      admitted.push(third)
    } else if (attemptedClose) {
      frameTexts.push(BRACKETED_PASTE_END)
      if (closeOnOriginal) {
        admitted.push(BRACKETED_PASTE_END)
      }
    }
    const originalToken = frames[0]?.token
    expect(frames).toEqual(
      frameTexts.map((text, index) => ({
        terminal: originalHandle,
        owner: phone,
        token: originalToken,
        seq: index + 1,
        text
      }))
    )
    expect(original.bracketOpen).toBe(!closeOnOriginal)
    expect(otherPane.writes).toEqual([])
    expect(successor.writes).toEqual([])

    connStateRef.current = 'connected'
    if (!closeOnOriginal) {
      terminals.set(originalHandle, successor)
    }
    const fresh = closeOnOriginal ? original : successor
    await expect(
      send(rpc, {
        terminal: originalHandle,
        client: { id: interruption === 'changed owner' ? nextPhone : phone, type: 'mobile' },
        text: 'fresh-input'
      })
    ).resolves.toBe('accepted')
    expect(fresh.ordinaryInput).toEqual(['fresh-input'])
    expect(fresh.bracketOpen).toBe(false)
    expect(original.writes).toEqual(closeOnOriginal ? [...admitted, 'fresh-input'] : admitted)
    expect(otherPane.writes).toEqual([])
    expect(successor.writes).toEqual(closeOnOriginal ? [] : ['fresh-input'])
  }
)
