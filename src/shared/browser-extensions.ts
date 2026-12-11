export type BrowserExtensionPermissions = {
  permissions: string[]
  hostPermissions: string[]
  optionalPermissions?: string[]
  optionalHostPermissions?: string[]
  externallyConnectable?: { sites: string[]; extensionIds: string[] }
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

export type BrowserExtensionListResult = {
  profileId: string
  extensions: BrowserExtensionEntry[]
}

export type BrowserExtensionReloadResult = {
  extensionId: string
  reloaded: number
  failed: number
}

export type BrowserExtensionApproval = BrowserExtensionPackage & {
  id: string
  token: string
  profileLabel?: string
  previousVersion?: string
  addedAccess?: BrowserExtensionPermissions
}

export type BrowserExtensionRequest =
  | { kind: 'prepareProfile'; partition: string }
  | { kind: 'list'; profileId: string }
  | { kind: 'prepareInstall'; profileId: string; id: string }
  | { kind: 'preparePageInstall'; browserPageId: string }
  | { kind: 'prepareUpdate'; profileId: string; id: string }
  | { kind: 'approveInstall' | 'cancelInstall'; token: string }
  | { kind: 'prepareImport'; token: string; id: string }
  | { kind: 'cancelImport'; token: string }
  | { kind: 'setEnabled'; profileId: string; id: string; enabled: boolean }
  | { kind: 'remove'; profileId: string; id: string }

export type BrowserExtensionReply =
  | { ok: true; entries: BrowserExtensionEntry[] }
  | { ok: true; approval: BrowserExtensionApproval }
  | { ok: true; alreadyInstalled: true }
  | { ok: true; upToDate: true }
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

/** Compare the components Chromium accepts, treating an omitted trailing component as zero. */
export function compareBrowserExtensionVersions(left: string, right: string): number {
  const a = left.split('.')
  const b = right.split('.')
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const order = Number(a[index] ?? '0') - Number(b[index] ?? '0')
    if (order !== 0) {
      return Math.sign(order)
    }
  }
  return 0
}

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
