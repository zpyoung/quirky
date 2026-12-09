import type { BrowserCookieImportResult } from '../../shared/browser-workspace-types'
import { browserSessionRegistry } from './browser-session-registry'
import { preparedLocalSshBrowserPartition } from './local-ssh-browser-partitions'
import {
  browserCookieImportSource,
  cookieFileImportSource,
  importIntoRoutePartition,
  type RouteCookieImportFailure,
  type RouteCookieImportSource
} from './browser-route-partition-cookie-import'

/** A page routed through an SSH host: its cookies live in that host's jar, not the profile's. */
export type SshRouteCookieImportTarget = {
  sshTargetId: string
  browserProfileId: string
}

const SSH_HOST_DISCONNECTED: RouteCookieImportFailure = {
  ok: false,
  reason: 'This page is no longer connected through its SSH host. Reconnect and try again.'
}

export function importCookiesIntoSshRoutePartition(
  request: SshRouteCookieImportTarget & { browserFamily: string; browserProfile?: string }
): Promise<BrowserCookieImportResult> {
  return importIntoSshRoutePartition(request, async () => browserCookieImportSource(request))
}

export function importCookieFileIntoSshRoutePartition(
  target: SshRouteCookieImportTarget,
  pickFile: () => Promise<string | null>
): Promise<BrowserCookieImportResult> {
  return importIntoSshRoutePartition(target, () => cookieFileImportSource(pickFile))
}

async function importIntoSshRoutePartition(
  target: SshRouteCookieImportTarget,
  resolveSource: () => Promise<RouteCookieImportSource | RouteCookieImportFailure>
): Promise<BrowserCookieImportResult> {
  if (!browserSessionRegistry.getProfile(target.browserProfileId)) {
    return { ok: false, reason: 'Session profile not found.' }
  }
  const resolvePartition = (): string | null =>
    preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId)
  // Refuse before the file picker opens; the page that asked has already prepared this jar.
  if (resolvePartition() === null) {
    return SSH_HOST_DISCONNECTED
  }
  const imported = await importIntoRoutePartition(
    {
      bindPartition: resolvePartition,
      currentPartition: resolvePartition,
      routeChanged: () => SSH_HOST_DISCONNECTED
    },
    resolveSource
  )
  // No profile badge: the profile's own jar is unchanged.
  return imported.ok ? { ...imported.result, profileId: target.browserProfileId } : imported
}
