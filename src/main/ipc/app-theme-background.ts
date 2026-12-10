import { randomUUID } from 'node:crypto'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import {
  APP_THEME_BACKGROUND_CHANNELS as channels,
  type AppThemeBackgroundChoice
} from '../../shared/app-theme-background'
import {
  createAppThemeBackgroundFile,
  encodeAppThemeBackgroundImage,
  readAppThemeBackgroundFile
} from '../media/app-theme-background-file'
import { isTrustedUIRenderer } from './ui'

function requireTrustedRenderer(event: Electron.IpcMainInvokeEvent): void {
  if (!isTrustedUIRenderer(event.sender) || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Untrusted theme background request')
  }
}

export function registerAppThemeBackgroundHandlers(profileDirectory: string): void {
  const file = createAppThemeBackgroundFile(profileDirectory)
  let busy = false
  let pending: { id: string; frame: Electron.WebFrameMain | null; bytes: Buffer } | undefined

  ipcMain.handle(channels.hasImage, (event) => {
    requireTrustedRenderer(event)
    return file.hasImage()
  })
  ipcMain.handle(channels.read, (event) => {
    requireTrustedRenderer(event)
    return file.read()
  })
  ipcMain.handle(channels.choose, async (event): Promise<AppThemeBackgroundChoice> => {
    requireTrustedRenderer(event)
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner || busy) {
      return { status: 'canceled' }
    }
    pending = undefined
    busy = true
    try {
      const result = await dialog.showOpenDialog(owner, {
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
      })
      const selectedPath = result.filePaths[0]
      if (result.canceled || !selectedPath || event.sender.isDestroyed()) {
        return { status: 'canceled' }
      }
      requireTrustedRenderer(event)
      const image = await readAppThemeBackgroundFile(selectedPath)
      if (!image) {
        return { status: 'invalid-image' }
      }
      requireTrustedRenderer(event)
      const id = randomUUID()
      pending = { id, frame: event.senderFrame, bytes: image.bytes }
      return { status: 'selected', id, image: encodeAppThemeBackgroundImage(image) }
    } finally {
      busy = false
    }
  })
  ipcMain.handle(channels.finishChoice, async (event, id: unknown, decoded: unknown) => {
    requireTrustedRenderer(event)
    if (busy || !pending || pending.id !== id || pending.frame !== event.senderFrame) {
      throw new Error('Theme background selection expired')
    }
    const { bytes } = pending
    pending = undefined
    if (decoded !== true) {
      return
    }
    busy = true
    try {
      await file.replace(bytes)
      if (!event.sender.isDestroyed()) {
        event.sender.send(channels.changed)
      }
    } finally {
      busy = false
    }
  })
  ipcMain.handle(channels.remove, async (event) => {
    requireTrustedRenderer(event)
    if (busy) {
      throw new Error('A theme background update is in progress')
    }
    pending = undefined
    busy = true
    try {
      await file.remove()
      if (!event.sender.isDestroyed()) {
        event.sender.send(channels.changed)
      }
    } finally {
      busy = false
    }
  })
}
