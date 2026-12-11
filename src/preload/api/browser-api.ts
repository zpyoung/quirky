import type { BrowserPasskeyFallback } from '../../shared/browser-passkey-request'
import type {
  BrowserServerDownloadCopyArgs,
  BrowserServerDownloadCopyResult
} from '../../shared/browser-server-download-copy'
import type {
  BrowserClientGuestWakeRequest,
  BrowserGuestIdleDiscardRequest,
  BrowserGuestVisibilityReport
} from '../../shared/browser-guest-discard-protection'
import type {
  BrowserExtensionTabLayout,
  BrowserExtensionTabMutation,
  BrowserExtensionTabMutationReply
} from '../../shared/browser-extension-tab-layout'
import type { BrowserSessionCookieApi } from './browser-session-cookie-api'
import type {
  BrowserDataImportBrowser,
  BrowserDataImportRequest,
  BrowserDataImportResult
} from '../../shared/browser-data-import'
import type { BrowserDevToolsDockBounds } from '../../shared/browser-devtools-dock'
import type { BrowserSetAnnotationViewportBridgeArgs } from '../../shared/browser-annotation-viewport-bridge'
import type { BrowserAgentPresenceApi } from './browser-agent-presence-api'
import type { ManagedBrowserProfileOwner } from '../../shared/browser-profile-scope'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../shared/browser-site-display'
import type { BrowserPageZoomDirection } from '../../shared/browser-page-zoom'
import type {
  BrowserIdentityModeSetResult,
  BrowserIdentityModeStatus,
  BrowserUserAgentMode
} from '../../shared/browser-user-agent-mode'
import type {
  BrowserClientPageMetadataParams,
  BrowserClientPageMetadataPublishOutcome
} from '../../shared/browser-client-page-metadata-protocol'
import type {
  BrowserWebAuthnAccountRequest,
  BrowserWebAuthnAccountResponse
} from '../../shared/browser-webauthn-account'
import type {
  BrowserLocalPagePrompt,
  BrowserPagePromptResponse,
  BrowserPagePromptResult
} from '../../shared/browser-page-prompt'
import type {
  BrowserSitePermissionKey,
  BrowserSitePermissionDecision,
  BrowserSitePermissionEntry
} from '../../shared/browser-site-permission'
import type {
  BrowserSetGrabModeArgs,
  BrowserSetGrabModeResult,
  BrowserAwaitGrabSelectionArgs,
  BrowserGrabResult,
  BrowserCancelGrabArgs,
  BrowserCaptureSelectionScreenshotArgs,
  BrowserCaptureSelectionScreenshotResult,
  BrowserGrabActionShortcutArgs,
  BrowserGrabPickedElementPresentArgs,
  BrowserNavigateGrabArgs,
  BrowserNavigateGrabResult,
  BrowserSetGrabLabelAvoidAreaArgs,
  BrowserExtractHoverArgs,
  BrowserExtractHoverResult,
  GrabIntent
} from '../../shared/browser-grab-types'
import type {
  BrowserCaptureCleanPageArgs,
  BrowserCleanPageCapture
} from '../../shared/browser-grab-clean-capture'
import type {
  BrowserContextMenuDismissedEvent,
  BrowserContextMenuRequestedEvent,
  BrowserDownloadFinishedEvent,
  BrowserDownloadProgressEvent,
  BrowserDownloadRequestedEvent,
  BrowserExtensionGuestMenuClick,
  BrowserLoadStallEvent,
  BrowserPermissionDeniedEvent,
  BrowserPopupEvent,
  BrowserTargetUrlChangedEvent
} from '../../shared/browser-guest-events'
import type {
  BrowserCertificateFailure,
  BrowserCertificateProceedResult,
  BrowserClientHostCookieImportArgs,
  BrowserCookieImportResult,
  BrowserProfileCookieImportArgs,
  BrowserLoadError,
  BrowserSessionProfile,
  BrowserSessionProfileScope,
  BrowserSessionProfileSource,
  BrowserViewportOverride,
  BrowserViewportScrollState
} from '../../shared/browser-workspace-types'
import type {
  BrowserClientPageRendererOutcome,
  BrowserClientPageRendererRequest
} from '../../shared/browser-client-page-renderer-protocol'
import type {
  BrowserExtensionReply,
  BrowserExtensionRequest
} from '../../shared/browser-extensions'
import type {
  BrowserExtensionSurfaceReply,
  BrowserExtensionSurfaceRequest,
  BrowserExtensionSurfaceRequestEvent
} from '../../shared/browser-extension-surfaces'

export type BrowserApi = {
  extensions?: (request: BrowserExtensionRequest) => Promise<BrowserExtensionReply>
  extensionSurfaces?: (
    request: BrowserExtensionSurfaceRequest
  ) => Promise<BrowserExtensionSurfaceReply>
  onExtensionSurfaceClosed?: (callback: (token: string) => void) => () => void
  onExtensionSurfaceRequested?: (
    callback: (request: BrowserExtensionSurfaceRequestEvent) => void
  ) => () => void
  onExtensionActionsChanged?: (callback: (browserPageId: string) => void) => () => void
  selectExtensionContextMenuItem?: (click: BrowserExtensionGuestMenuClick) => Promise<boolean>
  /** Absent wherever this client hosts no guests of its own, which is how the web client reads. */
  readClientHostId?: () => string | null
  onClientPageRendererRequest?: (
    callback: (
      request: BrowserClientPageRendererRequest
    ) => BrowserClientPageRendererOutcome | Promise<BrowserClientPageRendererOutcome>
  ) => () => void
  registerGuest: (args: {
    browserPageId: string
    workspaceId: string
    worktreeId: string
    sessionProfileId?: string | null
    webContentsId: number
  }) => Promise<boolean>
  isGuestRegistered: (args: { browserPageId: string; webContentsId: number }) => Promise<boolean>
  repairGuestRegistration: (args: {
    browserPageId: string
    workspaceId: string
    worktreeId: string
    sessionProfileId?: string | null
    webContentsId: number
  }) => Promise<boolean>
  unregisterGuest: (args: { browserPageId: string }) => Promise<void>
  /** Tells main when a guest is shown or hidden so Memory Saver can time idle hidden pages. */
  reportGuestVisibility: (report: BrowserGuestVisibilityReport) => void
  onGuestIdleDiscardDue: (callback: (request: BrowserGuestIdleDiscardRequest) => void) => () => void
  refuseGuestIdleDiscard: (request: BrowserGuestIdleDiscardRequest) => void
  discardClientGuest?: (
    environmentId: string,
    request: BrowserGuestIdleDiscardRequest
  ) => Promise<boolean>
  wakeClientGuest?: (request: BrowserClientGuestWakeRequest) => Promise<boolean>
  onClientGuestReady?: (callback: (browserPageId: string) => void) => () => void
  reportExtensionTabLayout?: (layout: BrowserExtensionTabLayout) => void
  onExtensionTabMutation?: (callback: (request: BrowserExtensionTabMutation) => void) => () => void
  admitExtensionTabMutation?: (requestId: string) => Promise<boolean>
  replyExtensionTabMutation?: (reply: BrowserExtensionTabMutationReply) => void
  onWebAuthnAccountRequest: (
    callback: (request: BrowserWebAuthnAccountRequest) => void
  ) => () => void
  onWebAuthnAccountRequestClosed: (callback: (event: { requestId: string }) => void) => () => void
  respondWebAuthnAccount: (response: BrowserWebAuthnAccountResponse) => Promise<boolean>
  onPagePromptRequest: (callback: (request: BrowserLocalPagePrompt) => void) => () => void
  onPagePromptClosed: (callback: (event: { requestId: string }) => void) => () => void
  respondPagePrompt: (response: BrowserPagePromptResponse) => Promise<BrowserPagePromptResult>
  getPasskeyFallback: (browserPageId: string) => Promise<BrowserPasskeyFallback | null>
  cancelPasskeyFallback: (browserPageId: string, requestId: string) => Promise<boolean>
  onPasskeyFallbackChanged: (callback: (browserPageId: string) => void) => () => void
  /** Opens a streamed server page's link in an app on this computer; false when none opened it. */
  confirmStreamedExternalAppLink: (
    requestId: string,
    url: string,
    origin: string | null
  ) => Promise<string | null>
  cancelStreamedExternalAppConfirmation: (requestId: string) => Promise<void>
  openStreamedExternalAppLink: (approvalToken: string) => Promise<boolean>
  /** Docks DevTools in the pane unless `detach`; `inspectAt` (the context-menu point, in window coordinates) selects the element there. */
  openDevTools: (args: {
    browserPageId: string
    inspectAt?: { x: number; y: number }
    detach?: boolean
  }) => Promise<boolean>
  closeDevTools: (args: { browserPageId: string }) => Promise<void>
  /** Places docked DevTools over the pane's slot (renderer CSS px); null hides them, and with
   *  `snapshot` resolves to their last frame as a data URL. */
  setDevToolsDockBounds: (args: {
    browserPageId: string
    bounds: BrowserDevToolsDockBounds | null
    snapshot?: boolean
  }) => Promise<string | null>
  onDevToolsDockChanged: (
    callback: (event: { browserPageId: string; docked: boolean }) => void
  ) => () => void
  addWordToDictionary: (args: { browserPageId: string; word: string }) => Promise<boolean>
  copyImageAt: (args: {
    browserPageId: string
    point: { x: number; y: number }
  }) => Promise<boolean>
  /** Types dictated text into the page's focused field; false when no field is focused. */
  insertDictationText: (args: { browserPageId: string; text: string }) => Promise<boolean>
  setViewportOverride: (args: {
    browserPageId: string
    override: BrowserViewportOverride | null
  }) => Promise<boolean>
  setPageAudioMuted: (args: { browserPageId: string; muted: boolean }) => Promise<boolean>
  getPageSiteDisplay: (args: { browserPageId: string }) => Promise<BrowserPageSiteDisplay | null>
  /** Zooms the page's site in its browser profile, or resets it to Default Zoom. */
  zoomPage: (args: {
    browserPageId: string
    direction: BrowserPageZoomDirection
  }) => Promise<BrowserPageSiteDisplay | null>
  /** Null makes the site match Quirky's theme again. */
  setPageSiteColorScheme: (args: {
    browserPageId: string
    colorScheme: BrowserSiteColorScheme | null
  }) => Promise<BrowserPageSiteDisplay | null>
  reportViewportScrollState?: (args: {
    browserPageId: string
    state: BrowserViewportScrollState
  }) => void
  setAnnotationViewportBridge: (args: BrowserSetAnnotationViewportBridgeArgs) => Promise<boolean>
  /** Publishes a client-hosted page's url/title to its runtime over that runtime's host lease. */
  publishClientPageMetadata: (args: {
    environmentId: string
    params: BrowserClientPageMetadataParams
  }) => Promise<BrowserClientPageMetadataPublishOutcome>
  onGuestLoadFailed: (
    callback: (args: { browserPageId: string; loadError: BrowserLoadError }) => void
  ) => () => void
  /** A page load that hasn't committed after a few seconds, and when it clears. */
  onLoadStall: (callback: (event: BrowserLoadStallEvent) => void) => () => void
  onCertificateFailureChanged: (
    callback: (event: { browserPageId: string; failure: BrowserCertificateFailure | null }) => void
  ) => () => void
  onAudioStateChanged: (
    callback: (event: { browserPageId: string; audible: boolean }) => void
  ) => () => void
  proceedCertificate: (args: {
    browserPageId: string
    challengeId: string
  }) => Promise<BrowserCertificateProceedResult>
  onPermissionDenied: (callback: (event: BrowserPermissionDeniedEvent) => void) => () => void
  onPopup: (callback: (event: BrowserPopupEvent) => void) => () => void
  onDownloadRequested: (callback: (event: BrowserDownloadRequestedEvent) => void) => () => void
  onDownloadProgress: (callback: (event: BrowserDownloadProgressEvent) => void) => () => void
  onDownloadFinished: (callback: (event: BrowserDownloadFinishedEvent) => void) => () => void
  onContextMenuRequested: (
    callback: (event: BrowserContextMenuRequestedEvent) => void
  ) => () => void
  onContextMenuDismissed: (
    callback: (event: BrowserContextMenuDismissedEvent) => void
  ) => () => void
  onTargetUrlChanged: (callback: (event: BrowserTargetUrlChangedEvent) => void) => () => void
  onNavigationUpdate: (
    callback: (event: { browserPageId: string; url: string; title: string }) => void
  ) => () => void
  onActivateView: (
    callback: (data: { worktreeId?: string; browserPageId?: string }) => void
  ) => () => void
  onCapturePaintHold: (
    callback: (data: { browserPageId: string; held: boolean }) => void
  ) => () => void
  onPaneFocus: (
    callback: (data: { worktreeId: string | null; browserPageId: string }) => void
  ) => () => void
  onOpenLinkInQuirkyTab: (
    callback: (event: { browserPageId: string; url: string; activate?: boolean }) => void
  ) => () => void
  cancelDownload: (args: { downloadId: string }) => Promise<boolean>
  copyServerDownload?: (
    args: BrowserServerDownloadCopyArgs
  ) => Promise<BrowserServerDownloadCopyResult>
  cancelServerDownloadCopy?: (args: { copyId: string }) => Promise<boolean>
  setGrabMode: (args: BrowserSetGrabModeArgs) => Promise<BrowserSetGrabModeResult>
  awaitGrabSelection: (args: BrowserAwaitGrabSelectionArgs) => Promise<BrowserGrabResult>
  cancelGrab: (args: BrowserCancelGrabArgs) => Promise<boolean>
  captureSelectionScreenshot: (
    args: BrowserCaptureSelectionScreenshotArgs
  ) => Promise<BrowserCaptureSelectionScreenshotResult>
  extractHoverPayload: (args: BrowserExtractHoverArgs) => Promise<BrowserExtractHoverResult>
  captureCleanPage?: (args: BrowserCaptureCleanPageArgs) => Promise<BrowserCleanPageCapture | null>
  navigateGrabSelection?: (args: BrowserNavigateGrabArgs) => Promise<BrowserNavigateGrabResult>
  setGrabLabelAvoidArea?: (args: BrowserSetGrabLabelAvoidAreaArgs) => Promise<boolean>
  grabPickedElementPresent?: (args: BrowserGrabPickedElementPresentArgs) => Promise<boolean | null>
  onGrabModeToggle: (callback: (browserPageId: string, intent: GrabIntent) => void) => () => void
  onGrabActionShortcut: (callback: (args: BrowserGrabActionShortcutArgs) => void) => () => void
  /** Escape pressed in a focused page. */
  onGuestEscape: (callback: (args: { browserPageId: string }) => void) => () => void
  sessionListProfiles: () => Promise<BrowserSessionProfile[]>
  onSessionProfilesChanged: (callback: () => void) => () => void
  /** Resolves once the SSH workspace's partition is bound and proxy-verified; the webview must wait for it. */
  prepareSshWorkspacePartition: (args: {
    targetId: string
    expectedSshTargetGeneration?: number
    browserProfileId?: string
    skipProbe?: boolean
  }) => Promise<{ partition: string }>
  sessionCreateProfile: (args: {
    scope: BrowserSessionProfileScope
    label: string
  }) => Promise<BrowserSessionProfile | null>
  sessionEnsureManagedProfile: (args: {
    owner: ManagedBrowserProfileOwner
    label: string
  }) => Promise<BrowserSessionProfile>
  identityGet: () => Promise<BrowserIdentityModeStatus | null>
  identitySet: (mode: BrowserUserAgentMode) => Promise<BrowserIdentityModeSetResult | null>
  sessionDeleteProfile: (args: { profileId: string }) => Promise<boolean>
  sessionImportCookies: (args: BrowserProfileCookieImportArgs) => Promise<BrowserCookieImportResult>
  sessionDetectBrowsers: () => Promise<DetectedBrowserInfo[]>
  sessionDetectBrowserDataSources: (
    environmentId?: string,
    includeExtensions?: boolean
  ) => Promise<BrowserDataImportBrowser[] | null>
  sessionImportBrowserData: (request: BrowserDataImportRequest) => Promise<BrowserDataImportResult>
  /** Null when the environment's pages are not client-hosted on this desktop. */
  sessionDetectBrowsersForClientHost: (args: {
    environmentId: string
  }) => Promise<DetectedBrowserInfo[] | null>
  sessionImportFromBrowser: (
    args: BrowserProfileCookieImportArgs & { browserFamily: string; browserProfile?: string }
  ) => Promise<BrowserCookieImportResult>
  /** Null when the environment's pages are not client-hosted on this desktop. */
  sessionImportFromBrowserForClientHost: (
    args: BrowserClientHostCookieImportArgs & { browserFamily: string; browserProfile?: string }
  ) => Promise<BrowserCookieImportResult | null>
  /** Import-source badges for a paired server's or SSH host's jars on this desktop, keyed by profile id. */
  sessionClientRouteImportSources: (
    args: { environmentId: string } | { sshTargetId: string }
  ) => Promise<Record<string, BrowserSessionProfileSource>>
  /** Remembered Allow and Block answers for one browser profile on this computer, by site. */
  sitePermissionsList: (args: { profileId: string }) => Promise<BrowserSitePermissionEntry[]>
  /** Null forgets the answer so the site is asked again; resolves the profile's updated list. */
  sitePermissionsSet: (args: {
    profileId: string
    origin: string
    permission: BrowserSitePermissionKey
    decision: BrowserSitePermissionDecision | null
  }) => Promise<BrowserSitePermissionEntry[]>
  notifyActiveTabChanged: (args: { browserPageId: string }) => Promise<boolean>
} & BrowserAgentPresenceApi &
  BrowserSessionCookieApi

export type DetectedBrowserProfileInfo = {
  name: string
  directory: string
}

export type DetectedBrowserInfo = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  profiles: DetectedBrowserProfileInfo[]
  selectedProfile: string
}
