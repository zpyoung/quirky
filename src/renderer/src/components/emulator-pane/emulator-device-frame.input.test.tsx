// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { EMULATOR_KEYBOARD_PASTE_MAX_BYTES } from '../../../../shared/emulator-scrcpy-keyboard'
import { EmulatorDeviceFrame } from './emulator-device-frame'

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn()
  }
}))

type PointerInit = {
  button?: number
  clientX: number
  clientY: number
  pointerId?: number
}

const callRuntimeRpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc }))

class FakeWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 3

  static instances: FakeWebSocket[] = []

  binaryType: BinaryType = 'blob'
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onopen: (() => void) | null = null
  readyState = FakeWebSocket.CONNECTING
  readonly sent: Uint8Array[] = []
  readonly url: string

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (data instanceof Uint8Array) {
      this.sent.push(data)
      return
    }
    if (ArrayBuffer.isView(data)) {
      this.sent.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      return
    }
    if (data instanceof ArrayBuffer) {
      this.sent.push(new Uint8Array(data))
    }
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.()
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket)
  vi.stubGlobal('api', { app: { onKeyboardLayoutChanged: () => () => undefined } })
  callRuntimeRpc.mockReset().mockResolvedValue({ physicalKeys: false })
  FakeWebSocket.instances = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderFrame(props?: {
  onGesture?: (points: unknown[]) => void
  onTap?: (x: number, y: number) => void
  android?: boolean
}): void {
  act(() => {
    root.render(
      <EmulatorDeviceFrame
        worktreeId="wt-1"
        previewUrl={
          props?.android ? 'scrcpy://emulator-5554' : 'http://127.0.0.1:3100/stream.mjpeg'
        }
        wsUrl={props?.android ? undefined : 'ws://127.0.0.1:3100/ws'}
        loading={false}
        isLive={true}
        visualOrientation="portrait"
        isActive={true}
        onTap={props?.onTap ?? vi.fn()}
        onGesture={props?.onGesture ?? vi.fn()}
      />
    )
  })
}

function getScreen(): HTMLDivElement {
  const screen = container.querySelector<HTMLDivElement>('[aria-label="Emulator screen"]')
  if (!screen) {
    throw new Error('Emulator screen not rendered')
  }
  screen.getBoundingClientRect = () =>
    ({
      bottom: 200,
      height: 200,
      left: 0,
      right: 100,
      top: 0,
      width: 100,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect
  screen.setPointerCapture = vi.fn()
  return screen
}

function pointerEvent(type: string, init: PointerInit): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    button: { value: init.button ?? 0 },
    clientX: { value: init.clientX },
    clientY: { value: init.clientY },
    pointerId: { value: init.pointerId ?? 1 }
  })
  return event
}

function wheelEvent(init: {
  clientX: number
  clientY: number
  deltaX: number
  deltaY: number
}): Event {
  const event = new Event('wheel', { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    clientX: { value: init.clientX },
    clientY: { value: init.clientY },
    deltaMode: { value: 0 },
    deltaX: { value: init.deltaX },
    deltaY: { value: init.deltaY }
  })
  return event
}

function keyEvent(
  type: string,
  init: {
    altKey?: boolean
    capsLock?: boolean
    code?: string
    ctrlKey?: boolean
    isComposing?: boolean
    key: string
    metaKey?: boolean
    shiftKey?: boolean
  }
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    altKey: { value: init.altKey ?? false },
    code: { value: init.code ?? '' },
    getModifierState: { value: (key: string) => key === 'CapsLock' && init.capsLock === true },
    ctrlKey: { value: init.ctrlKey ?? false },
    isComposing: { value: init.isComposing ?? false },
    keyCode: { value: init.isComposing ? 229 : 0 },
    key: { value: init.key },
    metaKey: { value: init.metaKey ?? false },
    shiftKey: { value: init.shiftKey ?? false }
  })
  return event
}

function pasteEvent(text: string): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      getData: vi.fn((type: string) => (type === 'text' ? text : ''))
    }
  })
  return event
}

async function enableCapture(screen: HTMLElement): Promise<void> {
  await act(async () => {
    screen.dispatchEvent(keyEvent('keydown', { key: 'Enter' }))
  })
}

function decodedSentMessages(tag: number): unknown[] {
  const ws = FakeWebSocket.instances[0]
  if (!ws) {
    return []
  }
  return ws.sent
    .filter((frame) => frame[0] === tag)
    .map((frame) => JSON.parse(new TextDecoder().decode(frame.subarray(1))))
}

function decodedSentTouches(): unknown[] {
  return decodedSentMessages(0x03)
}

function decodedSentKeyboardFrames(): unknown[] {
  return decodedSentMessages(0x06)
}

describe('EmulatorDeviceFrame input', () => {
  it('streams pointer drag phases directly to serve-sim', () => {
    const onGesture = vi.fn()
    renderFrame({ onGesture })
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()

    act(() => {
      screen.dispatchEvent(pointerEvent('pointerdown', { clientX: 50, clientY: 160 }))
      screen.dispatchEvent(pointerEvent('pointermove', { clientX: 50, clientY: 100 }))
      screen.dispatchEvent(pointerEvent('pointerup', { clientX: 50, clientY: 40 }))
    })

    expect(decodedSentTouches()).toEqual([
      { type: 'begin', x: 0.5, y: 0.8 },
      { type: 'move', x: 0.5, y: 0.5 },
      { type: 'end', x: 0.5, y: 0.2 }
    ])
    expect(onGesture).not.toHaveBeenCalled()
  })

  it('marks bottom-origin pointer drags as serve-sim edge gestures', () => {
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()

    act(() => {
      screen.dispatchEvent(pointerEvent('pointerdown', { clientX: 50, clientY: 196 }))
      screen.dispatchEvent(pointerEvent('pointermove', { clientX: 50, clientY: 120 }))
      screen.dispatchEvent(pointerEvent('pointerup', { clientX: 50, clientY: 40 }))
    })

    expect(decodedSentTouches()).toEqual([
      { type: 'begin', x: 0.5, y: 0.98, edge: 3 },
      { type: 'move', x: 0.5, y: 0.6, edge: 3 },
      { type: 'end', x: 0.5, y: 0.2, edge: 3 }
    ])
  })

  it('forwards focused keyboard text as serve-sim HID frames', async () => {
    vi.useFakeTimers()
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()

    await enableCapture(screen)
    act(() => {
      screen.dispatchEvent(keyEvent('keydown', { key: 'A' }))
    })

    expect(decodedSentKeyboardFrames()).toEqual([{ type: 'down', usage: 225 }])

    act(() => {
      vi.advanceTimersByTime(12)
    })

    expect(decodedSentKeyboardFrames()).toEqual([
      { type: 'down', usage: 225 },
      { type: 'down', usage: 4 },
      { type: 'up', usage: 4 },
      { type: 'up', usage: 225 }
    ])
  })

  it('pastes focused paste text through the simulator pasteboard in one call', async () => {
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()
    const paste = pasteEvent('Merhaba şğü')

    await enableCapture(screen)
    await act(async () => {
      screen.dispatchEvent(paste)
      await Promise.resolve()
    })

    expect(paste.defaultPrevented).toBe(true)
    expect(callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'emulator.type', {
      paste: true,
      text: 'Merhaba şğü',
      worktree: 'wt-1'
    })
    expect(decodedSentKeyboardFrames()).toEqual([])
  })

  it('sends Android text, matching hardware keys, and multiline paste to the live video subscription', async () => {
    vi.stubGlobal(
      'VideoDecoder',
      class {
        state = 'unconfigured'
        close(): void {}
      }
    )
    vi.stubGlobal('EncodedVideoChunk', class {})
    const startVideoStream = vi.fn(async (payload: { streamId: string }) => payload)
    const sendScrcpyKeyboard = vi.fn(async () => true)
    vi.stubGlobal('api', {
      emulator: { startVideoStream, stopVideoStream: async () => {}, sendScrcpyKeyboard }
    })
    renderFrame({ android: true })
    const screen = getScreen()
    await enableCapture(screen)
    await act(async () => {
      screen.dispatchEvent(keyEvent('keydown', { code: 'KeyA', key: 'a' }))
      screen.dispatchEvent(keyEvent('keydown', { code: 'KeyE', key: 'é' }))
      screen.dispatchEvent(keyEvent('keydown', { code: 'ArrowLeft', key: 'ArrowLeft' }))
      screen.dispatchEvent(pasteEvent('日本語\nnext line\n'))
      screen.dispatchEvent(keyEvent('keydown', { key: 'Escape' }))
      screen.dispatchEvent(keyEvent('keydown', { code: 'KeyB', key: 'b' }))
    })

    const streamId = startVideoStream.mock.calls[0][0].streamId
    expect(sendScrcpyKeyboard.mock.calls).toEqual([
      [{ streamId, input: { kind: 'text', text: 'a', hardware: { usage: 4, shift: false } } }],
      [{ streamId, input: { kind: 'text', text: 'é' } }],
      [
        {
          streamId,
          input: {
            kind: 'key',
            key: 'ArrowLeft',
            shift: false,
            hardware: { usage: 80, shift: false }
          }
        }
      ],
      [{ streamId, input: { kind: 'text', text: '日本語\nnext line\n', paste: true } }],
      [{ streamId, cancel: true }]
    ])
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('rejects oversized screen paste without scheduling keyboard frames', async () => {
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()
    const paste = pasteEvent('a'.repeat(EMULATOR_KEYBOARD_PASTE_MAX_BYTES + 1))

    await enableCapture(screen)
    await act(async () => {
      screen.dispatchEvent(paste)
      await Promise.resolve()
    })

    expect(paste.defaultPrevented).toBe(true)
    expect(callRuntimeRpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'emulator.type',
      expect.anything()
    )
    expect(toast.error).toHaveBeenCalledWith('Paste is too large for emulator keyboard input.')
  })

  it('releases pressed keyboard usages when delayed frames are canceled by cleanup', async () => {
    vi.useFakeTimers()
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()

    await enableCapture(screen)
    act(() => {
      screen.dispatchEvent(keyEvent('keydown', { key: 'A' }))
    })

    expect(decodedSentKeyboardFrames()).toEqual([{ type: 'down', usage: 225 }])

    act(() => {
      root.render(<div />)
    })

    expect(decodedSentKeyboardFrames()).toEqual([
      { type: 'down', usage: 225 },
      { type: 'up', usage: 225 }
    ])
  })

  it('does not trap Tab focus until keyboard capture is explicitly active', async () => {
    vi.useFakeTimers()
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()
    expect(screen.getAttribute('role')).toBe('application')

    const tabBeforeCapture = keyEvent('keydown', { key: 'Tab' })
    act(() => {
      screen.dispatchEvent(tabBeforeCapture)
    })

    expect(tabBeforeCapture.defaultPrevented).toBe(false)
    expect(decodedSentKeyboardFrames()).toEqual([])

    const enterCapture = keyEvent('keydown', { key: 'Enter' })
    const tabDuringCapture = keyEvent('keydown', { key: 'Tab', shiftKey: true })
    await act(async () => {
      screen.dispatchEvent(enterCapture)
    })
    act(() => {
      screen.dispatchEvent(tabDuringCapture)
    })

    expect(enterCapture.defaultPrevented).toBe(true)
    expect(tabDuringCapture.defaultPrevented).toBe(true)

    act(() => {
      vi.advanceTimersByTime(12)
    })

    expect(decodedSentKeyboardFrames()).toEqual([
      { type: 'down', usage: 225 },
      { type: 'down', usage: 43 },
      { type: 'up', usage: 43 },
      { type: 'up', usage: 225 }
    ])

    const escapeCapture = keyEvent('keydown', { key: 'Escape' })
    const tabAfterEscape = keyEvent('keydown', { key: 'Tab' })
    act(() => {
      screen.dispatchEvent(escapeCapture)
      screen.dispatchEvent(tabAfterEscape)
    })

    expect(escapeCapture.defaultPrevented).toBe(true)
    expect(tabAfterEscape.defaultPrevented).toBe(false)
  })

  it('sends the physical key once the simulator follows the Mac keyboard layout', async () => {
    vi.useFakeTimers()
    let finishSync: (result: { physicalKeys: boolean }) => void = () => {}
    callRuntimeRpc.mockReturnValue(new Promise((resolve) => (finishSync = resolve)))
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()

    // Turkish Q: the key right of L types "ş" ("Ş" with Caps Lock), Option+Q types "@".
    act(() => {
      screen.dispatchEvent(keyEvent('keydown', { key: 'Enter' }))
      screen.dispatchEvent(keyEvent('keydown', { code: 'Semicolon', key: 'ş' }))
    })
    expect(decodedSentKeyboardFrames()).toEqual([])
    await act(async () => {
      finishSync({ physicalKeys: true })
    })
    act(() => {
      vi.runAllTimers()
      screen.dispatchEvent(keyEvent('keydown', { altKey: true, code: 'KeyQ', key: '@' }))
      vi.runAllTimers()
      screen.dispatchEvent(keyEvent('keydown', { capsLock: true, code: 'Semicolon', key: 'Ş' }))
      vi.runAllTimers()
    })

    expect(callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'emulator.syncKeyboardLayout', {
      worktree: 'wt-1'
    })
    expect(decodedSentKeyboardFrames()).toEqual([
      { type: 'down', usage: 0x33 },
      { type: 'up', usage: 0x33 },
      { type: 'down', usage: 0xe2 },
      { type: 'down', usage: 0x14 },
      { type: 'up', usage: 0x14 },
      { type: 'up', usage: 0xe2 },
      { type: 'down', usage: 0xe1 },
      { type: 'down', usage: 0x33 },
      { type: 'up', usage: 0x33 },
      { type: 'up', usage: 0xe1 }
    ])
  })

  it('types text a Mac input method composed, then the keys typed after it', async () => {
    vi.useFakeTimers()
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()
    const proxy = screen.querySelector<HTMLTextAreaElement>('[data-emulator-keyboard-proxy]')!
    await enableCapture(screen)
    let finishType: () => void = () => {}
    callRuntimeRpc.mockReturnValue(new Promise<void>((resolve) => (finishType = resolve)))

    // Pinyin: keys spent composing reach neither the simulator nor anything but the proxy.
    const composingKey = keyEvent('keydown', { code: 'KeyN', isComposing: true, key: 'n' })
    act(() => {
      proxy.dispatchEvent(composingKey)
      proxy.value = '你好'
      proxy.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }))
      // Space right after the commit must not land before the composed text.
      proxy.dispatchEvent(keyEvent('keydown', { code: 'Space', key: ' ' }))
      // Punctuation committed while the first commit is in flight goes as one commit.
      for (const mark of ['，', '。']) {
        proxy.value = mark
        proxy.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: false }))
      }
      vi.runAllTimers()
    })
    expect(composingKey.defaultPrevented).toBe(false)
    expect(proxy.value).toBe('')
    expect(callRuntimeRpc).toHaveBeenLastCalledWith({ kind: 'local' }, 'emulator.type', {
      text: '你好',
      worktree: 'wt-1'
    })
    expect(decodedSentKeyboardFrames()).toEqual([])

    callRuntimeRpc.mockResolvedValue(undefined)
    await act(async () => {
      finishType()
    })
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(decodedSentKeyboardFrames()).toEqual([
      { type: 'down', usage: 0x2c },
      { type: 'up', usage: 0x2c }
    ])
    expect(callRuntimeRpc).toHaveBeenLastCalledWith({ kind: 'local' }, 'emulator.type', {
      text: '，。',
      worktree: 'wt-1'
    })
  })

  it('leaves dead keys to a simulator that follows the Mac layout', async () => {
    vi.useFakeTimers()
    callRuntimeRpc.mockResolvedValue({ physicalKeys: true })
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()
    const proxy = screen.querySelector<HTMLTextAreaElement>('[data-emulator-keyboard-proxy]')!
    await enableCapture(screen)

    // Option+E then E: the simulator composes "é" from the physical keys, so the Mac's "é" is dropped.
    act(() => {
      proxy.dispatchEvent(keyEvent('keydown', { altKey: true, code: 'KeyE', key: 'Dead' }))
      vi.runAllTimers()
      proxy.dispatchEvent(keyEvent('keydown', { code: 'KeyE', isComposing: true, key: 'é' }))
      vi.runAllTimers()
      proxy.value = 'é'
      proxy.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'é' }))
    })

    expect(callRuntimeRpc).not.toHaveBeenCalledWith(
      { kind: 'local' },
      'emulator.type',
      expect.anything()
    )
    expect(decodedSentKeyboardFrames()).toEqual([
      { type: 'down', usage: 0xe2 },
      { type: 'down', usage: 0x08 },
      { type: 'up', usage: 0x08 },
      { type: 'up', usage: 0xe2 },
      { type: 'down', usage: 0x08 },
      { type: 'up', usage: 0x08 }
    ])
  })

  it('keeps a dead key typed during a commit when the simulator does not follow the Mac layout', async () => {
    vi.useFakeTimers()
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()
    const proxy = screen.querySelector<HTMLTextAreaElement>('[data-emulator-keyboard-proxy]')!
    await enableCapture(screen)
    let finishType: () => void = () => {}
    callRuntimeRpc.mockReturnValue(new Promise<void>((resolve) => (finishType = resolve)))

    const deadKey = keyEvent('keydown', { altKey: true, code: 'KeyE', key: 'Dead' })
    act(() => {
      proxy.value = '你好'
      proxy.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }))
      // Option+E then E while 你好 is still being typed: the Mac composes "é".
      proxy.dispatchEvent(deadKey)
      proxy.value = 'é'
      proxy.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'é' }))
    })
    callRuntimeRpc.mockResolvedValue(undefined)
    await act(async () => {
      finishType()
      await vi.runAllTimersAsync()
    })

    expect(deadKey.defaultPrevented).toBe(false)
    expect(callRuntimeRpc).toHaveBeenLastCalledWith({ kind: 'local' }, 'emulator.type', {
      text: 'é',
      worktree: 'wt-1'
    })
  })

  it('drops input still held when the pane closes', async () => {
    vi.useFakeTimers()
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()
    const proxy = screen.querySelector<HTMLTextAreaElement>('[data-emulator-keyboard-proxy]')!
    await enableCapture(screen)
    let finishType: () => void = () => {}
    callRuntimeRpc.mockReturnValue(new Promise<void>((resolve) => (finishType = resolve)))
    act(() => {
      proxy.value = '你好'
      proxy.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }))
      proxy.value = '。'
      proxy.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: false }))
    })

    act(() => root.render(<div />))
    callRuntimeRpc.mockClear().mockResolvedValue(undefined)
    await act(async () => {
      finishType()
      await vi.runAllTimersAsync()
    })

    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('leaves a dead key to the Mac while a layout sync is still in flight', async () => {
    vi.useFakeTimers()
    let layoutChanged: (event: { phase: string }) => void = () => {}
    vi.stubGlobal('api', {
      app: {
        onKeyboardLayoutChanged: (listener: typeof layoutChanged) => {
          layoutChanged = listener
          return () => undefined
        }
      }
    })
    callRuntimeRpc.mockResolvedValue({ physicalKeys: true })
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()
    const proxy = screen.querySelector<HTMLTextAreaElement>('[data-emulator-keyboard-proxy]')!
    await enableCapture(screen)

    // The Mac switches input source; the new layout may have no simulator twin.
    callRuntimeRpc.mockReturnValue(new Promise(() => {}))
    act(() => layoutChanged({ phase: 'invalidated' }))
    const deadKey = keyEvent('keydown', { altKey: true, code: 'KeyE', key: 'Dead' })
    act(() => {
      proxy.dispatchEvent(deadKey)
    })

    expect(deadKey.defaultPrevented).toBe(false)
  })

  it('leaves host modifier shortcuts alone while focused', () => {
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()

    act(() => {
      screen.dispatchEvent(keyEvent('keydown', { key: 'p', metaKey: true }))
      screen.dispatchEvent(keyEvent('keydown', { key: 'p', ctrlKey: true }))
    })

    expect(decodedSentKeyboardFrames()).toEqual([])
  })

  it('turns trackpad wheel input into a live touch scroll', () => {
    vi.useFakeTimers()
    renderFrame()
    act(() => {
      FakeWebSocket.instances[0]?.open()
    })
    const screen = getScreen()

    act(() => {
      screen.dispatchEvent(wheelEvent({ clientX: 50, clientY: 100, deltaX: 0, deltaY: 80 }))
    })

    expect(decodedSentTouches()).toEqual([
      { type: 'begin', x: 0.5, y: 0.5 },
      { type: 'move', x: 0.5, y: 0.020000000000000018 }
    ])

    act(() => {
      vi.advanceTimersByTime(80)
    })

    expect(decodedSentTouches()).toEqual([
      { type: 'begin', x: 0.5, y: 0.5 },
      { type: 'move', x: 0.5, y: 0.020000000000000018 },
      { type: 'end', x: 0.5, y: 0.020000000000000018 }
    ])
  })
})
