export type BrowserPermissionDeniedEvent = {
  browserPageId: string
  /** Electron permission string (e.g. "media", "notifications"). */
  permission: string
  /** Sanitized to origin/host so auth query params never leak into UI state. */
  origin: string
}

/**
 * The last main-frame request step Quirky saw for an uncommitted load: none (`no-request-seen`),
 * inside Quirky's own request checks (`held`), or handed on to the network (`sent`), where it waits
 * for a socket, a connection or the server's response.
 */
export type BrowserLoadStallPhase = 'no-request-seen' | 'held' | 'sent'

export type BrowserLoadStall = {
  phase: BrowserLoadStallPhase
  /** host[:port] only, so paths and queries never reach UI state. */
  host: string
  /** Same-profile pages on this scheme, host and port that the user isn't looking at. */
  hiddenSameOriginPages: number
}

export type BrowserLoadStallEvent = {
  browserPageId: string
  /** The guest that stalled; a clear from a replaced guest must not clear its successor's stall. */
  webContentsId: number
  /** Null once the load commits, fails, stops or is replaced. The phase and tab count stay in the trace. */
  stall: Pick<BrowserLoadStall, 'host'> | null
}

export type BrowserPopupEvent = {
  browserPageId: string
  /** Sanitized to origin/host so auth query params never leak into UI state. */
  origin: string
  /** Whether Quirky opened the target in Quirky, opened it externally, or blocked it as unsafe. */
  action: 'opened-in-quirky' | 'opened-external' | 'blocked'
}

export type BrowserDownloadRequestedEvent = {
  browserPageId: string
  downloadId: string
  /** Sanitized to origin/host so auth query params never leak into UI state. */
  origin: string
  filename: string
  totalBytes: number | null
  mimeType: string | null
  savePath: string
  status: 'downloading'
}

export type BrowserDownloadProgressEvent = {
  browserPageId?: string
  downloadId: string
  receivedBytes: number
  totalBytes: number | null
  state: 'progressing' | 'interrupted' | null
}

export type BrowserRemoteDownloadDestination = { hostLabel: string } & (
  | { workspaceRelativePath: string }
  | { hostFilename: string }
)

export type BrowserDownloadFinishedEvent = {
  browserPageId?: string
  downloadId: string
  status: 'completed' | 'canceled' | 'failed'
  savePath: string | null
  /** Present when another host saved the download instead of this desktop. */
  remoteDestination?: BrowserRemoteDownloadDestination
  /** Human-readable UI copy only; must never contain secrets. */
  error: string | null
}

export const BROWSER_EXTENSION_CONTEXT_MENU_CLICK_CHANNEL = 'browser:extensions:contextMenuClick'

export type BrowserExtensionGuestMenuRow = {
  title: string
  type: 'normal' | 'checkbox' | 'radio' | 'separator'
  checked: boolean
  enabled: boolean
  children: BrowserExtensionGuestMenuRow[]
  command?: number
}

export type BrowserExtensionGuestMenu = {
  id: string
  rows: BrowserExtensionGuestMenuRow[]
}

export type BrowserExtensionGuestMenuClick = {
  browserPageId: string
  id: string
  command: number
}

export type BrowserContextMenuTarget = {
  x: number
  y: number
  pageUrl: string
  linkUrl: string | null
  selectionText: string
  canGoBack: boolean
  canGoForward: boolean
  /** Null unless the click landed in an editable field. */
  editable: {
    canUndo: boolean
    canRedo: boolean
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canSelectAll: boolean
    spelling: ContextMenuSpelling
  } | null
  /** Null unless the click landed on an image. `url` is the raw src, which may be data: or blob:. */
  image: { url: string; canCopy: boolean } | null
  extensionMenu?: BrowserExtensionGuestMenu
}

export type BrowserContextMenuRequestedEvent = BrowserContextMenuTarget & {
  browserPageId: string
  screenX: number
  screenY: number
}

export type BrowserContextMenuPress = {
  subscriptionId: string
  requestId: string
  x: number
  y: number
}

export type ContextMenuSpelling = {
  suggestions: string[]
  /** Empty when the word under the cursor is spelled correctly. */
  misspelledWord: string
}

export type BrowserContextMenuDismissedEvent = {
  browserPageId: string
}

export type BrowserTargetUrlChangedEvent = {
  browserPageId: string
  /** Link under the pointer or keyboard focus; empty when it leaves the link. */
  url: string
  screenX: number
  screenY: number
}
