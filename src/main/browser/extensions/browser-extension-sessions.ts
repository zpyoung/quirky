import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { session, type Session, type WebContents } from 'electron'
import type { BrowserSessionProfile } from '../../../shared/browser-workspace-types'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { browserSessionRegistry } from '../browser-session-registry'
import { snapshotExtensionTabs } from './api-runtime/browser-tabs'
import { BrowserExtensionProfile } from './browser-extension-profile'

const profiles = new Map<string, BrowserExtensionProfile>()
type BrowserExtensionSessionOwner = {
  profile: BrowserExtensionProfile
  partition: string
  profileLabel: string
}
const sessionOwners = new WeakMap<Session, BrowserExtensionSessionOwner>()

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
      () => session.fromPartition(partition)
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
  return sessionOwners.get(browserSession) ?? null
}

export async function prepareBrowserExtensionPartition(partition: string): Promise<void> {
  const profile = browserSessionRegistry
    .listProfiles()
    .find((entry) => entry.partition === partition)
  if (!profile || !partition.startsWith('persist:')) {
    return
  }
  const browserSession = session.fromPartition(partition)
  if (browserSession === session.defaultSession) {
    return
  }
  const owner = partitionOwner(profile)
  await owner.prepare(browserSession, () => snapshotExtensionTabs(browserSession))
  if (isCurrentProfile(profile)) {
    sessionOwners.set(browserSession, { profile: owner, partition, profileLabel: profile.label })
  }
}

export function retainBrowserExtensionGuest(guest: WebContents): void {
  const release = sessionOwners.get(guest.session)?.profile.retain(guest.session)
  if (release) {
    guest.once('destroyed', release)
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
