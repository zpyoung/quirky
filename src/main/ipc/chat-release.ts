import { BrowserWindow, ipcMain } from 'electron'
import {
  CHAT_RELEASE_CHANNELS as channels,
  type ChatReleaseFailureReason,
  type ChatReleaseStatus
} from '../../shared/chat-plugin/chat-release-status'
import type { ChatReleaseService } from '../chat-plugin/chat-release-service'
import { isTrustedUIRenderer } from './ui'

const FAILURE_REASONS: Record<ChatReleaseFailureReason, true> = {
  'render-error': true,
  'load-error': true,
  'incompatible-host': true,
  'renderer-gone': true,
  unresponsive: true,
  'confirm-timeout': true,
  interrupted: true,
  'missing-files': true
}

function requireTrustedRenderer(event: Electron.IpcMainInvokeEvent): void {
  if (!isTrustedUIRenderer(event.sender) || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Untrusted chat release request')
  }
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Invalid chat release ${label}`)
  }
  return value
}

function requireFailureReason(value: unknown): ChatReleaseFailureReason {
  if (typeof value !== 'string' || !Object.hasOwn(FAILURE_REASONS, value)) {
    throw new Error('Invalid chat release failure reason')
  }
  // SAFETY: membership in FAILURE_REASONS, a Record keyed by the full union, was just checked.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return value as ChatReleaseFailureReason
}

function pushStatusToRenderers(status: ChatReleaseStatus): void {
  for (const window of BrowserWindow.getAllWindows()) {
    const { webContents } = window
    if (!window.isDestroyed() && isTrustedUIRenderer(webContents)) {
      webContents.send(channels.changed, status)
    }
  }
}

export function registerChatReleaseHandlers(service: ChatReleaseService): void {
  service.onChanged(pushStatusToRenderers)

  ipcMain.handle(channels.getStatus, (event) => {
    requireTrustedRenderer(event)
    return service.getStatus()
  })
  ipcMain.handle(channels.checkForUpdate, (event) => {
    requireTrustedRenderer(event)
    return service.checkForUpdate()
  })
  ipcMain.handle(channels.installFromFile, (event, path: unknown) => {
    requireTrustedRenderer(event)
    return service.installFromFile(requireString(path, 'path'))
  })
  ipcMain.handle(channels.beginTrial, (event, releaseId: unknown) => {
    requireTrustedRenderer(event)
    return service.beginTrial(requireString(releaseId, 'release id'))
  })
  ipcMain.handle(channels.confirmTrial, (event, releaseId: unknown) => {
    requireTrustedRenderer(event)
    return service.confirmTrial(requireString(releaseId, 'release id'))
  })
  ipcMain.handle(
    channels.reportFailure,
    (event, releaseId: unknown, reason: unknown, detail: unknown) => {
      requireTrustedRenderer(event)
      return service.reportFailure(
        requireString(releaseId, 'release id'),
        requireFailureReason(reason),
        typeof detail === 'string' ? detail : ''
      )
    }
  )
  ipcMain.handle(channels.rollBack, (event) => {
    requireTrustedRenderer(event)
    return service.rollBack()
  })
  ipcMain.handle(channels.recoverWindow, (event) => {
    requireTrustedRenderer(event)
    return service.recoverWindow()
  })
  ipcMain.handle(channels.setAvatarOverride, (event, releaseId: unknown) => {
    requireTrustedRenderer(event)
    return service.setAvatarOverride(
      releaseId === null ? null : requireString(releaseId, 'release id')
    )
  })
}
