import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { session, webFrameMain, type Session, type WebContents } from 'electron'
import type { BrowserSessionProfile } from '../../../shared/browser-workspace-types'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { browserSessionRegistry } from '../browser-session-registry'
import { isBrowserRoutePartition } from '../browser-route-identity'
import { BrowserExtensionProfile } from './browser-extension-profile'
import { snapshotExtensionTabs } from './api-runtime/browser-tabs'
import { browserTabLifecycle, registeredExtensionPage } from './api-runtime/browser-tab-lifecycle'
import { observeExtensionNavigation } from './api-runtime/web-navigation'
import { createWorkerCookieStore } from './api-runtime/worker-cookie-store'
import {
  openExtensionNetworkSession,
  trackExtensionNetworkGuest
} from './declarative-net-request/network-hooks'

const FIRST_LOAD_WAIT_MS = 3_000

const profiles = new Map<string, BrowserExtensionProfile>()
type BrowserExtensionSessionOwner = {
  profile: BrowserExtensionProfile
  partition: string
  profileLabel: string
  isCurrent: () => boolean
  ready: Promise<void>
  firstLoad: Promise<void>
  preparing: boolean
}
const sessionOwners = new WeakMap<Session, BrowserExtensionSessionOwner>()
const routes = new Map<string, { profileId: string; admitted: () => boolean }>()

function extensionRoot(partition: string): string {
  const key = createHash('sha256').update(partition).digest('hex')
  return join(getCanonicalUserDataPath(), 'Browser Extensions', key)
}

function isCurrentProfile(profile: BrowserSessionProfile): boolean {
  return browserSessionRegistry.getProfile(profile.id)?.partition === profile.partition
}

function partitionOwner(profile: BrowserSessionProfile): BrowserExtensionProfile {
  const { partition } = profile
  let owner = profiles.get(partition)
  if (!owner) {
    owner = new BrowserExtensionProfile(
      extensionRoot(partition),
      () => isCurrentProfile(profile),
      () => session.fromPartition(partition),
      (routePartition) => session.fromPartition(routePartition)
    )
    profiles.set(partition, owner)
  }
  return owner
}

export function browserExtensionProfileForId(profileId: string): BrowserExtensionProfile | null {
  const profile = browserSessionRegistry.getProfile(profileId)
  return profile ? partitionOwner(profile) : null
}

export function browserExtensionOwnerForSession(
  browserSession: Session
): BrowserExtensionSessionOwner | null {
  const owner = sessionOwners.get(browserSession)
  return owner?.isCurrent() ? owner : null
}

export function bindBrowserExtensionRoutePartition(
  partition: string,
  profileId: string,
  admitted: () => boolean
): void {
  if (isBrowserRoutePartition(partition)) {
    routes.set(partition, { profileId, admitted })
  }
}

export function unbindBrowserExtensionRoutePartition(partition: string): void {
  if (!routes.delete(partition)) {
    return
  }
  const runtime = session.fromPartition(partition)
  void sessionOwners
    .get(runtime)
    ?.profile.detach(runtime)
    .catch(() => {
      console.warn('[browser-extensions] Could not release routed extension runtime')
    })
  sessionOwners.delete(runtime)
}

export async function prepareBrowserExtensionPartition(partition: string): Promise<void> {
  const route = routes.get(partition)
  const profile = route
    ? browserSessionRegistry.getProfile(route.profileId)
    : browserSessionRegistry.listProfiles().find((entry) => entry.partition === partition)
  const isCurrent = (): boolean =>
    Boolean(
      profile &&
      isCurrentProfile(profile) &&
      (!route || (routes.get(partition) === route && route.admitted()))
    )
  if (!profile || !partition.startsWith('persist:') || !isCurrent()) {
    return
  }
  const browserSession = session.fromPartition(partition)
  if (browserSession === session.defaultSession) {
    return
  }
  const running = browserExtensionOwnerForSession(browserSession)
  if (running?.preparing) {
    return running.firstLoad
  }
  const owner = partitionOwner(profile)
  const ready = owner.prepare(
    browserSession,
    () => snapshotExtensionTabs(browserSession),
    route ? { partition, admitted: isCurrent } : undefined,
    createWorkerCookieStore,
    browserTabLifecycle(browserSession, profile.id, partition),
    (admitted) => openExtensionNetworkSession(browserSession, admitted)
  )
  const deadline = Promise.withResolvers<void>()
  const timer = setTimeout(deadline.resolve, FIRST_LOAD_WAIT_MS)
  timer.unref()
  const firstLoad = Promise.race([ready, deadline.promise])
  const binding = {
    profile: owner,
    partition,
    profileLabel: profile.label,
    isCurrent,
    firstLoad,
    ready,
    preparing: true
  }
  sessionOwners.set(browserSession, binding)
  const finish = (): void => {
    clearTimeout(timer)
    binding.preparing = false
  }
  void ready.then(finish, finish)
  await firstLoad
}

export function retainBrowserExtensionGuest(guest: WebContents): void {
  const binding = browserExtensionOwnerForSession(guest.session)
  if (!binding) {
    return
  }
  trackExtensionNetworkGuest(guest)
  const browserSession = guest.session
  observeExtensionNavigation(
    guest,
    (processId, routingId) => webFrameMain.fromId(processId, routingId),
    (event) => {
      const current = browserExtensionOwnerForSession(browserSession)
      if (current && registeredExtensionPage(guest, browserSession)) {
        current.profile.deliverNavigation(guest, event)
      }
    }
  )
  const retain = (): void => {
    if (!guest.isDestroyed() && binding.isCurrent()) {
      const release = binding.profile.retain(guest.session)
      if (release) {
        guest.once('destroyed', release)
      }
    }
  }
  if (binding.preparing) {
    void binding.ready.then(retain, () => {})
  } else {
    retain()
  }
}

export async function retireBrowserExtensionProfile(partition: string): Promise<void> {
  const owner = profiles.get(partition)
  profiles.delete(partition)
  await (
    owner ??
    new BrowserExtensionProfile(
      extensionRoot(partition),
      () => false,
      () => session.fromPartition(partition)
    )
  ).retire()
}
