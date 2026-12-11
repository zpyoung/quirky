import type { Socket } from 'node:net'
import {
  ANDROID_NAVIGATION_KEY_CODES,
  EMULATOR_KEYBOARD_PASTE_MAX_BYTES,
  type ScrcpyKeyboardInput
} from '../../../shared/emulator-scrcpy-keyboard'
import {
  SCRCPY_INJECT_TEXT_MAX_BYTES,
  encodeScrcpyKeyboardCreate,
  encodeScrcpyKeyboardPress,
  encodeScrcpyKeyPress,
  encodeScrcpyText
} from './scrcpy-keyboard-protocol'

const MAX_PENDING_INPUTS = 64
// Android handles PASTE asynchronously; hold later input until it has had time to read the guest clipboard.
const CLIPBOARD_SETTLE_MS = 250
// UHID is registered asynchronously by Android's input manager.
const UHID_SETTLE_MS = 250

function waitForAndroidInput(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

export class ScrcpyKeyboardChannel {
  private tail = Promise.resolve(false)
  private pending = 0
  private keyboardCreated = false

  constructor(
    private readonly socket: Socket,
    private readonly supportsHardwareKeyboard: boolean
  ) {}

  send(input: ScrcpyKeyboardInput, signal?: AbortSignal): Promise<boolean> {
    if (this.socket.destroyed || signal?.aborted || this.pending >= MAX_PENDING_INPUTS) {
      return Promise.resolve(false)
    }
    if (
      input.kind === 'text' &&
      Buffer.byteLength(input.text) > EMULATOR_KEYBOARD_PASTE_MAX_BYTES
    ) {
      return Promise.resolve(false)
    }
    this.pending++
    const result = this.tail.then(async () => {
      if (this.socket.destroyed || signal?.aborted) {
        return false
      }
      return this.deliver(input, signal)
    })
    this.tail = result.catch(() => false)
    return this.tail.finally(() => this.pending--)
  }

  private async deliver(input: ScrcpyKeyboardInput, signal?: AbortSignal): Promise<boolean> {
    if (input.hardware && this.supportsHardwareKeyboard) {
      if (!this.keyboardCreated) {
        if (!(await this.write(encodeScrcpyKeyboardCreate()))) {
          return false
        }
        this.keyboardCreated = true
        await waitForAndroidInput(UHID_SETTLE_MS)
      }
      return (
        !signal?.aborted &&
        this.write(encodeScrcpyKeyboardPress(input.hardware.usage, input.hardware.shift))
      )
    }
    if (input.kind === 'key') {
      return this.write(encodeScrcpyKeyPress(ANDROID_NAVIGATION_KEY_CODES[input.key], input.shift))
    }
    const text = input.text.replace(/\r\n?/g, '\n')
    if (!text) {
      return false
    }
    const byteLength = Buffer.byteLength(text)
    // INJECT_TEXT is limited to what Android's virtual keyboard can type.
    const paste =
      input.paste || byteLength > SCRCPY_INJECT_TEXT_MAX_BYTES || /[^\t\n\x20-\x7e]/.test(text)
    const written = await this.write(encodeScrcpyText(text, byteLength, paste))
    if (written && paste) {
      await waitForAndroidInput(CLIPBOARD_SETTLE_MS)
    }
    return written
  }

  private write(packet: Buffer): Promise<boolean> {
    if (this.socket.destroyed || !this.socket.writable) {
      return Promise.resolve(false)
    }
    const { promise, resolve } = Promise.withResolvers<boolean>()
    this.socket.write(packet, (error) => resolve(!error))
    return promise
  }
}
