import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { scrcpyVideoRegistry } from '../emulator/scrcpy-video-registry'
import { emulatorProbe } from '../emulator/emulator-probe'
import { abortWhenRendererGone } from './renderer-lifetime-abort'
import { isTrustedUIRenderer } from './ui'
import {
  ANDROID_NAVIGATION_KEY_CODES,
  type AndroidNavigationKey,
  type ScrcpyKeyboardInput
} from '../../shared/emulator-scrcpy-keyboard'

function isAndroidNavigationKey(value: unknown): value is AndroidNavigationKey {
  return typeof value === 'string' && Object.hasOwn(ANDROID_NAVIGATION_KEY_CODES, value)
}

function parseScrcpyKeyboard(value: unknown): ScrcpyKeyboardInput | null {
  if (typeof value !== 'object' || !value || !('kind' in value)) {
    return null
  }
  const hardware = 'hardware' in value ? value.hardware : undefined
  let keyUsage: ScrcpyKeyboardInput['hardware']
  if (hardware !== undefined) {
    if (
      typeof hardware !== 'object' ||
      !hardware ||
      !('usage' in hardware) ||
      !('shift' in hardware)
    ) {
      return null
    }
    const { usage, shift } = hardware
    if (
      typeof usage !== 'number' ||
      !Number.isInteger(usage) ||
      !((usage >= 4 && usage <= 56) || (usage >= 74 && usage <= 82)) ||
      typeof shift !== 'boolean'
    ) {
      return null
    }
    keyUsage = { usage, shift }
  }
  if (value.kind === 'text' && 'text' in value && typeof value.text === 'string') {
    const paste = 'paste' in value && value.paste === true
    return { kind: 'text', text: value.text, paste, hardware: paste ? undefined : keyUsage }
  }
  if (value.kind === 'key' && 'key' in value && isAndroidNavigationKey(value.key)) {
    return {
      kind: 'key',
      key: value.key,
      shift: 'shift' in value && value.shift === true,
      hardware: keyUsage
    }
  }
  return null
}

// Bridges the main-process scrcpy video registry to renderer subscribers. The
// renderer calls emulator:videoStreamStart with a deviceId; meta + H.264 access
// units arrive on emulator:videoStreamMeta / emulator:videoStreamFrame. Mirrors
// the MJPEG emulator-frame-stream handler but for the Android H.264 path.
export function registerEmulatorVideoStreamHandlers(): void {
  type Subscription = {
    owner: WebContents
    deviceId: string
    keyboardLifetime: AbortController
    unsubscribe: () => void
    disposeLifetime: () => void
    startTimer: ReturnType<typeof setTimeout> | null
  }
  const subscriptions = new Map<string, Subscription>()

  const stopSubscription = (streamId: string, owner?: WebContents): void => {
    const subscription = subscriptions.get(streamId)
    if (!subscription || (owner && subscription.owner !== owner)) {
      return
    }
    subscriptions.delete(streamId)
    subscription.keyboardLifetime.abort()
    if (subscription.startTimer !== null) {
      clearTimeout(subscription.startTimer)
    }
    subscription.disposeLifetime()
    subscription.unsubscribe()
  }

  ipcMain.handle(
    'emulator:videoStreamStart',
    (event, args: { deviceId: string; streamId?: string }) => {
      const owner = event.sender
      if (!BrowserWindow.fromWebContents(owner)) {
        throw new Error('Emulator video stream must originate from a BrowserWindow.')
      }
      if (typeof args?.deviceId !== 'string') {
        throw new Error('Emulator video stream requires a deviceId string.')
      }
      emulatorProbe('video.subscribe', { deviceId: args.deviceId })
      const streamId = args.streamId ?? randomUUID()
      const existing = subscriptions.get(streamId)
      if (existing && existing.owner !== owner) {
        throw new Error('Video stream id is already in use by another renderer')
      }
      stopSubscription(streamId, owner)
      const lifetime = abortWhenRendererGone(owner)
      const onRendererGone = (): void => stopSubscription(streamId, owner)
      const pendingSubscription: Subscription = {
        owner,
        deviceId: args.deviceId,
        keyboardLifetime: new AbortController(),
        unsubscribe: () => {},
        disposeLifetime: () => {
          lifetime.signal.removeEventListener('abort', onRendererGone)
          lifetime.dispose()
        },
        startTimer: null
      }
      subscriptions.set(streamId, pendingSubscription)
      lifetime.signal.addEventListener('abort', onRendererGone, { once: true })
      pendingSubscription.startTimer = setTimeout(() => {
        pendingSubscription.startTimer = null
        if (owner.isDestroyed() || subscriptions.get(streamId) !== pendingSubscription) {
          return
        }
        const unsubscribe = scrcpyVideoRegistry.subscribe(args.deviceId, (videoEvent) => {
          if (owner.isDestroyed()) {
            return
          }
          if (videoEvent.type === 'end') {
            stopSubscription(streamId, owner)
            // Shares the MJPEG error channel; the renderer matches it by stream id.
            owner.send('emulator:frameStreamError', {
              streamId,
              message: 'The Android video stream ended.'
            })
          } else if (videoEvent.type === 'meta') {
            owner.send('emulator:videoStreamMeta', {
              streamId,
              deviceId: args.deviceId,
              meta: videoEvent.meta
            })
          } else {
            owner.send('emulator:videoStreamFrame', {
              streamId,
              deviceId: args.deviceId,
              ...videoEvent.frame
            })
          }
        })
        pendingSubscription.unsubscribe = unsubscribe
      }, 0)
      return { streamId }
    }
  )

  ipcMain.handle('emulator:videoStreamStop', (event, args: { streamId: string }) => {
    stopSubscription(args.streamId, event.sender)
  })

  ipcMain.handle(
    'emulator:scrcpyKeyboard',
    (
      event,
      args: { streamId?: unknown; input?: unknown; cancel?: unknown }
    ): Promise<boolean> | boolean => {
      if (
        !isTrustedUIRenderer(event.sender) ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        return false
      }
      const subscription =
        typeof args?.streamId === 'string' ? subscriptions.get(args.streamId) : undefined
      if (
        !subscription ||
        subscription.owner !== event.sender ||
        subscription.startTimer !== null
      ) {
        return false
      }
      if (args.cancel === true) {
        subscription.keyboardLifetime.abort()
        subscription.keyboardLifetime = new AbortController()
        return true
      }
      const keyboard = scrcpyVideoRegistry.getKeyboard(subscription.deviceId)
      const input = parseScrcpyKeyboard(args.input)
      return keyboard && input ? keyboard(input, subscription.keyboardLifetime.signal) : false
    }
  )
}
