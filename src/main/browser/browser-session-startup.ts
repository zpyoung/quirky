import { browserSessionRegistry } from './browser-session-registry'
import type { BrowserSessionRegistryProfileOptions } from './browser-session-registry'
import { collectOrphanedBrowserRoutePartitionStorage } from './browser-route-partition-storage-runtime'
import { configureRouteSessionsForQuirkyProfile } from './browser-route-session-runtime'
import { configureBrowserSitePermissionStore } from './browser-site-permission-store'
import { configureBrowserSiteDisplayStore } from './browser-site-display-store'
import { configurePairedRuntimeBrowserClientHostsForQuirkyProfile } from './paired-runtime-browser-client-host-runtime'
import { configureBrowserSessionCookieSnapshots } from './browser-session-cookie-snapshot-file'
import { restoreBrowserSessionCookies } from './browser-session-cookie-persistence'
import { sweepAbandonedBrowserExtensionStages } from './extensions/browser-extension-staging'
import { listenForBrowserPasskeyRequests } from './browser-passkey-requests'
import { listenForBrowserPrintDialogs } from './browser-print-dialog'
import { listenForBrowserGuestPageVisibility } from './browser-guest-page-visibility'
import { ensureLocalBrowserWebRtcGuard } from './local-browser-webrtc-policy'

let initialized = false

export function initializeBrowserSessionsForApp(
  activeProfile?: BrowserSessionRegistryProfileOptions & {
    listLocalSshTargetIds?: () => string[]
  }
): void {
  if (initialized) {
    return
  }
  if (activeProfile) {
    browserSessionRegistry.configureForQuirkyProfile(activeProfile)
    configureBrowserSitePermissionStore(activeProfile.profileDirectory)
    configureBrowserSiteDisplayStore(activeProfile.profileDirectory)
    configureBrowserSessionCookieSnapshots(activeProfile.profileDirectory)
    configureRouteSessionsForQuirkyProfile({
      quirkyProfileId: activeProfile.quirkyProfileId,
      profileDirectory: activeProfile.profileDirectory
    })
    configurePairedRuntimeBrowserClientHostsForQuirkyProfile({
      quirkyProfileId: activeProfile.quirkyProfileId
    })
    void collectOrphanedBrowserRoutePartitionStorage(activeProfile.listLocalSshTargetIds).catch(
      (error) => {
        console.warn('[browser-route-partition] orphan collection failed:', error)
      }
    )
  }

  // Why: cookie replay must happen before the first session.fromPartition()
  // call, otherwise Chromium opens the stale live cookie DB before import.
  browserSessionRegistry.applyPendingCookieImport()
  browserSessionRegistry.initializeBrowserSessionsFromPersistedState()
  ensureLocalBrowserWebRtcGuard((candidate) =>
    browserSessionRegistry.isLocalProfileSession(candidate)
  )
  listenForBrowserPasskeyRequests()
  listenForBrowserPrintDialogs()
  listenForBrowserGuestPageVisibility()
  initialized = true
  void sweepAbandonedBrowserExtensionStages().catch(() => {
    console.warn('[browser-extensions] Could not remove abandoned install packages')
  })
}

const LAUNCH_COOKIE_RESTORE_TIMEOUT_MS = 3_000

/** Restored tabs load signed in; a slow restore never holds the launch longer than this. */
export async function restoreBrowserSessionCookiesForLaunch(): Promise<void> {
  const restored = restoreBrowserSessionCookies(
    browserSessionRegistry.listProfiles().map((profile) => profile.partition)
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, LAUNCH_COOKIE_RESTORE_TIMEOUT_MS)
  })
  try {
    await Promise.race([restored, deadline])
  } finally {
    clearTimeout(timer)
  }
}
