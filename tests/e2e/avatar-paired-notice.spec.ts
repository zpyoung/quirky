import { expect, test } from '@stablyai/playwright-test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import {
  createAvatarDirectDelivery,
  type NativeDirectNotice
} from '../../src/main/avatar/avatar-direct-delivery'
import { AvatarHold } from '../../src/main/avatar/avatar-hold'
import {
  AvatarHeldItemsFile,
  createDeliveryStoreReceipts,
  createInboxStoreHoldPersistence
} from '../../src/main/avatar/avatar-hold-persistence'
import { heimdallApprovalOfferInput } from '../../src/main/avatar/avatar-offer-inputs'
import { AvatarRemoteInbox } from '../../src/main/avatar/avatar-remote-inbox'
import { createAvatarStores } from '../../src/main/avatar/avatar-stores'
import {
  createFleetEnvironmentTransport,
  type FleetEnvironmentIdentity
} from '../../src/main/fork-heimdall/fleet-environment-transport'
import { getActiveProfileStateLocation } from '../../src/main/persistence/profile-state/profile-state-active-location'
import { DeviceRegistry } from '../../src/main/runtime/device-registry'
import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import { LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId } from '../../src/shared/execution-host'
import { getDefaultNotificationSettings } from '../../src/shared/notification-settings-defaults'
import { sendRemoteRuntimeRequest } from '../../src/shared/remote-runtime-client'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment,
  resolveEnvironment,
  updateEnvironmentFromPairingCode
} from '../../src/shared/runtime-environment-store'
import { getPreferredPairedRuntimeConnection } from '../../src/shared/runtime-environments'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'

const AVATAR_HOST = 'inert-notice-avatar'
const RETRY_MS = 30_000
const ownerSettings = {
  notifications: { ...getDefaultNotificationSettings(), enabled: false },
  telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000' }
}

function ownerHold(host: HeadlessPairedRuntimeHost): AvatarHeldItemsFile {
  const location = getActiveProfileStateLocation(host.userDataDir)
  if (!location) {
    throw new Error('No active fixture profile')
  }
  return new AvatarHeldItemsFile(() => dirname(location.dataFile))
}

function offerWhileStopped(hold: AvatarHeldItemsFile, name: string): InboxItem {
  const offer = heimdallApprovalOfferInput(
    { watcherId: 'inert-watcher', entryId: name, repoId: 'fixture-repo', worktreeId: null },
    { title: 'Fixture approval', body: name },
    { source: 'agent-task-complete', notificationId: name, isActiveWorktree: false }
  )
  const producer = new AvatarHold({
    hostId: LOCAL_EXECUTION_HOST_ID,
    persistence: hold,
    deliver: async () => false,
    hasReceipt: (id) => hold.has(id)
  })
  try {
    expect(producer.offer(offer)).toBe('held')
    const item = hold.findByHoldKey(offer.holdKey, ['held'])
    if (!item) {
      throw new Error(`Fixture offer ${name} was not held`)
    }
    return item
  } finally {
    producer.dispose()
  }
}

async function seedHeld(host: HeadlessPairedRuntimeHost, names: string[]): Promise<InboxItem[]> {
  const items: InboxItem[] = []
  await host.restartServeProcess({
    betweenProcesses: () => {
      const hold = ownerHold(host)
      items.push(...names.map((name) => offerWhileStopped(hold, name)))
    }
  })
  return items
}

async function waitForLease(host: HeadlessPairedRuntimeHost): Promise<string> {
  await expect.poll(() => ownerHold(host).lease()?.avatarHostId).toBe(AVATAR_HOST)
  const holder = ownerHold(host).lease()?.holderDeviceId
  if (!holder) {
    throw new Error('The owner did not persist an authenticated lease holder')
  }
  return holder
}

test('paired notices retry and dedupe without crossing owner or pairing revision', async () => {
  test.setTimeout(240_000)
  const clientDir = mkdtempSync(join(tmpdir(), 'quirky-e2e-avatar-notice-client-'))
  const fixtureDatabase = new AvatarDatabase(':memory:')
  const stores = createAvatarStores(fixtureDatabase)
  const environments = createFleetEnvironmentTransport(() => clientDir)
  const receipts = createDeliveryStoreReceipts(stores.deliveries)
  const attempts: NativeDirectNotice[] = []
  const delivery = createAvatarDirectDelivery({
    receipts,
    channels: {
      dispatch: () => null,
      sendDecisionNow: async () => false,
      // Only this sink is simulated; no Notification Center, OS Focus or mobile push.
      native: (notice) => {
        const seen = attempts.some((previous) => previous.notificationId === notice.notificationId)
        attempts.push(notice)
        return (
          notice.notificationId !== 'stale-queued' && (notice.notificationId !== 'retry' || seen)
        )
      }
    }
  })
  const timers = new Map<number, () => void>()
  const localHold = new AvatarHold({
    hostId: LOCAL_EXECUTION_HOST_ID,
    pairedEnvironments: environments,
    persistence: createInboxStoreHoldPersistence(stores.inbox),
    deliver: delivery.deliverHeldItemDirect,
    hasReceipt: receipts.has,
    setTimer: (run, delay) => {
      timers.set(delay, run)
      return () => timers.delete(delay)
    }
  })
  const runRetry = async () => {
    await expect.poll(() => timers.has(RETRY_MS)).toBe(true)
    const retry = timers.get(RETRY_MS)
    timers.delete(RETRY_MS)
    retry?.()
  }
  const mirror = new AvatarRemoteInbox({
    environments,
    stores,
    avatarHostId: () => AVATAR_HOST,
    onHeld: () => {},
    onChanged: () => {},
    onNativeFallback: (item) => localHold.notifyPairedNativeFallback(item)
  })
  const reconnect = () => {
    mirror.stop()
    mirror.setPresent(true)
    mirror.start()
  }
  const hosts: HeadlessPairedRuntimeHost[] = []
  const launch = async () => {
    const host = await launchHeadlessPairedRuntimeHost({
      pinnedServePort: true,
      initialSettings: ownerSettings
    })
    hosts.push(host)
    return host
  }
  const endLease = async (identity: FleetEnvironmentIdentity) => {
    mirror.drainNativeFallbacks()
    const reply = await environments.read(identity, 'avatarInbox.presence', {
      avatarHostId: AVATAR_HOST,
      ttlMs: 0
    })
    expect(reply).toMatchObject({ ok: true, result: { held: 0 } })
  }
  try {
    const owner = await launch()
    const saved = addEnvironmentFromPairingCode(clientDir, {
      name: 'Notice owner',
      pairingCode: owner.offer.pairingUrl
    })
    const original = { id: saved.id, pairingRevision: saved.pairingRevision ?? saved.createdAt }
    const mirrored = (item: InboxItem, environmentId = original.id) =>
      stores.inbox.findRemote(toRuntimeExecutionHostId(environmentId), item.id)
    const acceptHeld = async (item: InboxItem) => {
      await expect
        .poll(() => mirrored(item))
        .toMatchObject({
          state: 'held',
          pairedNativeFallback: 'pending'
        })
    }
    const attemptsFor = (name: string) =>
      attempts.filter(({ notificationId }) => notificationId === name)
    reconnect()
    const originalHolder = await waitForLease(owner)

    const [retry, queued] = await seedHeld(owner, ['retry', 'stale-queued'])
    reconnect()
    await acceptHeld(retry)
    await acceptHeld(queued)
    expect(attempts).toEqual([])
    await endLease(original)
    await expect.poll(() => attemptsFor('retry')).toHaveLength(1)
    expect(stores.deliveries.receipt(mirrored(retry)?.id ?? '')).toBeNull()
    await runRetry()
    await expect
      .poll(() => stores.deliveries.receipt(mirrored(retry)?.id ?? ''))
      .toMatchObject({
        channel: 'native',
        notificationId: 'retry'
      })
    expect(attemptsFor('retry')).toEqual([
      expect.objectContaining({
        body: 'retry',
        executionHost: toRuntimeExecutionHostId(original.id)
      }),
      expect.objectContaining({
        body: 'retry',
        executionHost: toRuntimeExecutionHostId(original.id)
      })
    ])
    await expect.poll(() => attemptsFor('stale-queued')).toHaveLength(2)

    reconnect()
    await waitForLease(owner)
    const [pending] = await seedHeld(owner, ['stale-pending'])
    reconnect()
    await acceptHeld(pending)
    const replacement = await launch()
    await replacement.restartServeProcess({
      betweenProcesses: () => {
        ownerHold(replacement).save({ ...pending, state: 'delivered-direct' })
      }
    })
    const unrelated = addEnvironmentFromPairingCode(clientDir, {
      name: 'Unrelated fixture owner',
      pairingCode: replacement.offer.pairingUrl
    })
    reconnect()
    await waitForLease(replacement)
    await expect.poll(() => mirrored(pending, unrelated.id)?.state).toBe('delivered-direct')
    expect(mirrored(pending)?.state).toBe('held')
    expect(attemptsFor('stale-pending')).toEqual([])

    mirror.stop()
    const priorConnection = getPreferredPairedRuntimeConnection(
      resolveEnvironment(clientDir, original.id)
    )
    removeEnvironment(clientDir, unrelated.id)
    const updated = updateEnvironmentFromPairingCode(clientDir, original.id, {
      pairingCode: replacement.offer.pairingUrl
    })
    const current = {
      id: updated.id,
      pairingRevision: updated.pairingRevision ?? updated.createdAt
    }
    expect(current.pairingRevision).toBeGreaterThan(original.pairingRevision)
    await owner.restartServeProcess({
      betweenProcesses: () => {
        expect(new DeviceRegistry(owner.userDataDir).removeDevice(originalHolder)).toBe(true)
        ownerHold(owner).saveLease(null)
      }
    })
    await expect(
      environments.read(original, 'avatarInbox.presence', { avatarHostId: AVATAR_HOST, ttlMs: 0 })
    ).rejects.toMatchObject({ availability: 'replaced' })
    await expect(
      sendRemoteRuntimeRequest(
        priorConnection,
        'avatarInbox.presence',
        { avatarHostId: AVATAR_HOST, ttlMs: 0 },
        5_000
      )
    ).rejects.toMatchObject({ code: 'unauthorized' })
    reconnect()
    await waitForLease(replacement)
    await expect.poll(() => mirrored(pending)?.state).toBe('delivered-direct')
    expect(attemptsFor('stale-pending')).toEqual([])
    await runRetry()
    expect(attemptsFor('stale-queued')).toHaveLength(2)
    expect(attemptsFor('retry')).toHaveLength(2)

    const [fresh] = await seedHeld(replacement, ['replacement'])
    reconnect()
    await acceptHeld(fresh)
    await endLease(current)
    await expect
      .poll(() => stores.deliveries.receipt(mirrored(fresh)?.id ?? ''))
      .toMatchObject({
        channel: 'native',
        notificationId: 'replacement'
      })
    expect(attemptsFor('replacement')).toEqual([
      expect.objectContaining({
        body: 'replacement',
        executionHost: toRuntimeExecutionHostId(current.id)
      })
    ])
    expect(attemptsFor('stale-pending')).toEqual([])
    expect(attemptsFor('stale-queued')).toHaveLength(2)
    expect(attemptsFor('retry')).toHaveLength(2)
  } finally {
    mirror.stop()
    localHold.dispose()
    fixtureDatabase.close()
    rmSync(clientDir, { recursive: true, force: true })
    await Promise.all(hosts.map((host) => host.dispose()))
  }
})
