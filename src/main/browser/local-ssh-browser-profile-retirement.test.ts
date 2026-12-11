import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type SessionDouble = {
  partition: string
  clearStorageData: ReturnType<typeof vi.fn>
  clearCache: ReturnType<typeof vi.fn>
}

type GuestDouble = {
  session: SessionDouble
  destroyed: boolean
  getType: () => 'webview'
  isDestroyed: () => boolean
}

const mocks = vi.hoisted(() => {
  const sessions = new Map<string, SessionDouble>()
  return {
    userData: '',
    guests: [] as GuestDouble[],
    sessions,
    targets: [] as { id: string }[],
    closeGuest: vi.fn(),
    sessionFor: (partition: string): SessionDouble => {
      let existing = sessions.get(partition)
      if (!existing) {
        existing = { partition, clearStorageData: vi.fn(), clearCache: vi.fn() }
        sessions.set(partition, existing)
      }
      return existing
    }
  }
})

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { getPath: () => mocks.userData }),
    session: { fromPartition: mocks.sessionFor },
    webContents: { getAllWebContents: () => mocks.guests }
  }
})
vi.mock('./browser-route-guest-guard', () => ({ closeRouteGuest: mocks.closeGuest }))
vi.mock('./browser-route-session-policy', () => ({
  prepareBrowserRouteSessionPolicy: vi.fn(async () => {})
}))
vi.mock('./browser-route-webrtc-policy', () => ({ enforceBrowserRouteWebRtcPolicy: vi.fn() }))
vi.mock('./extensions/browser-extension-route-admission', () => ({
  bindBrowserExtensionRoutePartition: vi.fn()
}))
vi.mock('./browser-cookie-import-clear', () => ({
  withCookieMutationLock: async (_session: unknown, run: () => Promise<void>) => run()
}))
vi.mock('./browser-session-cookie-persistence', () => ({
  forgetBrowserSessionCookies: vi.fn(async () => {})
}))
vi.mock('./browser-session-registry', () => ({
  browserSessionRegistry: {
    onProfileDeleted: null,
    requireRouteBrowserProfile: vi.fn(),
    setupRoutePartitionPolicies: vi.fn(),
    clearRoutePartitionPolicies: vi.fn()
  }
}))
vi.mock('./local-ssh-browser-route', () => ({
  retainLocalSshBrowserRoute: vi.fn(async () => ({ host: '127.0.0.1', port: 1080 })),
  probeLocalSshBrowserRouteForwarding: vi.fn(async () => 'ok'),
  closeLocalSshBrowserRouteForTarget: vi.fn(async () => {})
}))
vi.mock('../ssh/targets/ssh-target-registry', () => ({
  getSshTargetRegistryStore: () => ({ listTargets: () => mocks.targets })
}))

import { browserSessionRegistry } from './browser-session-registry'
import {
  configureBrowserRoutePartitionBindingsForQuirkyProfile,
  currentBrowserRoutePartitionBindingStore
} from './browser-route-partition-binding-runtime'
import { registerBrowserRoutePartitionRetentionProbe } from './browser-route-partition-retention'
import { bindLocalSshBrowserPartition } from './local-ssh-browser-partition-bindings'
import {
  isLocalSshBrowserPartition,
  prepareLocalSshBrowserPartition
} from './local-ssh-browser-partitions'

const OWNER = 'owner-quirky-profile'
const OTHER_OWNER = 'other-quirky-profile'
const DELETED_PROFILE = 'deleted-browser-profile'
const KEPT_PROFILE = 'kept-browser-profile'

let profileDirectory = ''

beforeEach(() => {
  mocks.userData = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'quirky-ssh-retirement-')))
  profileDirectory = join(mocks.userData, 'profile')
  mocks.guests.length = 0
  mocks.sessions.clear()
  mocks.targets.length = 0
  mocks.closeGuest.mockReset().mockImplementation((guest: GuestDouble) => {
    guest.destroyed = true
  })
  actAsOwner(OWNER)
})

afterEach(async () => {
  await rm(mocks.userData, { recursive: true, force: true })
})

function actAsOwner(quirkyProfileId: string): void {
  configureBrowserRoutePartitionBindingsForQuirkyProfile({ quirkyProfileId, profileDirectory })
}

function openGuest(partition: string): GuestDouble {
  const guest: GuestDouble = {
    session: mocks.sessionFor(partition),
    destroyed: false,
    getType: () => 'webview',
    isDestroyed: () => guest.destroyed
  }
  mocks.guests.push(guest)
  return guest
}

function partitionDirectory(partition: string): string {
  return join(mocks.userData, 'Partitions', partition.slice('persist:'.length))
}

function seedStorage(partition: string): void {
  mkdirSync(partitionDirectory(partition), { recursive: true })
  writeFileSync(join(partitionDirectory(partition), 'Cookies'), 'scratch-cookie-bytes')
}

function hasStorage(partition: string): boolean {
  return existsSync(partitionDirectory(partition))
}

function boundPartitions(): string[] {
  return [...currentBrowserRoutePartitionBindingStore().listBindings().keys()]
}

async function deleteBrowserProfile(id: string): Promise<void> {
  const deleteProfile = browserSessionRegistry.onProfileDeleted
  if (!deleteProfile) {
    throw new Error('SSH profile retirement is not registered')
  }
  await deleteProfile({
    id,
    partition: `persist:local-${id}`,
    scope: 'isolated',
    label: id,
    source: null
  })
}

describe('deleting a browser profile retires its SSH partitions', () => {
  it('removes the owner’s jars for that profile and keeps every other jar and open page', async () => {
    const openHost = 'open-host'
    const importHost = 'import-host'
    const otherOwnerHost = 'other-owner-host'
    mocks.targets.push({ id: openHost }, { id: importHost }, { id: otherOwnerHost })
    const prepared = (
      await prepareLocalSshBrowserPartition({
        targetId: openHost,
        browserProfileId: DELETED_PROFILE
      })
    ).partition
    const importedOnly = bindLocalSshBrowserPartition(importHost, DELETED_PROFILE)
    const sibling = (
      await prepareLocalSshBrowserPartition({
        targetId: openHost,
        browserProfileId: KEPT_PROFILE
      })
    ).partition
    actAsOwner(OTHER_OWNER)
    const otherOwner = bindLocalSshBrowserPartition(otherOwnerHost, DELETED_PROFILE)
    const otherOwnerSameHost = bindLocalSshBrowserPartition(openHost, DELETED_PROFILE)
    actAsOwner(OWNER)
    for (const partition of [prepared, importedOnly, sibling, otherOwner, otherOwnerSameHost]) {
      seedStorage(partition)
    }
    const localGuest = openGuest(`persist:local-${DELETED_PROFILE}`)
    const retiredGuest = openGuest(prepared)
    const siblingGuest = openGuest(sibling)
    const unrelatedGuest = openGuest('persist:unrelated')

    await deleteBrowserProfile(DELETED_PROFILE)

    expect([localGuest, retiredGuest].every((guest) => guest.destroyed)).toBe(true)
    expect([siblingGuest, unrelatedGuest].some((guest) => guest.destroyed)).toBe(false)
    expect(hasStorage(prepared)).toBe(false)
    expect(hasStorage(importedOnly)).toBe(false)
    expect(boundPartitions().sort()).toEqual([sibling, otherOwner, otherOwnerSameHost].sort())
    for (const kept of [sibling, otherOwner, otherOwnerSameHost]) {
      expect(hasStorage(kept)).toBe(true)
    }
    expect(mocks.sessionFor(prepared).clearStorageData).toHaveBeenCalledOnce()
    expect(mocks.sessionFor(importedOnly).clearStorageData).toHaveBeenCalledOnce()
    for (const kept of [sibling, otherOwner, otherOwnerSameHost]) {
      expect(mocks.sessionFor(kept).clearStorageData).not.toHaveBeenCalled()
    }
    expect(isLocalSshBrowserPartition(prepared)).toBe(false)
    expect(isLocalSshBrowserPartition(sibling)).toBe(true)
  })

  it('leaves a jar another owner still retains, along with its metadata', async () => {
    const releasedHost = 'released-host'
    const retainedHost = 'retained-host'
    mocks.targets.push({ id: releasedHost }, { id: retainedHost })
    const released = bindLocalSshBrowserPartition(releasedHost, DELETED_PROFILE)
    const retained = bindLocalSshBrowserPartition(retainedHost, DELETED_PROFILE)
    seedStorage(released)
    seedStorage(retained)
    const stopRetaining = registerBrowserRoutePartitionRetentionProbe(
      (partition) => partition === retained
    )

    try {
      await deleteBrowserProfile(DELETED_PROFILE)
    } finally {
      stopRetaining()
    }

    expect(hasStorage(released)).toBe(false)
    expect(hasStorage(retained)).toBe(true)
    expect(boundPartitions()).toEqual([retained])
    expect(mocks.sessionFor(retained).clearStorageData).not.toHaveBeenCalled()
  })
})
