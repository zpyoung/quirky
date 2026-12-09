import { CHROME_EXTENSION_ID_PATTERN } from './browser-extensions'

export type BrowserExtensionSurfaceKind = 'popup' | 'sidePanel'

export type BrowserExtensionActionItem = {
  id: string
  name: string
  title: string
  surfaces: BrowserExtensionSurfaceKind[]
}

export type BrowserExtensionSurface = {
  url: string
  partition: string
  token: string
}

export type BrowserExtensionPopupRequest = {
  browserPageId: string
  name: string
  surface: BrowserExtensionSurface
}

export type BrowserExtensionSurfaceRequest =
  | { kind: 'list'; browserPageId: string }
  | {
      kind: 'open'
      browserPageId: string
      extensionId: string
      surface: BrowserExtensionSurfaceKind
    }
  | { kind: 'close'; token: string }

export type BrowserExtensionSurfaceReply =
  | { items: BrowserExtensionActionItem[] }
  | { surface: BrowserExtensionSurface }
  | null

export const BROWSER_EXTENSION_SURFACE_CHANNEL = 'browser:extensions:surface'
export const BROWSER_EXTENSION_SURFACE_CLOSED_CHANNEL = 'browser:extensions:surfaceClosed'
export const BROWSER_EXTENSION_POPUP_CHANNEL = 'browser:extensions:popup'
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
