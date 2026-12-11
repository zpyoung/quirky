import { session } from 'electron'
import type { Session } from 'electron'
import type { BrowserSessionProfile } from '../../shared/browser-workspace-types'
import { DOC_PREVIEW_PARTITION } from '../../shared/doc-preview-scheme'
import { browserManager } from './browser-manager'
import { clearProxySessionCredentials } from '../network/proxy-settings'
import {
  applyProxyToBrowserSession,
  invalidateBrowserSessionProxyApplication
} from './browser-session-proxy'
import { hasSystemMediaAccess, requestSystemMediaAccess } from './browser-media-access'
import { isAutoGrantedBrowserSessionPermission } from './browser-session-permission-policy'
import {
  captureBrowserFilePermissionDocument,
  isBrowserFilePermissionUrl
} from './browser-file-document-permissions'
import {
  answerBrowserLocalNetworkCheck,
  browserSitePermissionRequestingOrigin,
  browserSitePermissionsFor,
  decideBrowserSitePermissions,
  isBrowserSitePermissionAllowed,
  savedBrowserSitePermissions,
  sessionBrowserSitePermissions
} from './browser-site-permission-prompt'
import { setBrowserPermissionMemory } from './browser-site-permission-store'
import { installBrowserSessionUserAgentPolicy } from './browser-session-ua'
import {
  registerBrowserSessionPagePreload,
  unregisterBrowserSessionPagePreload
} from './browser-session-frame-preloads'
import { getBrowserProcessUserAgentIdentity } from './browser-process-user-agent'
import {
  allowsBrowserWebAuthnPermission,
  clearBrowserWebAuthnAccessHandlers,
  installBrowserWebAuthnAccessHandlers
} from './browser-webauthn-access'
import { noticeDocPreviewDownloadBlocked } from './doc-preview-download-block-notice'
import { isRemoteCliDrivenGuest } from './desktop-browser-bridge/remote-cli-driven-workspaces'

// Why: one shared installer keeps every partition's deny-by-default permission/download policies from drifting apart.
const configuredPartitions = new Set<string>()
const userAgentPolicyDisposerBySession = new WeakMap<Session, () => void>()

// Deny-all sessions (document previews) still let a page's Copy button work. Chromium asks for
// sanitized write only during a user gesture; other writes ask for clipboard-read, still denied.
function isGrantedInPermissionDenyingSession(permission: string): boolean {
  return permission === 'clipboard-sanitized-write'
}

export function retireBrowserSessionUserAgentPolicy(sess: Session): void {
  const dispose = userAgentPolicyDisposerBySession.get(sess)
  if (!dispose) {
    return
  }
  userAgentPolicyDisposerBySession.delete(sess)
  dispose()
}

function configureBrowserSessionUserAgentPolicy(sess: Session, installExceptions: boolean): void {
  sess.setUserAgent(getBrowserProcessUserAgentIdentity().userAgent)
  if (!installExceptions) {
    retireBrowserSessionUserAgentPolicy(sess)
    return
  }
  if (userAgentPolicyDisposerBySession.has(sess)) {
    return
  }
  userAgentPolicyDisposerBySession.set(
    sess,
    installBrowserSessionUserAgentPolicy(sess, (request) =>
      browserManager.resolveBrowserGuestRequestUserAgent(request)
    )
  )
}

/** Drop only the installer memo; retired-session guards remain fail-closed. */
export function forgetBrowserSessionPartitionConfiguration(partition: string): void {
  configuredPartitions.delete(partition)
}
/** A blank popup whose opener-started first load became this download would linger empty. */
const closeDownloadOnlyPopup = (guest: Electron.WebContents, item: Electron.DownloadItem): void => {
  try {
    // Electron emits no did-fail-load for the download's ERR_ABORTED, so the load stays pending.
    if (browserManager.isPopupInitialNavigationTo(guest, item.getURL())) {
      guest.close()
    }
  } catch {
    // A finalized item or a popup torn down mid-check leaves the window as it was.
  }
}

export const handleWillDownload = (
  event: Electron.Event,
  item: Electron.DownloadItem,
  webContents: Electron.WebContents
): void => {
  // Why: a host-driven page could otherwise write a host-chosen file into this desktop's Downloads.
  if (
    isRemoteCliDrivenGuest(webContents.id) &&
    !browserManager.awaitsHostRelayedDownload(webContents.id)
  ) {
    event.preventDefault()
    console.info('[desktop-browser-bridge] refused a download from a page an SSH host drives')
    closeDownloadOnlyPopup(webContents, item)
    return
  }
  browserManager.handleGuestWillDownload({ guestWebContentsId: webContents.id, item })
  closeDownloadOnlyPopup(webContents, item)
}

/**
 * Why a second listener instead of a branch inside the shared one: `will-download` is a session
 * event that names no partition, so the only place the decision can be keyed by partition is which
 * listener that partition's session got. A workspace-document guest has no page of its own to
 * attribute a download to, so routing one lands it in this desktop's Downloads folder under a
 * remote-authored name that nothing in the UI accounts for.
 */
const handleDeniedWillDownload = (
  event: Electron.Event,
  _item: Electron.DownloadItem,
  webContents: Electron.WebContents
): void => {
  event.preventDefault()
  // The page gets nothing back; the reader gets a sentence, or a pressed button just does nothing.
  noticeDocPreviewDownloadBlocked(webContents)
}

type RestrictedFileSystemAccessListener = (
  event: Electron.Event,
  details: Electron.FileSystemAccessRestrictedDetails,
  callback: (action: 'allow' | 'deny' | 'tryAgain') => void
) => void

// Chromium waits for an answer on blocklisted system folders; without one the page hangs.
const denyRestrictedFileSystemAccess: RestrictedFileSystemAccessListener = (
  _event,
  _details,
  callback
) => callback('deny')

const handleRestrictedFileSystemAccess: RestrictedFileSystemAccessListener = (
  _event,
  details,
  callback
) => {
  callback('deny')
  if (details.webContents) {
    browserManager.notifyPermissionDenied({
      guestWebContentsId: details.webContents.id,
      permission: 'fileSystem',
      rawUrl: details.origin
    })
  }
}

// Electron supplies a GURL in native checks and a serialized origin in frame properties.
function isLocalFileOrigin(origin: string): boolean {
  return origin === 'file:///' || origin === 'file://'
}

function resolvePermissionNoticeUrl(
  webContents: Electron.WebContents,
  details: Electron.PermissionRequest | undefined
): string {
  const requestingUrl = details?.requestingUrl
  if (!requestingUrl) {
    return webContents.getURL()
  }
  try {
    return new URL(requestingUrl).origin === 'null' ? '' : requestingUrl
  } catch {
    return ''
  }
}

/** `route` hands the item to the owning page's download flow; `deny` cancels it before it starts. */
export type BrowserPartitionDownloadPolicy = 'route' | 'deny'
export type BrowserPartitionPermissionPolicy = 'browser' | 'deny'

// Why async despite no await: the user agent policy is configured before the first suspension, and
// getBrowserProcessUserAgentIdentity throws when the process identity was never initialized. Callers
// report failure through the promise (`void install(...).catch(...)`), so a synchronous throw would
// escape every one of them and gate browser-session startup on bookkeeping that is allowed to fail.
export async function installBrowserSessionPartitionPolicies(
  profile: BrowserSessionProfile,
  options: {
    downloads?: BrowserPartitionDownloadPolicy
    permissions?: BrowserPartitionPermissionPolicy
    applyAppWideProxy?: boolean
    /** Off where another machine can script pages and reuse their stored file handles. */
    fileSystemAccess?: boolean
    clipboardRead?: boolean
    userAgentExceptions?: boolean
    /** `session`: answers last until Quirky quits instead of being saved to the profile. */
    sitePermissions?: 'saved' | 'session'
  } = {}
): Promise<void> {
  const { partition } = profile
  const sess = session.fromPartition(partition)
  const isDocPreview = partition === DOC_PREVIEW_PARTITION
  configureBrowserSessionUserAgentPolicy(
    sess,
    !isDocPreview && options.userAgentExceptions !== false
  )
  // Why: route partitions own a SOCKS transport policy that the app proxy must not overwrite.
  const proxyReady = (
    isDocPreview || options.applyAppWideProxy === false
      ? Promise.resolve()
      : applyProxyToBrowserSession(sess)
  ).catch((error: unknown) => {
    clearProxySessionCredentials(sess)
    throw error
  })
  if (configuredPartitions.has(partition)) {
    return proxyReady
  }
  registerBrowserSessionPagePreload(sess)

  if (!isDocPreview) {
    browserManager.installCertificateRequestGuard(sess)
  }
  if (options?.permissions === 'deny') {
    sess.setPermissionRequestHandler((_webContents, permission, callback) =>
      callback(isGrantedInPermissionDenyingSession(permission))
    )
    sess.setPermissionCheckHandler((_webContents, permission) =>
      isGrantedInPermissionDenyingSession(permission)
    )
    clearBrowserWebAuthnAccessHandlers(sess)
  } else {
    // Electron answers every File System Access grant here, overriding Chromium's own;
    // the user's pick or drop is the consent, and handles a site stores keep their access.
    const grantsFileSystem = options.fileSystemAccess !== false
    const isAutoGranted = (permission: string): boolean =>
      isAutoGrantedBrowserSessionPermission(permission) ||
      (grantsFileSystem && permission === 'fileSystem')
    const deniesClipboardRead = (permission: string, webContentsId?: number): boolean =>
      permission === 'clipboard-read' &&
      (options.clipboardRead === false || isRemoteCliDrivenGuest(webContentsId))
    const siteMemory =
      options.sitePermissions === 'session'
        ? { ...sessionBrowserSitePermissions(partition) }
        : savedBrowserSitePermissions(profile.id)
    setBrowserPermissionMemory(sess, siteMemory)
    const captureFileDocument = (
      guest: Electron.WebContents | null,
      details: { isMainFrame?: boolean; requestingUrl?: string } | undefined
    ) =>
      captureBrowserFilePermissionDocument({
        guest,
        session: sess,
        siteMemory,
        details,
        resolveOwner: (requester) => {
          const owner = browserManager.getRendererContextForGuest(requester.id)
          return owner && browserManager.getGuestWebContentsId(owner.browserPageId) === requester.id
            ? owner
            : null
        }
      })
    sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
      if (
        permission === 'openExternal' &&
        browserManager.requestExternalAppLaunch(
          webContents,
          'externalURL' in details ? details.externalURL : undefined,
          () =>
            details.isMainFrame
              ? webContents.getURL()
              : details.requestingUrl
                ? browserSitePermissionRequestingOrigin(webContents, details)
                : null
        )
      ) {
        // Why: Quirky launches the app itself after the user says yes, so Chromium's own launch stays denied.
        callback(false)
        return
      }
      // Capture before async handling; opaque frames cannot be attributed to a named site.
      const rawUrl = resolvePermissionNoticeUrl(webContents, details)
      const notifyDenied = (): void =>
        browserManager.notifyPermissionDenied({
          guestWebContentsId: webContents.id,
          permission,
          rawUrl
        })
      if (deniesClipboardRead(permission, webContents.id)) {
        notifyDenied()
        callback(false)
        return
      }
      const mediaRequest = 'mediaTypes' in details ? details : undefined
      const sitePermissions = browserSitePermissionsFor(permission, mediaRequest?.mediaTypes)
      if (!sitePermissions) {
        const allowed = isAutoGranted(permission)
        if (!allowed) {
          notifyDenied()
        }
        callback(allowed)
        return
      }
      const isFileRequest =
        isBrowserFilePermissionUrl(webContents.getURL()) ||
        isBrowserFilePermissionUrl(details.requestingUrl) ||
        isBrowserFilePermissionUrl(mediaRequest?.securityOrigin)
      const fileDocument = isFileRequest ? captureFileDocument(webContents, details) : undefined
      if (
        (isFileRequest && !fileDocument) ||
        (fileDocument &&
          permission === 'media' &&
          (!mediaRequest?.mediaTypes?.every((type) => type === 'audio' || type === 'video') ||
            (mediaRequest.securityOrigin !== undefined &&
              !isLocalFileOrigin(mediaRequest.securityOrigin))))
      ) {
        callback(false)
        return
      }
      const decide = async (): Promise<boolean> => {
        const allowed = await decideBrowserSitePermissions({
          requester: webContents,
          frameOrigin: browserSitePermissionRequestingOrigin(webContents, details),
          memory: siteMemory,
          permissions: sitePermissions,
          fileDocument: fileDocument ?? undefined
        })
        if (!allowed || (fileDocument && !fileDocument.isCurrent())) {
          return false
        }
        if (permission !== 'media') {
          return true
        }
        // Why: macOS gates camera and mic per app too; the user allowed the site, so the notice names the OS refusal.
        const granted = await requestSystemMediaAccess(mediaRequest)
        if (!granted) {
          notifyDenied()
        }
        return granted
      }
      void decide().then(
        (allowed) => callback(allowed && (!fileDocument || fileDocument.isCurrent())),
        (error: unknown) => {
          console.error('[permissions] Browser site permission failed:', error)
          callback(false)
        }
      )
    })
    sess.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      if (deniesClipboardRead(permission, webContents?.id)) {
        return false
      }
      if (allowsBrowserWebAuthnPermission(permission, details)) {
        return true
      }
      const sitePermissions = browserSitePermissionsFor(
        permission,
        details?.mediaType ? [details.mediaType] : undefined
      )
      if (sitePermissions) {
        // Service-worker checks have no WebContents; use their requesting origin.
        const pageUrl = webContents?.getURL() ?? requestingOrigin
        const isFileCheck =
          isBrowserFilePermissionUrl(pageUrl) ||
          isBrowserFilePermissionUrl(requestingOrigin) ||
          isBrowserFilePermissionUrl(details?.requestingUrl) ||
          isBrowserFilePermissionUrl(details?.securityOrigin)
        const fileDocument =
          isFileCheck &&
          isLocalFileOrigin(requestingOrigin) &&
          (details?.embeddingOrigin === undefined || isLocalFileOrigin(details.embeddingOrigin)) &&
          (details?.securityOrigin === undefined || isLocalFileOrigin(details.securityOrigin))
            ? (captureFileDocument(webContents, details) ?? undefined)
            : undefined
        if (isFileCheck && !fileDocument) {
          return false
        }
        const source = { pageUrl, frameOrigin: requestingOrigin }
        if (sitePermissions.includes('local-network')) {
          return answerBrowserLocalNetworkCheck({
            requester: webContents,
            source,
            memory: siteMemory,
            fileDocument
          })
        }
        return (
          isBrowserSitePermissionAllowed({
            source,
            memory: siteMemory,
            permissions: sitePermissions,
            fileDocument
          }) &&
          (permission !== 'media' || hasSystemMediaAccess(details?.mediaType))
        )
      }
      return isAutoGranted(permission)
    })
    installBrowserWebAuthnAccessHandlers(sess)
  }
  sess.setDisplayMediaRequestHandler((_request, callback) => {
    callback({ video: undefined, audio: undefined })
  })
  sess.removeListener('will-download', handleWillDownload)
  sess.removeListener('will-download', handleDeniedWillDownload)
  sess.on(
    'will-download',
    options?.downloads === 'deny' ? handleDeniedWillDownload : handleWillDownload
  )
  sess.removeListener('file-system-access-restricted', denyRestrictedFileSystemAccess)
  sess.removeListener('file-system-access-restricted', handleRestrictedFileSystemAccess)
  sess.on(
    'file-system-access-restricted',
    options?.permissions === 'deny'
      ? denyRestrictedFileSystemAccess
      : handleRestrictedFileSystemAccess
  )
  configuredPartitions.add(partition)
  return proxyReady
}

export function clearBrowserSessionPartitionPolicies(partition: string, sess: Session): void {
  // Why: the Electron Session survives partition deletion; clear callbacks/listeners so removed profiles don't retain closures.
  invalidateBrowserSessionProxyApplication(sess)
  retireBrowserSessionUserAgentPolicy(sess)
  configuredPartitions.delete(partition)
  setBrowserPermissionMemory(sess, null)
  unregisterBrowserSessionPagePreload(sess)
  if (partition !== DOC_PREVIEW_PARTITION) {
    browserManager.removeCertificateRequestGuard(sess)
  }
  sess.removeListener('will-download', handleWillDownload)
  sess.removeListener('will-download', handleDeniedWillDownload)
  sess.removeListener('file-system-access-restricted', denyRestrictedFileSystemAccess)
  sess.removeListener('file-system-access-restricted', handleRestrictedFileSystemAccess)
  clearBrowserWebAuthnAccessHandlers(sess)
  sess.setPermissionRequestHandler(null)
  sess.setPermissionCheckHandler(null)
  sess.setDisplayMediaRequestHandler(null)
}
