import { BrowserWindow, ipcMain, webContents, type WebContents } from 'electron'
import { z } from 'zod'
import { CHROME_EXTENSION_ID_PATTERN } from '../../shared/browser-extensions'
import {
  BROWSER_EXTENSION_ACTIONS_CHANGED_CHANNEL,
  BROWSER_EXTENSION_POPUP_CHANNEL,
  BROWSER_EXTENSION_SURFACE_CHANNEL,
  resolveExtensionDocument,
  type BrowserExtensionActionItem,
  type BrowserExtensionPopupRequest,
  type BrowserExtensionSurfaceKind,
  type BrowserExtensionSurfaceReply
} from '../../shared/browser-extension-surfaces'
import {
  readExtensionAction,
  registerExtensionActionUI
} from '../browser/extensions/api-runtime/action-api'
import { getActiveExtensionPageId } from '../browser/extensions/api-runtime/browser-tabs'
import { getBrowserExtensionPageTarget } from '../browser/extensions/browser-extension-page-target'
import {
  closeBrowserExtensionSurface,
  grantBrowserExtensionSurface
} from '../browser/extensions/browser-extension-surface-admission'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const pageId = z.string().min(1).max(256)
const requestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list'), browserPageId: pageId }),
  z.object({
    kind: z.literal('open'),
    browserPageId: pageId,
    extensionId: z.string().regex(CHROME_EXTENSION_ID_PATTERN),
    surface: z.enum(['popup', 'sidePanel'])
  }),
  z.object({ kind: z.literal('close'), token: z.uuid() })
])

const sidePanelManifest = z.object({
  side_panel: z.object({ default_path: z.string() })
})

function resolveSidePanel(extension: Electron.Extension): string | null {
  return resolveExtensionDocument(
    extension.id,
    sidePanelManifest.safeParse(extension.manifest).data?.side_panel.default_path
  )
}

async function handleRequest(
  host: WebContents,
  raw: unknown
): Promise<BrowserExtensionSurfaceReply> {
  const parsed = requestSchema.safeParse(raw)
  if (!parsed.success) {
    return null
  }
  const request = parsed.data
  if (request.kind === 'close') {
    closeBrowserExtensionSurface(host, request.token)
    return null
  }
  const owner = getBrowserExtensionPageTarget(host, request.browserPageId)
  if (!owner) {
    return null
  }
  const page = owner.guest
  const configured = await owner.profile.list()
  if (
    page.isDestroyed() ||
    page !== getBrowserExtensionPageTarget(host, request.browserPageId)?.guest
  ) {
    return null
  }
  if (request.kind === 'list') {
    const items: BrowserExtensionActionItem[] = []
    for (const entry of configured) {
      const extension = entry.enabled ? page.session.extensions.getExtension(entry.id) : null
      if (!extension) {
        continue
      }
      const action = readExtensionAction(page.session, extension, page)
      const kinds: BrowserExtensionSurfaceKind[] = []
      if (action.popup) {
        kinds.push('popup')
      }
      if (resolveSidePanel(extension)) {
        kinds.push('sidePanel')
      }
      if (kinds.length) {
        items.push({
          id: extension.id,
          name: extension.name,
          title: action.title || extension.name,
          surfaces: kinds
        })
      }
    }
    return { items }
  }
  const configuredEntry = configured.find(
    (entry) => entry.enabled && entry.id === request.extensionId
  )
  const extension = configuredEntry
    ? page.session.extensions.getExtension(configuredEntry.id)
    : null
  const url = extension
    ? request.surface === 'popup'
      ? readExtensionAction(page.session, extension, page).popup
      : resolveSidePanel(extension)
    : null
  if (!url || !extension) {
    return null
  }
  return {
    surface: grantBrowserExtensionSurface({
      host,
      page,
      partition: owner.partition,
      extension,
      url
    })
  }
}

export function registerBrowserExtensionSurfaceHandlers(): void {
  registerExtensionActionUI(
    async ({ session, extension, tabId, windowId, url }) => {
      const page = webContents.fromId(tabId)
      const host = page && !page.isDestroyed() ? page.hostWebContents : null
      const window = host ? BrowserWindow.fromWebContents(host) : null
      if (!page || !host || !window || page.session !== session || window.id !== windowId) {
        return false
      }
      const browserPageId = getActiveExtensionPageId(host)
      if (!browserPageId) {
        return false
      }
      const target = getBrowserExtensionPageTarget(host, browserPageId)
      const isTargetCurrent = () =>
        !window.isDestroyed() &&
        window.isVisible() &&
        !window.isMinimized() &&
        isTrustedBrowserRenderer(host) &&
        getActiveExtensionPageId(host) === browserPageId &&
        getBrowserExtensionPageTarget(host, browserPageId)?.guest === page
      if (target?.guest !== page || !isTargetCurrent()) {
        return false
      }
      const result = Promise.withResolvers<boolean>()
      const surface = grantBrowserExtensionSurface({
        host,
        page,
        partition: target.partition,
        extension,
        url,
        isTargetCurrent,
        onResult: result.resolve
      })
      const message: BrowserExtensionPopupRequest = {
        browserPageId,
        name: readExtensionAction(session, extension, page).title || extension.name,
        surface
      }
      try {
        host.send(BROWSER_EXTENSION_POPUP_CHANNEL, message)
      } catch {
        closeBrowserExtensionSurface(host, surface.token)
      }
      return result.promise
    },
    (session) => {
      for (const window of BrowserWindow.getAllWindows()) {
        const host = window.webContents
        const pageId = getActiveExtensionPageId(host)
        if (
          pageId &&
          isTrustedBrowserRenderer(host) &&
          getBrowserExtensionPageTarget(host, pageId)?.guest.session === session
        ) {
          host.send(BROWSER_EXTENSION_ACTIONS_CHANGED_CHANNEL, pageId)
        }
      }
    }
  )
  ipcMain.removeHandler(BROWSER_EXTENSION_SURFACE_CHANNEL)
  ipcMain.handle(
    BROWSER_EXTENSION_SURFACE_CHANNEL,
    (event, raw: unknown): Promise<BrowserExtensionSurfaceReply> | null => {
      const { sender, senderFrame } = event
      if (!isTrustedBrowserRenderer(sender) || !senderFrame || senderFrame !== sender.mainFrame) {
        return null
      }
      return handleRequest(sender, raw).catch(() => null)
    }
  )
}
