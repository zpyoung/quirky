export type BrowserExtensionPermissions = {
  permissions: string[]
  hostPermissions: string[]
}

export type BrowserExtensionPackage = BrowserExtensionPermissions & {
  name: string
  version: string
}

export type BrowserExtensionEntry = BrowserExtensionPackage & {
  id: string
  enabled: boolean
  loadFailed: boolean
}

export type BrowserExtensionApproval = BrowserExtensionPackage & {
  id: string
  token: string
  optionalPermissions?: string[]
  optionalHostPermissions?: string[]
}

export type BrowserExtensionRequest =
  | { kind: 'prepareProfile'; partition: string }
  | { kind: 'list'; profileId: string }
  | { kind: 'prepareInstall'; profileId: string; id: string }
  | { kind: 'approveInstall' | 'cancelInstall'; token: string }
  | { kind: 'prepareImport'; token: string; id: string }
  | { kind: 'cancelImport'; token: string }
  | { kind: 'setEnabled'; profileId: string; id: string; enabled: boolean }
  | { kind: 'remove'; profileId: string; id: string }

export type BrowserExtensionReply =
  | { ok: true; entries: BrowserExtensionEntry[] }
  | { ok: true; approval: BrowserExtensionApproval }
  | { ok: true; alreadyInstalled: true }
  | { ok: true }
  | { ok: false }

export const BROWSER_EXTENSIONS_CHANNEL = 'browser:extensions:request'

export const CHROME_WEB_STORE_ORIGIN = 'https://chromewebstore.google.com'
export const CHROME_EXTENSION_ID_PATTERN = /^[a-p]{32}$/
export const MAX_BROWSER_EXTENSION_IMPORT_SELECTION = 1000

export type BrowserExtensionImportCandidate = { id: string; name: string }

export type BrowserExtensionImportBatchResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'source-changed' | 'destination-unavailable' | 'unavailable' }

export function parseChromeWebStoreExtensionId(input: string): string | null {
  const text = input.trim()
  if (CHROME_EXTENSION_ID_PATTERN.test(text)) {
    return text
  }
  try {
    const url = new URL(text)
    if (url.origin !== CHROME_WEB_STORE_ORIGIN || url.username || url.password) {
      return null
    }
    const id = /^\/detail\/(?:[^/]+\/)?([a-p]{32})\/?$/.exec(url.pathname)?.[1]
    return id ?? null
  } catch {
    return null
  }
}
