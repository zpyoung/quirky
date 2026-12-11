import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { app, nativeImage, Notification } from 'electron'
import { resolveExtensionDocument } from '../../../../shared/browser-extension-surfaces'
import { waitForNotificationDisplay } from '../../../ipc/native-notification-lifecycle'
import { readNotificationAuthorizationStatus } from '../../../ipc/notification-authorization-status'
import { isBackgroundLaunch } from '../../../window/foreground-activation-policy'

type Owner = { id: string; path: string; name: string }
type Options = {
  title?: string
  message?: string
  contextMessage?: string
  iconUrl?: string
  buttons?: { title: string }[]
  silent?: boolean
}
type Level = 'granted' | 'denied'
type DesktopEvent =
  | { kind: 'clicked' | 'failed' }
  | { kind: 'closed'; byUser: boolean }
  | { kind: 'action'; index: number }

const MAX_ICON_BYTES = 1024 * 1024
const MAX_ICON_DIMENSION = 512
const PNG_HEADER = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

async function readIcon(owner: Owner, value: string): Promise<Electron.NativeImage | undefined> {
  const target = resolveExtensionDocument(owner.id, value)
  if (!target) {
    return
  }
  try {
    const segments = new URL(target).pathname.slice(1).split('/').map(decodeURIComponent)
    if (
      segments.some(
        (segment) => !segment || segment === '.' || segment === '..' || /[/\\\0]/.test(segment)
      ) ||
      !segments.at(-1)?.toLowerCase().endsWith('.png')
    ) {
      return
    }
    // The admitted load copy is a regular file tree; never pass an extension-supplied path to Electron.
    const path = join(await realpath(owner.path), ...segments)
    if ((await realpath(path)) !== path) {
      return
    }
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      const { size } = info
      if (size < 24 || size > MAX_ICON_BYTES || !info.isFile()) {
        return
      }
      const buffer = Buffer.allocUnsafe(size)
      const { bytesRead } = await file.read(buffer, 0, size, 0)
      if (bytesRead !== size || !buffer.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)) {
        return
      }
      const width = buffer.readUInt32BE(16)
      const height = buffer.readUInt32BE(20)
      if (!width || !height || width > MAX_ICON_DIMENSION || height > MAX_ICON_DIMENSION) {
        return
      }
      const image = nativeImage.createFromBuffer(buffer)
      return image.isEmpty() ? undefined : image
    } finally {
      await file.close()
    }
  } catch {
    // An inaccessible or unsupported icon must not prevent delivery of the text.
    return undefined
  }
}

const listeners = new Set<(level: Level) => void>()
let lastLevel: Level | undefined
let generation = 0

async function permission(): Promise<Level> {
  const snapshot = generation
  // IsSupported can initialize Electron's presenter and request authorization on macOS.
  const granted =
    !isBackgroundLaunch() &&
    (await readNotificationAuthorizationStatus()) === 'authorized' &&
    Notification.isSupported()
  const level: Level = granted ? 'granted' : 'denied'
  if (snapshot === generation && listeners.size) {
    const previous = lastLevel
    lastLevel = level
    if (previous !== undefined && previous !== level) {
      for (const listener of listeners) {
        listener(level)
      }
    }
  }
  return level
}

function refreshPermission(): void {
  void permission()
}

export const extensionNotificationDesktop = {
  permission,
  watchPermission(listener: (level: Level) => void): () => void {
    listeners.add(listener)
    if (listeners.size === 1) {
      app.on('did-become-active', refreshPermission)
      refreshPermission()
    }
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        app.off('did-become-active', refreshPermission)
        lastLevel = undefined
        generation++
      }
    }
  },
  async show(
    owner: Owner,
    options: Options,
    current: () => boolean,
    emit: (event: DesktopEvent) => void
  ): Promise<(() => void) | undefined> {
    const icon = options.iconUrl ? await readIcon(owner, options.iconUrl) : undefined
    if (!current()) {
      return
    }
    const actions = options.buttons
      ?.slice(0, 2)
      .map(({ title }) => ({ type: 'button' as const, text: title }))
    const name = owner.name.replace(/\s+/g, ' ').trim().slice(0, 64) || owner.id
    // Electron generates a fresh native ID, independent of the extension's ID and every replacement.
    const notification = new Notification({
      title: `Extension: ${name} — ${options.title ?? ''}`,
      body: [options.message, options.contextMessage].filter(Boolean).join('\n'),
      silent: options.silent === true,
      icon,
      actions
    })
    let canceled = false
    let settled = false
    const detach = () => {
      notification.removeAllListeners('click')
      notification.removeAllListeners('action')
      notification.removeAllListeners('close')
    }
    const stop = (event: DesktopEvent) => {
      detach()
      emit(event)
    }
    notification.on('click', () => stop({ kind: 'clicked' }))
    notification.on('action', ({ actionIndex }) => {
      if (
        Number.isInteger(actionIndex) &&
        actionIndex >= 0 &&
        actionIndex < (actions?.length ?? 0)
      ) {
        emit({ kind: 'action', index: actionIndex })
      }
    })
    notification.on('close', ({ reason }) =>
      stop({ kind: 'closed', byUser: reason !== 'timedOut' && reason !== 'applicationHidden' })
    )
    const display = waitForNotificationDisplay(notification)
    void display.then((displayed) => {
      settled = true
      if (!displayed) {
        stop({ kind: 'failed' })
      }
      if (canceled || !displayed) {
        notification.close()
      }
    })
    notification.show()
    return () => {
      if (canceled) {
        return
      }
      detach()
      canceled = true
      // Electron may still be preparing a native attachment. Close after scheduling in that case.
      if (settled) {
        notification.close()
      }
    }
  }
}
