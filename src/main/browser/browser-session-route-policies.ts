import { session } from 'electron'
import type { BrowserSessionProfile } from '../../shared/browser-workspace-types'
import { isBrowserRoutePartition } from './browser-route-identity'
import {
  clearBrowserSessionPartitionPolicies,
  installBrowserSessionPartitionPolicies
} from './browser-session-partition-policies'
import { restoreBrowserSessionCookiesForPartition } from './browser-session-cookie-persistence'

export function installBrowserRoutePartitionPolicies(
  profile: BrowserSessionProfile,
  partition: string,
  {
    sitePermissions,
    clipboardRead
  }: { sitePermissions?: 'saved' | 'session'; clipboardRead?: boolean } = {}
): Promise<void> {
  if (!isBrowserRoutePartition(partition)) {
    throw new Error('browser_route_partition_profile_unavailable')
  }
  // Signed-in sites stay signed in on SSH and This-device pages across restarts.
  return installBrowserSessionPartitionPolicies(
    { ...profile, partition },
    { applyAppWideProxy: false, fileSystemAccess: false, sitePermissions, clipboardRead }
  ).then(() => restoreBrowserSessionCookiesForPartition(partition))
}

export function clearBrowserRoutePartitionPolicies(partition: string): void {
  if (!isBrowserRoutePartition(partition)) {
    return
  }
  const sess = session.fromPartition(partition)
  clearBrowserSessionPartitionPolicies(partition, sess)
}
