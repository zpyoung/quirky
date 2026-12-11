import type { BrowserPageAnnotation } from './browser-grab-types'
import type {
  BrowserCertificateFailure,
  BrowserCookieImportResult,
  BrowserLoadError,
  BrowserSessionProfile,
  BrowserSessionProfileSource
} from './browser-workspace-types'
import type {
  RuntimeBrowserDriverState,
  BROWSER_UNAVAILABLE_ERROR_CODE
} from './runtime-session-contracts'
import type {
  BrowserContextMenuTarget,
  BrowserDownloadFinishedEvent,
  BrowserDownloadRequestedEvent
} from './browser-guest-events'
import type { BrowserPagePromptRequest, BrowserStreamedPagePromptKind } from './browser-page-prompt'
import type { BrowserDialogReceipt } from './browser-javascript-dialog'
import type { BrowserAgentPointerPoint } from './browser-agent-activity-contract'
import type { BrowserViewerFileChooserRequest } from './browser-viewer-file-transfer'

export type BrowserSnapshotRef = { ref: string; role: string; name: string }

// agent-browser's `snapshot --delta` answer; `full` carries the tree, the others change the last one.
export type BrowserSnapshotDelta =
  | { kind: 'full'; revision: number; tree: string }
  | { kind: 'unchanged'; revision: number; baseRevision: number }
  | {
      kind: 'delta'
      revision: number
      baseRevision: number
      treeChange?: { startLine: number; deleteCount: number; lines: string[] }
    }

/** A passkey (WebAuthn) request the page is waiting on; Quirky's browser has no UI to complete it. */
export type BrowserPasskeyRequest = { origin: string }

export type BrowserSnapshotResult = {
  browserPageId: string
  snapshot: string | BrowserSnapshotDelta
  domFallback?: string
  refs: BrowserSnapshotRef[]
  url: string
  title: string
  passkeyRequest?: BrowserPasskeyRequest
}

/** What an agent's page action caused; absent for people's input and from runtimes that predate it. */
export type BrowserActionEffects = {
  /** Set only when the action changed them. */
  url?: string
  title?: string
  /** A navigation was still loading at the settle cap, so no page changes are listed. */
  loading?: boolean
  loadError?: string
  /** No browserPageId: the tab was requested but had not opened by the settle cap. */
  newTabs?: { browserPageId?: string; url: string }[]
  popups?: { action: 'blocked' | 'opened-external' | 'window'; origin: string }[]
  downloads?: { filename: string; origin: string }[]
  consoleErrors?: string[]
  /** Still pending when the page settled. */
  passkeyRequest?: BrowserPasskeyRequest
  blockedPrint?: { origin: string }
  /** Snapshot lines changed since the last reading; `full` is the whole new tree. Absent when unread. */
  page?: 'unchanged' | { lines: string[]; removedLines: number; full: boolean; truncated: boolean }
  /** False when the page was still changing at the settle cap. */
  settled: boolean
}

export type BrowserClickResult = { clicked: string }
export type BrowserGotoResult = { url: string; title: string }
export type BrowserFillResult = { filled: string }
export type BrowserTypeResult = { typed: boolean }
export type BrowserSelectResult = { selected: string }
export type BrowserScrollResult = { scrolled: 'up' | 'down' }
export type BrowserBackResult = { url: string; title: string }
export type BrowserReloadResult = { url: string; title: string }
export type BrowserFindInPageResult = { activeMatchOrdinal: number; matches: number }
export type BrowserScreenshotAnnotation = {
  ref: string
  number: number
  role: string
  name?: string
  box: { x: number; y: number; width: number; height: number }
}

export type BrowserScreenshotResult = {
  data: string
  format: 'png' | 'jpeg'
  // Set only for --if-changed; false means nothing was captured and data is empty.
  changed?: boolean
  annotations?: BrowserScreenshotAnnotation[]
}

export type BrowserScreencastReadyResult = {
  type: 'ready'
  subscriptionId: string
  browserPageId: string
  format: 'jpeg' | 'png'
  tab: BrowserTabInfo
  driver?: RuntimeBrowserDriverState
  contextMenus?: true
  frameAck?: true
  binaryControl?: true
  positionedPointer?: true
  dialogProtocol?: 'offscreen-v1' | 'desktop-legacy'
}

export type BrowserScreencastEndResult = { type: 'end'; subscriptionId: string }
export type BrowserScreencastDialogResult = {
  type: 'dialog'
  dialogType: string
  message: string
  defaultPromptText?: string
  origin?: string | null
  receipt?: BrowserDialogReceipt
}
export type BrowserScreencastDialogClosedResult = {
  type: 'dialogClosed'
  receipt?: BrowserDialogReceipt
}
export type BrowserScreencastDownloadResult =
  | { type: 'downloadRequested'; download: BrowserDownloadRequestedEvent }
  | { type: 'downloadFinished'; download: BrowserDownloadFinishedEvent; copyId?: string }
export type BrowserScreencastPrintResult = { type: 'print'; printId: string; title: string }
export type BrowserScreencastPagePrompt =
  | { type: 'pagePrompt'; request: BrowserPagePromptRequest<BrowserStreamedPagePromptKind> }
  | { type: 'pagePromptClosed'; requestId: string }

export type BrowserScreencastContextMenuResult = {
  type: 'contextMenu'
  requestId: string
  menu: BrowserContextMenuTarget
}

export type BrowserScreencastPointer = { cursor: string; targetUrl: string }

export type BrowserScreencastDriverResult = {
  type: 'driver'
  subscriptionId: string
  driver: RuntimeBrowserDriverState
}
export type BrowserScreencastErrorResult = { type: 'error'; message: string }

export type BrowserScreencastViewportUpdatedResult = {
  type: 'viewportUpdated'
  viewportWidth?: number
  viewportHeight?: number
  deviceScaleFactor?: number
  mobile?: boolean
  requestId?: number
}

export type BrowserScreencastViewportUpdateFailedResult = {
  type: 'viewportUpdateFailed'
  message: string
  requestId?: number
}

export type BrowserScreencastResult =
  | BrowserScreencastReadyResult
  | BrowserScreencastViewportUpdatedResult
  | BrowserScreencastViewportUpdateFailedResult
  | BrowserScreencastEndResult
  | BrowserScreencastDialogResult
  | BrowserScreencastDialogClosedResult
  | BrowserScreencastDownloadResult
  | BrowserScreencastPrintResult
  | BrowserScreencastDriverResult
  | { type: 'pointer'; pointer: BrowserScreencastPointer }
  | { type: 'agentCursor'; point: BrowserAgentPointerPoint | null }
  | BrowserScreencastContextMenuResult
  | { type: 'fileChooser'; request: BrowserViewerFileChooserRequest }
  | { type: 'fileChooserClosed'; requestId: string }
  | BrowserScreencastPagePrompt
  | BrowserScreencastErrorResult

export type BrowserEvalResult = { result: string; origin: string }

export type BrowserTabInfo = {
  browserPageId: string
  index: number
  url: string
  title: string
  faviconUrl?: string | null
  active: boolean
  loadError?: BrowserLoadError | null
  certificateFailure?: BrowserCertificateFailure | null
  worktreeId?: string | null
  profileId?: string | null
  profileLabel?: string | null
  /** Set on a popup window (OAuth, payment): the tab whose page opened it. */
  openerBrowserPageId?: string
  /** False for a restored tab whose page has not loaded; a command aimed at it loads it. */
  loaded?: boolean
}

export type BrowserTabListResult = { tabs: BrowserTabInfo[] }
export type BrowserTabSwitchResult = { switched: number; browserPageId: string }

export type BrowserTabSetProfileResult = {
  browserPageId: string
  profileId: string | null
  profileLabel: string | null
}

export type BrowserTabShowResult = { tab: BrowserTabInfo }
/** The notes the user left on a tab's page and has not sent yet. */
export type BrowserTabAnnotationsResult = {
  tab: BrowserTabInfo
  annotations: BrowserPageAnnotation[]
}
export type BrowserTabCurrentResult = { tab: BrowserTabInfo }

export type BrowserTabProfileShowResult = {
  browserPageId: string
  worktreeId: string | null
  profileId: string | null
  profileLabel: string | null
}

export type BrowserTabProfileCloneResult = {
  browserPageId: string
  sourceBrowserPageId: string
  profileId: string | null
  profileLabel: string | null
}

export type BrowserProfileListResult = {
  profiles: BrowserSessionProfile[]
  executorRuntimeId?: string
}
export type BrowserProfileCreateResult = { profile: BrowserSessionProfile | null }
export type BrowserProfileDeleteResult = { deleted: boolean; profileId: string }
export type BrowserDetectedProfileInfo = { name: string; directory: string }

export type BrowserDetectedInfo = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  profiles: BrowserDetectedProfileInfo[]
  selectedProfile: string
}

export type BrowserDetectProfilesResult = { browsers: BrowserDetectedInfo[] }
export type BrowserProfileImportFromBrowserResult = BrowserCookieImportResult & {
  executorRuntimeId?: string
}
export type BrowserProfileClearDefaultCookiesResult = { cleared: boolean }
export type BrowserHoverResult = { hovered: string }
export type BrowserDragResult = { dragged: { from: string; to: string } }
// Older hosts and server-hosted pages report only the count.
export type BrowserUploadResult = { uploaded: number; frameUrl?: string }
export type BrowserWaitResult = { waited: boolean }
export type BrowserCheckResult = { checked: boolean }
export type BrowserFocusResult = { focused: string }
export type BrowserClearResult = { cleared: string }
export type BrowserSelectAllResult = { selected: string }
export type BrowserKeypressResult = { pressed: string }
export type BrowserPdfResult = { data: string }

export type BrowserCookie = {
  name: string
  value: string
  domain: string
  path: string
  expires: number
  httpOnly: boolean
  secure: boolean
  sameSite: string
}

export type BrowserCookieGetResult = { cookies: BrowserCookie[] }
export type BrowserCookieSetResult = { success: boolean }
export type BrowserCookieDeleteResult = { deleted: boolean }

export type BrowserViewportResult = {
  width: number
  height: number
  deviceScaleFactor: number
  mobile: boolean
}

export type BrowserGeolocationResult = {
  latitude: number
  longitude: number
  accuracy: number
}

export type BrowserInterceptedRequest = {
  id: string
  url: string
  method: string
  headers: Record<string, string>
  resourceType: string
}

export type BrowserInterceptEnableResult = { enabled: boolean; patterns: string[] }
export type BrowserInterceptDisableResult = { disabled: boolean }

export type BrowserConsoleEntry = {
  level: string
  text: string
  timestamp?: number
  url?: string
  line?: number
}

export type BrowserConsoleResult = { entries: BrowserConsoleEntry[]; truncated: boolean }

export type BrowserNetworkEntry = {
  url: string
  method: string
  // Absent while a request is pending or after it failed.
  status?: number
  mimeType?: string
  size?: number
  timestamp?: number
}

export type BrowserNetworkLogResult = { entries: BrowserNetworkEntry[]; truncated: boolean }
export type BrowserCaptureStartResult = { capturing: boolean }
export type BrowserCaptureStopResult = { stopped: boolean }
export type BrowserTabCreateResult = { browserPageId: string }

export type BrowserErrorCode =
  | typeof BROWSER_UNAVAILABLE_ERROR_CODE
  | 'browser_command_unavailable'
  | 'browser_profile_unavailable'
  | 'browser_screencast_unavailable'
  | 'browser_certificate_trust_unavailable'
  | 'browser_no_tab'
  | 'browser_tab_not_found'
  | 'browser_tab_closed'
  | 'browser_tab_changed'
  | 'browser_owner_unavailable'
  | 'browser_stale_ref'
  | 'browser_ref_not_found'
  | 'browser_navigation_failed'
  | 'browser_element_not_interactable'
  | 'browser_eval_error'
  | 'browser_cdp_error'
  | 'browser_debugger_detached'
  | 'browser_timeout'
  | 'browser_error'
