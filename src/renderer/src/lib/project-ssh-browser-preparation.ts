import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getDefaultBrowserProfileForHost } from '@/store/slices/browser/browser-host-state'
import {
  getManagedBrowserProfileOwner,
  isManagedBrowserProfileOf,
  unadmittedBrowserPartition,
  type ManagedBrowserProfileOwner
} from '../../../shared/browser-profile-scope'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../../shared/execution-host'
import type { BrowserLinkDestination } from './browser-link-destination'
import { resolveSshWorkspaceBrowserRouteEligibility } from './ssh-workspace-browser-route-eligibility'
import { openFailure } from './workspace-browser-tab-presentation'

export type ProjectBrowserOpen = { validateRoute: (state: AppState) => boolean }

function managedSshProfileId(
  state: AppState,
  owner: ManagedBrowserProfileOwner
): string | undefined {
  return state.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID]?.find((row) =>
    isManagedBrowserProfileOf(row, owner)
  )?.id
}

function waitForManagedSshProfile(placeholderId: string): Promise<void> | undefined {
  if (useAppStore.getState().managedBrowserProfileStatusById[placeholderId] !== 'pending') {
    return
  }
  const { promise, resolve } = Promise.withResolvers<void>()
  const unsubscribe = useAppStore.subscribe((state) => {
    if (state.managedBrowserProfileStatusById[placeholderId] !== 'pending') {
      unsubscribe()
      resolve()
    }
  })
  return promise
}

export async function prepareProjectSshBrowser(
  destination: BrowserLinkDestination,
  projectOpen: ProjectBrowserOpen,
  error: string,
  isCurrentRequest?: () => boolean
): Promise<boolean> {
  const { profileHostId: hostId, executionHostId: ownerHostId, worktreeId } = destination
  let current = useAppStore.getState()
  const validateRoute = projectOpen.validateRoute
  const ssh = resolveSshWorkspaceBrowserRouteEligibility(
    ownerHostId,
    current.settings,
    current.runtimeEnvironments
  )
  if (!validateRoute(current) || !ssh?.eligible) {
    throw openFailure(error, { kind: 'blocked' })
  }
  const profileOwner = getManagedBrowserProfileOwner(
    current.settings?.browserProfileScope,
    worktreeId
  )
  const initialProfileId = destination.sessionProfileId
  if (
    initialProfileId &&
    destination.sessionPartition === unadmittedBrowserPartition(initialProfileId)
  ) {
    // Main's preflight only accepts a real profile. Join the store's in-flight creation
    // instead of sending the placeholder or starting a second profile creation.
    await waitForManagedSshProfile(initialProfileId)
    if (isCurrentRequest?.() === false) {
      return false
    }
    current = useAppStore.getState()
    const profileId = profileOwner && managedSshProfileId(current, profileOwner)
    if (!profileId || profileId === initialProfileId) {
      throw openFailure(error, { kind: 'blocked' })
    }
    destination.sessionProfileId = profileId
    destination.sessionPartition = null
  }
  projectOpen.validateRoute = (latest) => {
    if (!validateRoute(latest)) {
      return false
    }
    const latestSsh = resolveSshWorkspaceBrowserRouteEligibility(
      ownerHostId,
      latest.settings,
      latest.runtimeEnvironments
    )
    const latestOwner = getManagedBrowserProfileOwner(
      latest.settings?.browserProfileScope,
      worktreeId
    )
    const profileId = latestOwner
      ? managedSshProfileId(latest, latestOwner)
      : getDefaultBrowserProfileForHost(latest, hostId)
    return (
      latestSsh?.eligible === true &&
      latestSsh.targetId === ssh.targetId &&
      latestSsh.expectedSshTargetGeneration === ssh.expectedSshTargetGeneration &&
      latestOwner?.kind === profileOwner?.kind &&
      latestOwner?.id === profileOwner?.id &&
      profileId !== undefined &&
      (profileId ?? 'default') === (destination.sessionProfileId ?? 'default')
    )
  }
  if (!projectOpen.validateRoute(current)) {
    throw openFailure(error, { kind: 'blocked' })
  }
  // The browser pane verifies this same partition before mounting. Check it before
  // switching workspace so missing SSH or forwarding doesn't replace the user's view.
  const { partition } = await window.api.browser.prepareSshWorkspacePartition({
    targetId: ssh.targetId,
    browserProfileId: destination.sessionProfileId ?? 'default',
    expectedSshTargetGeneration: ssh.expectedSshTargetGeneration,
    skipProbe: current.settings?.browserSshWorkspaceRoutingProbeSkippedTargetIds?.includes(
      ssh.targetId
    )
  })
  if (isCurrentRequest?.() === false) {
    return false
  }
  if (
    hostId === ownerHostId &&
    parseExecutionHostId(hostId)?.kind === 'ssh' &&
    (destination.sessionProfileId ?? 'default') === 'default'
  ) {
    destination.verifiedProjectSshDefaultPartition = partition
  }
  return true
}
