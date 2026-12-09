import { CHROME_EXTENSION_ID_PATTERN } from './browser-extensions'

export type BrowserExtensionSurfaceKind = 'popup' | 'sidePanel'

export type BrowserExtensionActionItem = {
  id: string
  name: string
  title: string
  action: 'popup' | 'click' | 'sidePanel' | null
  enabled: boolean
  sidePanel: boolean
}

export type BrowserExtensionSurface = {
  url: string
  partition: string
  token: string
}

export type BrowserExtensionSurfaceRequestEvent = {
  browserPageId: string
  name: string
  kind: BrowserExtensionSurfaceKind
  surface: BrowserExtensionSurface
}

export type BrowserExtensionSurfaceRequest =
  | { kind: 'list'; browserPageId: string }
  | { kind: 'activate' | 'openPanel'; browserPageId: string; extensionId: string }
  | { kind: 'close'; token: string }

export type BrowserExtensionSurfaceReply =
  | { items: BrowserExtensionActionItem[] }
  | { kind: BrowserExtensionSurfaceKind; surface: BrowserExtensionSurface }
  | { activated: true }
  | null

export const BROWSER_EXTENSION_SURFACE_CHANNEL = 'browser:extensions:surface'
export const BROWSER_EXTENSION_SURFACE_CLOSED_CHANNEL = 'browser:extensions:surfaceClosed'
export const BROWSER_EXTENSION_SURFACE_REQUESTED_CHANNEL = 'browser:extensions:surfaceRequested'
export const BROWSER_EXTENSION_ACTIONS_CHANGED_CHANNEL = 'browser:extensions:actionsChanged'
export const BROWSER_EXTENSION_ACTION_CHANNEL = 'browser:extension-action'
export const BROWSER_EXTENSION_ACTION_CAPABILITY = '__quirkyExtensionAction'

export function extensionDocumentOrigin(url: string): string | null {
  try {
    const target = new URL(url)
    if (
      target.protocol === 'chrome-extension:' &&
      CHROME_EXTENSION_ID_PATTERN.test(target.hostname) &&
      !target.username &&
      !target.password &&
      !target.port
    ) {
      return `chrome-extension://${target.hostname}`
    }
  } catch {
    return null
  }
  return null
}

export function resolveExtensionDocument(extensionId: string, path: unknown): string | null {
  if (!CHROME_EXTENSION_ID_PATTERN.test(extensionId) || typeof path !== 'string' || !path.trim()) {
    return null
  }
  const origin = `chrome-extension://${extensionId}`
  try {
    const target = new URL(path, `${origin}/`)
    return extensionDocumentOrigin(target.href) === origin ? target.href : null
  } catch {
    return null
  }
}
