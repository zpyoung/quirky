import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import {
  DEFAULT_LOCAL_QUIRKY_PROFILE_ID,
  getQuirkyProfileBrowserDefaultPartition,
  getQuirkyProfileBrowserSessionPartition
} from '../../../../../shared/quirky-profiles'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host'
import type { BrowserSessionProfile } from '../../../../../shared/browser-workspace-types'
import { registeredWebContentsIds, webviewRegistry } from './webview-registry'

function isAdmittedGuest(pageId: string, partition: string): boolean {
  const guest = webviewRegistry.get(pageId)
  const registeredId = registeredWebContentsIds.get(pageId)
  if (
    !guest?.isConnected ||
    registeredId === undefined ||
    guest.getAttribute('partition') !== partition
  ) {
    return false
  }
  try {
    return guest.getWebContentsId() === registeredId
  } catch {
    return false
  }
}

export function useBrowserPageWebviewPartition({
  browserPageId,
  sessionProfileId,
  sessionPartition,
  routedPartition
}: {
  browserPageId: string
  sessionProfileId: string | null
  sessionPartition: string | null
  routedPartition: string | null
}): string | null {
  const localProfiles = useAppStore(
    (s) => s.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID]
  )
  const ownerId = useAppStore((s) => s.activeQuirkyProfileId) ?? DEFAULT_LOCAL_QUIRKY_PROFILE_ID
  const profileId = sessionProfileId ?? 'default'
  const expectedPartition =
    profileId === 'default'
      ? getQuirkyProfileBrowserDefaultPartition(ownerId)
      : getQuirkyProfileBrowserSessionPartition(ownerId, profileId)
  const eligible = !routedPartition && (!sessionPartition || sessionPartition === expectedPartition)
  const listed =
    profileId === 'default' ||
    localProfiles?.some((p) => p.id === profileId && p.partition === expectedPartition)
  const needsLookup = eligible && !listed
  const resolve = window.api?.browser?.sessionResolvePartition
  const [lookup, setLookup] = useState<{
    catalog: BrowserSessionProfile[] | undefined
    expectedPartition: string
    confirmed: boolean
  } | null>(null)

  useEffect(() => {
    if (!needsLookup || !resolve) {
      return
    }
    let current = true
    const settle = (confirmed: boolean): void => {
      if (current) {
        setLookup({ catalog: localProfiles, expectedPartition, confirmed })
      }
    }
    // Old hosts can return Default for a missing id; only the exact non-default partition proves membership.
    void resolve({ profileId }).then(
      (partition) => settle(partition === expectedPartition),
      () => settle(false)
    )
    return () => {
      current = false
    }
  }, [expectedPartition, localProfiles, needsLookup, profileId, resolve])

  if (routedPartition) {
    return routedPartition
  }
  if (!eligible || (needsLookup && !resolve)) {
    return null
  }
  if (listed) {
    return expectedPartition
  }
  if (lookup?.catalog === localProfiles && lookup?.expectedPartition === expectedPartition) {
    return lookup.confirmed ? expectedPartition : null
  }
  // An incomplete catalog alone cannot revoke an existing guest or authorize a new one.
  return isAdmittedGuest(browserPageId, expectedPartition) ? expectedPartition : null
}
