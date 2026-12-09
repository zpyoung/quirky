import { app, session, webContents, type Session, type WebContents } from 'electron'
import { closeRouteGuest } from './browser-route-guest-guard'
import { sshExecutionHostStorageIdentity } from './browser-execution-host-storage-identity'
import {
  deriveBrowserRoutePartition,
  deriveLocalSshBrowserRoutePartitionStorageScope
} from './browser-route-identity'
import {
  activeBrowserRoutePartitionQuirkyProfileId,
  currentBrowserRoutePartitionBindingStore
} from './browser-route-partition-binding-runtime'
import {
  isBrowserRoutePartitionRetainedByAnyOwner,
  registerBrowserRoutePartitionRetentionProbe
} from './browser-route-partition-retention'
import { releaseEvictedBrowserRoutePartitionStorage } from './browser-route-partition-storage-dependencies'
import {
  prepareBrowserRouteSessionPolicy,
  type BrowserRouteProxyEndpoint
} from './browser-route-session-policy'
import { enforceBrowserRouteWebRtcPolicy } from './browser-route-webrtc-policy'
import { browserSessionRegistry } from './browser-session-registry'
import {
  closeLocalSshBrowserRouteForTarget,
  probeLocalSshBrowserRouteForwarding,
  retainLocalSshBrowserRoute
} from './local-ssh-browser-route'

const AUTHORITY_CONNECTION_IDENTITY_TAG = 'quirky-local-ssh-browser'
const AUTHORITY_CONNECTION_IDENTITY_VERSION = 1

type PreparedLocalSshPartition = {
  partition: string
  targetId: string
  browserProfileId: string
  proxyEndpoint: BrowserRouteProxyEndpoint
}

type PendingLocalSshPartition = {
  targetId: string
  browserProfileId: string
  storage: { partition: string | null }
  promise: Promise<PreparedLocalSshPartition>
}

const preparedByIdentityKey = new Map<string, PendingLocalSshPartition>()
const preparedByPartition = new Map<string, PreparedLocalSshPartition>()
const partitionBySession = new WeakMap<Session, string>()

/**
 * Connection identity of the app's own SSH provider. Deliberately free of any
 * per-boot value: the same Quirky profile reaching the same SSH target must keep
 * reusing one partition, or cookies die on every restart.
 */
export function localSshBrowserAuthorityConnectionIdentity(quirkyProfileId: string): string {
  return JSON.stringify([
    AUTHORITY_CONNECTION_IDENTITY_TAG,
    AUTHORITY_CONNECTION_IDENTITY_VERSION,
    quirkyProfileId
  ])
}

export function isLocalSshBrowserPartition(partition: string): boolean {
  const prepared = preparedByPartition.get(partition)
  if (!prepared) {
    return false
  }
  try {
    browserSessionRegistry.requireRouteBrowserProfile(prepared.browserProfileId)
    return true
  } catch {
    return false
  }
}

/** The jar this target's routed pages of this profile use; null until a page has prepared it. */
export function preparedLocalSshBrowserPartition(
  targetId: string,
  browserProfileId: string
): string | null {
  const quirkyProfileId = activeBrowserRoutePartitionQuirkyProfileId()
  if (!quirkyProfileId) {
    return null
  }
  const { partition } = deriveLocalSshBrowserPartition(quirkyProfileId, targetId, browserProfileId)
  return isLocalSshBrowserPartition(partition) ? partition : null
}

function deriveLocalSshBrowserPartition(
  quirkyProfileId: string,
  targetId: string,
  browserProfileId: string
): ReturnType<typeof deriveBrowserRoutePartition> {
  return deriveBrowserRoutePartition({
    quirkyProfileId,
    browserProfileId,
    authorityConnectionIdentity: localSshBrowserAuthorityConnectionIdentity(quirkyProfileId),
    executionHostIdentity: sshExecutionHostStorageIdentity(targetId)
  })
}

export function localSshBrowserPartitionForSession(webSession: Session): string | null {
  return partitionBySession.get(webSession) ?? null
}

/** The SSH target a session's prepared route partition egresses through, or null if unrouted. */
export function localSshBrowserTargetIdForSession(webSession: Session): string | null {
  const partition = partitionBySession.get(webSession)
  return partition ? (preparedByPartition.get(partition)?.targetId ?? null) : null
}

/**
 * Derives, binds, and proxies the route partition for (SSH target × browser
 * profile), fail-closed: the partition is only handed to the renderer once
 * `setProxy` is verified, so a page can never paint on an unproxied session.
 */
export async function prepareLocalSshBrowserPartition(input: {
  targetId: string
  browserProfileId: string
  /** Set by the error card's "Try anyway": mounts despite a failed forwarding probe. */
  skipProbe?: boolean
}): Promise<{ partition: string }> {
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  // Why: the probe intent is part of the key — otherwise a "Try anyway" success
  // would satisfy every later probed prepare from cache, and clearing the
  // persisted skip in settings could never resurface the classified card
  // without an app restart.
  const identityKey = JSON.stringify([
    input.targetId,
    input.browserProfileId,
    input.skipProbe === true
  ])
  let pending = preparedByIdentityKey.get(identityKey)
  if (!pending) {
    const storage: PendingLocalSshPartition['storage'] = { partition: null }
    const promise = prepareFresh(input, storage)
    pending = {
      targetId: input.targetId,
      browserProfileId: input.browserProfileId,
      storage,
      promise
    }
    preparedByIdentityKey.set(identityKey, pending)
    promise.catch(() => {
      if (preparedByIdentityKey.get(identityKey) === pending) {
        preparedByIdentityKey.delete(identityKey)
      }
    })
  }
  const prepared = await pending.promise
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  return { partition: prepared.partition }
}

async function prepareFresh(
  input: { targetId: string; browserProfileId: string; skipProbe?: boolean },
  storage: PendingLocalSshPartition['storage']
): Promise<PreparedLocalSshPartition> {
  const quirkyProfileId = activeBrowserRoutePartitionQuirkyProfileId()
  if (!quirkyProfileId) {
    throw new Error('browser_local_route_profile_unavailable')
  }
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  const proxyEndpoint = await retainLocalSshBrowserRoute(input.targetId)
  if (!input.skipProbe) {
    // Why: AllowTcpForwarding no is the one enterprise config that breaks every
    // page while the terminal works; catching it here puts a plain-language
    // explanation on the gate card instead of opaque per-page SOCKS errors.
    const verdict = await probeLocalSshBrowserRouteForwarding(input.targetId)
    if (verdict === 'forwarding-blocked') {
      throw new Error('browser_local_route_forwarding_blocked')
    }
    if (verdict === 'ssh-unavailable') {
      throw new Error('browser_local_route_ssh_unavailable')
    }
  }
  const derived = deriveLocalSshBrowserPartition(
    quirkyProfileId,
    input.targetId,
    input.browserProfileId
  )
  const bindings = currentBrowserRoutePartitionBindingStore({
    isPartitionRetained: isBrowserRoutePartitionRetainedByAnyOwner
  })
  const persistedFingerprint = bindings.get(derived.partition)
  if (persistedFingerprint === null) {
    const evicted = bindings.set(
      derived.partition,
      derived.bindingFingerprint,
      deriveLocalSshBrowserRoutePartitionStorageScope({ quirkyProfileId, targetId: input.targetId })
    )
    if (evicted.length > 0) {
      void releaseEvictedBrowserRoutePartitionStorage(
        evicted,
        isBrowserRoutePartitionRetainedByAnyOwner
      )
    }
  } else if (persistedFingerprint !== derived.bindingFingerprint) {
    throw new Error('browser_route_partition_binding_conflict')
  } else {
    bindings.touch(derived.partition)
  }
  storage.partition = derived.partition
  await prepareBrowserRouteSessionPolicy({
    partition: derived.partition,
    browserProfileId: input.browserProfileId,
    proxyEndpoint,
    dependencies: {
      getSession: (partition) => session.fromPartition(partition),
      setupPolicies: ({ partition, browserProfileId }) =>
        browserSessionRegistry.setupRoutePartitionPolicies(partition, browserProfileId),
      clearPolicies: ({ partition }) => {
        browserSessionRegistry.clearRoutePartitionPolicies(partition)
      }
    }
  })
  const prepared: PreparedLocalSshPartition = {
    partition: derived.partition,
    targetId: input.targetId,
    browserProfileId: input.browserProfileId,
    proxyEndpoint
  }
  preparedByPartition.set(derived.partition, prepared)
  partitionBySession.set(session.fromPartition(derived.partition), derived.partition)
  ensureLocalSshWebRtcGuard()
  return prepared
}

/** Guests, popups, and workers alike: any WebContents born into one of these sessions gets the UDP guard. */
export function enforceLocalSshWebRtcPolicyForGuest(guest: WebContents): void {
  if (!localSshBrowserPartitionForSession(guest.session)) {
    return
  }
  enforceBrowserRouteWebRtcPolicy(guest, () => {})
}

let webRtcGuardInstalled = false
function ensureLocalSshWebRtcGuard(): void {
  if (webRtcGuardInstalled) {
    return
  }
  webRtcGuardInstalled = true
  // Why: the route path relies on exact attach call sites for this guard; a
  // session-scoped backstop closes the WebRTC UDP leak for every future guest.
  app.on('web-contents-created', (_event, contents) => {
    enforceLocalSshWebRtcPolicyForGuest(contents)
  })
}

/** Route + partition records for a removed target; storage clearing is the caller's second step. */
export async function releaseLocalSshBrowserPartitionsForTarget(targetId: string): Promise<void> {
  await closeLocalSshBrowserRouteForTarget(targetId)
  await releasePreparedPartitions((pending) => pending.targetId === targetId)
}

async function releasePreparedPartitions(
  owns: (pending: PendingLocalSshPartition) => boolean,
  released = new Set<string>()
): Promise<void> {
  let failure: unknown
  let contentsBySession: Map<Session, WebContents[]> | null = null
  const invalidateContents = (): void => {
    contentsBySession = null
  }
  app.on('web-contents-created', invalidateContents)
  try {
    for (const [identityKey, pending] of preparedByIdentityKey) {
      if (!owns(pending)) {
        continue
      }
      const prepared = await pending.promise.catch(() => null)
      if (pending.storage.partition) {
        released.add(pending.storage.partition)
      }
      if (prepared) {
        preparedByIdentityKey.delete(identityKey)
        preparedByPartition.delete(prepared.partition)
        // Close guests before clearing storage so they cannot recreate cookies after bindings are removed.
        const partitionSession = session.fromPartition(prepared.partition)
        if (!contentsBySession) {
          contentsBySession = new Map()
          for (const contents of webContents.getAllWebContents()) {
            if (!contents.isDestroyed()) {
              const peers = contentsBySession.get(contents.session) ?? []
              peers.push(contents)
              contentsBySession.set(contents.session, peers)
            }
          }
        }
        for (const contents of contentsBySession.get(partitionSession) ?? []) {
          if (!contents.isDestroyed()) {
            closeRouteGuest(contents)
          }
        }
        try {
          browserSessionRegistry.clearRoutePartitionPolicies(prepared.partition)
        } catch (error) {
          failure ??= error
        }
      }
    }
  } finally {
    app.removeListener('web-contents-created', invalidateContents)
  }
  if (failure) {
    throw failure
  }
}

registerBrowserRoutePartitionRetentionProbe((partition) => preparedByPartition.has(partition))

// Registry stays routing-agnostic; this module installs its own profile-deletion hook.
browserSessionRegistry.onProfileDeleted = async (profileId) => {
  const partitions = new Set<string>()
  try {
    await releasePreparedPartitions((pending) => pending.browserProfileId === profileId, partitions)
  } finally {
    await releaseEvictedBrowserRoutePartitionStorage(
      [...partitions],
      isBrowserRoutePartitionRetainedByAnyOwner
    )
  }
}
