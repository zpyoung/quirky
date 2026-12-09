import type { BrowserCookieImportResult } from '../../shared/browser-workspace-types'
import { browserSessionRegistry } from './browser-session-registry'
import { preparedLocalSshBrowserPartition } from './local-ssh-browser-partitions'
import { bindLocalSshBrowserPartition } from './local-ssh-browser-partition-bindings'
import {
  recordClientRouteCookieImportSource,
  sshCookieImportRoute
} from './client-route-cookie-import-source-store'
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
  /** A configured host's jar can be filled from Settings before any of its pages opens. */
  targetRegistered: boolean
}

const SSH_HOST_DISCONNECTED: RouteCookieImportFailure = {
  ok: false,
  reason: 'This page is no longer connected through its SSH host. Reconnect and try again.'
}

export function importCookiesIntoSshRoutePartition(
  request: SshRouteCookieImportTarget & { browserFamily: string; browserProfile?: string }
): Promise<BrowserCookieImportResult> {
  return importIntoSshRoutePartition(request, () => browserCookieImportSource(request))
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
    preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId) ??
    (target.targetRegistered
      ? bindLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId)
      : null)
  // Refuse before the file picker opens: an unknown host has no jar to fill. Binding waits for a
  // chosen source, since a new binding can evict another jar.
  if (
    !target.targetRegistered &&
    preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId) === null
  ) {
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
  if (!imported.ok) {
    return imported
  }
  // Badge the host's jar on this desktop; the profile's own jar and badge are unchanged.
  await recordClientRouteCookieImportSource({
    route: sshCookieImportRoute(target.sshTargetId),
    profileId: target.browserProfileId,
    source: { ...imported.source.badge, importedAt: Date.now() }
  })
  return { ...imported.result, profileId: target.browserProfileId }
}
