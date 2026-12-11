import { randomUUID } from 'node:crypto'
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  openStreamedExternalAppLink,
  toBrowserExternalAppUrl
} from '../browser/browser-external-app-launch'
import { browserPagePromptOrigin } from '../browser/browser-page-prompts'
import { isTrustedBrowserMainFrame } from './browser-renderer-trust'
import { abortWhenRendererGone } from './renderer-lifetime-abort'

const APPROVAL_TTL_MS = 30_000
const asking = new WeakMap<Electron.WebContents, { requestId: string; abort: AbortController }>()
const approvals = new WeakMap<
  Electron.WebContents,
  { token: string; frame: Electron.WebFrameMain; url: string; expires: number }
>()

async function confirm(
  event: IpcMainInvokeEvent,
  requestId: unknown,
  rawUrl: unknown,
  rawOrigin: unknown
): Promise<string | null> {
  const { sender, senderFrame } = event
  if (
    !senderFrame ||
    !isTrustedBrowserMainFrame(event) ||
    typeof requestId !== 'string' ||
    requestId.length > 128 ||
    typeof rawUrl !== 'string' ||
    rawUrl.length > 8192 ||
    asking.has(sender)
  ) {
    return null
  }
  const url = toBrowserExternalAppUrl(rawUrl)
  const window = BrowserWindow.fromWebContents(sender)
  if (!url || !window?.isVisible() || !window.isFocused()) {
    return null
  }
  const origin = browserPagePromptOrigin(typeof rawOrigin === 'string' ? rawOrigin : null)
  const lifetime = abortWhenRendererGone(sender)
  const abort = new AbortController()
  const signal = AbortSignal.any([lifetime.signal, abort.signal])
  approvals.delete(sender)
  asking.set(sender, { requestId, abort })
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      message: `Open this ${url.protocol.slice(0, -1)} link in another app?`,
      detail: origin
        ? `The page on ${origin} is running on a remote browser host.`
        : 'The request came from a remote browser host.',
      buttons: ['Cancel', 'Open'],
      defaultId: 0,
      cancelId: 0,
      signal
    })
    if (response !== 1 || signal.aborted || !isTrustedBrowserMainFrame(event)) {
      return null
    }
    const token = randomUUID()
    approvals.set(sender, {
      token,
      frame: senderFrame,
      url: url.href,
      expires: performance.now() + APPROVAL_TTL_MS
    })
    return token
  } finally {
    asking.delete(sender)
    lifetime.dispose()
  }
}

export function registerStreamedExternalAppApproval(): void {
  for (const channel of [
    'browser:confirmStreamedExternalAppLink',
    'browser:cancelStreamedExternalAppConfirmation',
    'browser:openStreamedExternalAppLink'
  ]) {
    ipcMain.removeHandler(channel)
  }
  ipcMain.handle('browser:confirmStreamedExternalAppLink', confirm)
  ipcMain.handle('browser:cancelStreamedExternalAppConfirmation', (event, requestId: unknown) => {
    const pending = asking.get(event.sender)
    if (pending && pending.requestId === requestId && isTrustedBrowserMainFrame(event)) {
      pending.abort.abort()
    }
  })
  ipcMain.handle('browser:openStreamedExternalAppLink', (event, token: unknown) => {
    const approval = approvals.get(event.sender)
    if (
      !approval ||
      approval.token !== token ||
      approval.frame !== event.senderFrame ||
      !isTrustedBrowserMainFrame(event)
    ) {
      return false
    }
    approvals.delete(event.sender)
    return approval.expires >= performance.now() ? openStreamedExternalAppLink(approval.url) : false
  })
}
