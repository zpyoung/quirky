import { ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import { CHROME_EXTENSION_ID_PATTERN } from '../../shared/browser-extensions'
import {
  BROWSER_EXTENSION_SURFACE_CHANNEL,
  resolveExtensionDocument,
  type BrowserExtensionActionItem,
  type BrowserExtensionSurfaceKind,
  type BrowserExtensionSurfaceReply
} from '../../shared/browser-extension-surfaces'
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

const actionManifestSchema = z.object({ default_popup: z.string().optional() }).optional()
const extensionManifestSchema = z.object({
  action: actionManifestSchema,
  browser_action: actionManifestSchema,
  page_action: actionManifestSchema,
  side_panel: z.object({ default_path: z.string().optional() }).optional()
})

function extensionSurfaces(
  extension: Electron.Extension
): Partial<Record<BrowserExtensionSurfaceKind, string>> {
  const result = extensionManifestSchema.safeParse(extension.manifest)
  if (!result.success) {
    return {}
  }
  const {
    action,
    browser_action: browserAction,
    page_action: pageAction,
    side_panel: sidePanel
  } = result.data
  const popup = resolveExtensionDocument(
    extension.id,
    (action ?? browserAction ?? pageAction)?.default_popup
  )
  const panel = resolveExtensionDocument(extension.id, sidePanel?.default_path)
  return { ...(popup ? { popup } : {}), ...(panel ? { sidePanel: panel } : {}) }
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
      const surfaces = extensionSurfaces(extension)
      const kinds: BrowserExtensionSurfaceKind[] = []
      if (surfaces.popup) {
        kinds.push('popup')
      }
      if (surfaces.sidePanel) {
        kinds.push('sidePanel')
      }
      if (kinds.length) {
        items.push({ id: extension.id, name: extension.name, surfaces: kinds })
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
  const url = extension ? extensionSurfaces(extension)[request.surface] : null
  if (!url || !extension) {
    return null
  }
  return {
    surface: grantBrowserExtensionSurface({
      host,
      page,
      partition: owner.partition,
      extensionId: extension.id,
      url
    })
  }
}

export function registerBrowserExtensionSurfaceHandlers(): void {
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
