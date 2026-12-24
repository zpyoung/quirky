import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AVATAR_BLOCKED_DEADLINE_MS,
  AVATAR_DELIVERY_DEADLINE_MS,
  AVATAR_PRESENCE_TTL_MS,
  type InboxItem,
  type InboxItemInput
} from '../../shared/avatar/avatar-types'
import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { NeedsYouLedger } from '../needs-you/needs-you-ledger'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatcher-stream-options'
import { AVATAR_INBOX_METHODS, bindAvatarInbox } from '../runtime/rpc/methods/avatar-inbox'
import { AvatarDatabase } from './avatar-database'
import {
  createAvatarDirectDelivery,
  type AvatarDirectDeliveryChannels,
  type NativeDirectNotice
} from './avatar-direct-delivery'
import { AvatarHold, type AvatarHoldPersistence } from './avatar-hold'
import {
  heimdallApprovalOfferInput,
  heimdallEscalationOfferInput,
  loopOfferInput
} from './avatar-offer-inputs'
import { AvatarHoldFeed } from './avatar-hold-feed'
import {
  AvatarHeldItemsFile,
  createDeliveryStoreReceipts,
  createInboxStoreHoldPersistence,
  type AvatarDeliveryReceipts
} from './avatar-hold-persistence'
import { createAvatarStores } from './avatar-stores'

// keeps the dispatcher from loading every method module; these tests reach only avatarInbox.*
vi.mock('../runtime/rpc/methods', () => ({ ALL_RPC_METHODS: [] }))

const START = Date.UTC(2026, 11, 4, 12, 0, 0)
const PANDO_WRK4_20 =
  '063effe4-25f2-4b0c-b3a5-4eeebccb867a::/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-pando/wrk4-20-remove-says-space-freed'

function input(overrides: Partial<InboxItemInput> = {}): InboxItemInput {
  return {
    kind: 'ask',
    source: { kind: 'ask', id: 'ask_1' },
    originalText: 'Which database should the migration target?',
    floor: null,
    blocked: false,
    informational: false,
    holdKey: 'ask:local:ask_1',
    directNotice: {
      channel: 'delivery-service',
      request: {
        source: 'pending-ask',
        title: 'An agent asks',
        body: 'Which database?',
        notificationId: 'ask-pending-ask_1',
        holdKey: 'ask:local:ask_1'
      }
    },
    ...overrides
  }
}

function fakeChannels(initiallyNativeReady = true) {
  let nativeReady = initiallyNativeReady
  const dispatched: { notificationId?: string; title?: string; body?: string; holdKey?: string }[] =
    []
  const native: NativeDirectNotice[] = []
  const decisions: string[] = []
  const channels: AvatarDirectDeliveryChannels = {
    dispatch: (request) => {
      dispatched.push(request)
      return { delivered: true }
    },
    native: (notice) => {
      if (nativeReady) {
        native.push(notice)
      }
      return nativeReady
    },
    sendDecisionNow: async (workstreamId, decisionId) => {
      decisions.push(`${workstreamId}/${decisionId}`)
      return true
    }
  }
  const setNativeReady = (ready: boolean) => {
    nativeReady = ready
  }
  return { channels, dispatched, native, decisions, setNativeReady }
}

function buildHold(
  persistence: AvatarHoldPersistence,
  receipts: AvatarDeliveryReceipts,
  nativeReady = true
) {
  const sent = fakeChannels(nativeReady)
  const delivery = createAvatarDirectDelivery({ channels: sent.channels, receipts })
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: (item, reason) => delivery.deliverHeldItemDirect(item, reason),
    hasReceipt: (itemId) => receipts.has(itemId),
    warn: () => {}
  })
  return { hold, ...sent }
}

function desktopHold(nativeReady = true) {
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const built = buildHold(
    createInboxStoreHoldPersistence(stores.inbox),
    createDeliveryStoreReceipts(stores.deliveries),
    nativeReady
  )
  built.hold.start()
  return { ...built, stores }
}

function lease(ttlMs = AVATAR_PRESENCE_TTL_MS) {
  return { avatarHostId: 'desktop-runtime', expiresAt: Date.now() + ttlMs }
}

function only(items: InboxItem[]): InboxItem {
  expect(items).toHaveLength(1)
  return items[0]
}

describe('AvatarHold', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps finished reports for automatic cleanup but lets a requested cleanup ignore them', () => {
    const { hold, stores } = desktopHold()
    const worktreeId = 'repo::/work/finished'
    try {
      hold.setPresence(lease())
      hold.offer(
        input({
          kind: 'finished',
          source: { kind: 'terminal', id: 'terminal-1', worktreeId },
          holdKey: 'done:workspace:1'
        })
      )
      expect(hold.holdsWorktree(worktreeId)).toBe(true)
      expect(hold.holdsWorktree(worktreeId, true)).toBe(false)
      hold.offer(
        input({
          source: { kind: 'ask', id: 'question-1', worktreeId },
          holdKey: 'ask:local:question-1'
        })
      )
      expect(hold.holdsWorktree(worktreeId, true)).toBe(true)
    } finally {
      hold.dispose()
      stores.database.close()
    }
  })

  it('lets a merged worktree go although its merge notice is still in Needs you', () => {
    const { hold, stores } = desktopHold()
    const worktreeId = PANDO_WRK4_20
    const ledger = new NeedsYouLedger({
      hold,
      persistence: createInboxStoreHoldPersistence(stores.inbox),
      hostId: 'local'
    })
    const pullRequest = (kind: 'pr-merged' | 'pr-ready', title: string): InboxItemInput => ({
      kind,
      source: { kind: 'pull-request', id: '41', repoId: 'repo-pando', worktreeId },
      originalText: `${title}: Remove says how much space it freed`,
      floor: null,
      blocked: false,
      informational: true,
      holdKey: holdKeyOf({
        kind,
        repoKey: 'repo-pando',
        branch: 'wrk4-20-remove-says-space-freed',
        prNumber: 41
      }),
      directNotice: null,
      title
    })
    try {
      ledger.record(pullRequest('pr-merged', '#41 was merged'))
      expect(ledger.snapshot().map((item) => item.kind)).toEqual(['pr-merged'])
      expect(stores.inbox.listByState(['direct']).map((item) => item.kind)).toEqual(['pr-merged'])
      expect(hold.holdsWorktree(worktreeId)).toBe(true)
      expect(hold.holdsWorktree(worktreeId, true)).toBe(false)

      ledger.record(pullRequest('pr-ready', 'Checks passed on #41'))
      expect(hold.holdsWorktree(worktreeId, true)).toBe(true)
    } finally {
      ledger.dispose()
      hold.dispose()
      stores.database.close()
    }
  })

  it('keeps a merged worktree while its merge notice is still on its way to the avatar', () => {
    const { hold, stores } = desktopHold()
    const worktreeId = PANDO_WRK4_20
    const ledger = new NeedsYouLedger({
      hold,
      persistence: createInboxStoreHoldPersistence(stores.inbox),
      hostId: 'local'
    })
    try {
      ledger.record({
        kind: 'pr-merged',
        source: { kind: 'pull-request', id: '41', repoId: 'repo-pando', worktreeId },
        originalText: '#41 was merged: Remove says how much space it freed',
        floor: null,
        blocked: false,
        informational: true,
        holdKey: 'pr-merged:repo-pando:41',
        directNotice: null,
        title: '#41 was merged'
      })
      const [direct] = stores.inbox.listByState(['direct'])
      // a merge notice only reaches 'batched' through the hold's release; saved here to pin that state
      stores.inbox.save({ ...direct, state: 'batched' })
      expect(hold.holdsWorktree(worktreeId, true)).toBe(true)
    } finally {
      ledger.dispose()
      hold.dispose()
      stores.database.close()
    }
  })

  it('records an offer as direct while no lease is live, so the caller notifies as today', () => {
    const { hold, stores, dispatched } = desktopHold()

    expect(hold.offer(input())).toBe('direct')

    expect(only(stores.inbox.listByState(['direct']))).toMatchObject({ holdKey: 'ask:local:ask_1' })
    expect(hold.isHeld('ask:local:ask_1')).toBe(false)
    expect(dispatched).toEqual([])
  })

  it('records informational items without holding them, even with a live lease', () => {
    const { hold, stores } = desktopHold()
    hold.setPresence(lease())

    const outcome = hold.offer(
      input({
        kind: 'failed',
        informational: true,
        holdKey: 'session:s1:t1',
        directNotice: null
      })
    )

    expect(outcome).toBe('direct')
    expect(only(stores.inbox.listByState(['direct']))).toMatchObject({ informational: true })
  })

  it('holds with a live lease and delivers at the deadline, saying the avatar did not get to it (SC-17)', async () => {
    const { hold, stores, dispatched } = desktopHold()
    hold.setPresence(lease(AVATAR_DELIVERY_DEADLINE_MS * 2))

    expect(hold.offer(input())).toBe('held')
    expect(hold.isHeld('ask:local:ask_1')).toBe(true)

    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS - 1)
    expect(dispatched).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    const [notice] = dispatched
    expect(notice).toMatchObject({ notificationId: 'ask-pending-ask_1' })
    expect(notice.holdKey).toBeUndefined()
    expect(notice.body).toContain("The avatar didn't get to this.")
    expect(only(stores.inbox.listByState(['delivered-direct'])).holdKey).toBe('ask:local:ask_1')
    expect(hold.isHeld('ask:local:ask_1')).toBe(false)
  })

  // the renderer's pending-ask escalation only knows the ask id, so its key must find these holds
  it('answers held for an ask whose worker escalation or liaison decision the avatar holds', () => {
    const stores = createAvatarStores(new AvatarDatabase(':memory:'))
    const receipts = createDeliveryStoreReceipts(stores.deliveries)
    const delivery = createAvatarDirectDelivery({ channels: fakeChannels().channels, receipts })
    const hold = new AvatarHold({
      hostId: 'local',
      persistence: createInboxStoreHoldPersistence(stores.inbox),
      deliver: (item, reason) => delivery.deliverHeldItemDirect(item, reason),
      hasReceipt: (itemId) => receipts.has(itemId),
      decisionHoldKeysForAsk: (askId) => (askId === 'ask_dec' ? ['wsdec:ws_1:dec_1'] : []),
      warn: () => {}
    })
    hold.start()
    hold.setPresence(lease())
    hold.offer(input({ holdKey: 'wsesc:ask_esc' }))
    hold.offer(input({ holdKey: 'wsdec:ws_1:dec_1' }))

    expect(hold.isHeld('ask:local:ask_esc')).toBe(true)
    expect(hold.isHeld('ask:local:ask_dec')).toBe(true)
    expect(hold.isHeld('ask:local:ask_other')).toBe(false)
    hold.dispose()
  })

  it('delivers a blocked item at the shorter deadline, and a held automation failure at its own', async () => {
    const { hold, dispatched } = desktopHold()
    hold.setPresence(lease(AVATAR_DELIVERY_DEADLINE_MS * 2))
    hold.offer(input({ blocked: true }))
    hold.offer(
      input({
        kind: 'failed',
        holdKey: 'automation:run_9',
        directNotice: {
          channel: 'delivery-service',
          request: {
            source: 'avatar',
            title: 'An automation failed',
            body: 'nightly-sync',
            notificationId: 'avatar:item:auto'
          }
        }
      })
    )

    await vi.advanceTimersByTimeAsync(AVATAR_BLOCKED_DEADLINE_MS)
    expect(dispatched.map((request) => request.notificationId)).toEqual(['ask-pending-ask_1'])

    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS - AVATAR_BLOCKED_DEADLINE_MS)
    expect(dispatched.map((request) => request.notificationId)).toEqual([
      'ask-pending-ask_1',
      'avatar:item:auto'
    ])
  })

  it('delivers every held item at once when the lease expires (SC-11)', async () => {
    const { hold, stores, dispatched, native } = desktopHold()
    hold.setPresence(lease())
    hold.offer(input())
    hold.offer(
      input({
        kind: 'loop-needs-you',
        holdKey: 'loop:loop_1:needs-you',
        directNotice: {
          channel: 'native',
          request: {
            title: 'Loop needs you',
            body: 'docs-sweep',
            notificationId: 'loop:loop_1:needs-you'
          }
        }
      })
    )

    await vi.advanceTimersByTimeAsync(AVATAR_PRESENCE_TTL_MS)

    expect(dispatched).toHaveLength(1)
    expect(native).toEqual([expect.objectContaining({ body: 'docs-sweep' })])
    expect(native[0].body).not.toContain("didn't get to this")
    expect(stores.inbox.listByState(['delivered-direct'])).toHaveLength(2)
    expect(hold.heldCount()).toBe(0)
  })

  it('delivers held items when presence is released, and never twice once receipted', async () => {
    const { hold, dispatched } = desktopHold()
    hold.setPresence(lease())
    hold.offer(input())

    hold.setPresence(null)
    await vi.advanceTimersByTimeAsync(0)
    hold.setPresence(null)
    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS)

    expect(dispatched).toHaveLength(1)
  })

  it('releases held items to the avatar so their deadline stops, and resolves any open item', async () => {
    const { hold, stores, dispatched } = desktopHold()
    hold.setPresence(lease(AVATAR_DELIVERY_DEADLINE_MS * 2))
    hold.offer(input())
    hold.offer(input({ holdKey: 'ask:local:ask_2' }))
    const [first, second] = stores.inbox.listByState(['held'])

    const released = await hold.release([first.id, 'itm_unknown'], 'delivered')
    hold.resolveHoldKey('ask:local:ask_2')
    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS)

    expect(released.items).toEqual([
      { itemId: first.id, state: 'batched' },
      { itemId: 'itm_unknown', state: null }
    ])
    expect(stores.inbox.get(second.id)?.state).toBe('resolved')
    expect(dispatched).toEqual([])
  })

  describe('items built by the real offer sites', () => {
    const WATCHER = { watcherId: 'w1', entryId: 'esc1', repoId: 'repo1', worktreeId: 'wt1' }
    const loopNotice = {
      source: 'agent-task-complete',
      notificationId: 'loop:loop_1:needs-you',
      worktreeId: 'wt1',
      worktreeLabel: 'docs-sweep',
      isActiveWorktree: false
    } as const

    it('notifies a held loop item natively at its deadline, with its title, id and worktree', async () => {
      const { hold, stores, native } = desktopHold()
      hold.setPresence(lease(AVATAR_DELIVERY_DEADLINE_MS * 2))
      hold.offer(
        loopOfferInput(
          { id: 'loop_1', worktreeId: 'wt1' },
          'needs-you',
          { title: 'Loop needs you', body: 'docs-sweep stopped' },
          loopNotice
        )
      )

      await vi.advanceTimersByTimeAsync(AVATAR_BLOCKED_DEADLINE_MS)

      expect(native).toEqual([
        expect.objectContaining({
          title: 'Loop needs you',
          notificationId: 'loop:loop_1:needs-you',
          worktreeId: 'wt1',
          worktreeLabel: 'docs-sweep'
        })
      ])
      expect(native[0].body).toContain("The avatar didn't get to this.")
      const item = only(stores.inbox.listByState(['delivered-direct']))
      expect(stores.deliveries.receipt(item.id)).toMatchObject({
        channel: 'native',
        notificationId: 'loop:loop_1:needs-you'
      })
    })

    it('notifies a held Heimdall approval natively when the lease ends', async () => {
      const { hold, native } = desktopHold()
      hold.setPresence(lease())
      hold.offer(
        heimdallApprovalOfferInput(
          WATCHER,
          { title: 'Watcher approval requested', body: 'push is waiting for approval' },
          {
            source: 'agent-task-complete',
            notificationId: 'heimdall:approval:w1:push',
            worktreeId: 'wt1',
            isActiveWorktree: false
          }
        )
      )

      await vi.advanceTimersByTimeAsync(AVATAR_PRESENCE_TTL_MS)

      expect(native).toEqual([
        expect.objectContaining({
          title: 'Watcher approval requested',
          body: 'push is waiting for approval',
          notificationId: 'heimdall:approval:w1:push'
        })
      ])
    })

    it('notifies a held watcher owner escalation at its deadline, under its item id', async () => {
      const { hold, stores, dispatched } = desktopHold()
      hold.setPresence(lease(AVATAR_DELIVERY_DEADLINE_MS * 2))
      hold.offer(heimdallEscalationOfferInput(WATCHER, 'The owner gave the deviation up'))
      const [item] = stores.inbox.listByState(['held'])

      await vi.advanceTimersByTimeAsync(AVATAR_BLOCKED_DEADLINE_MS - 1)
      expect(dispatched).toEqual([])
      await vi.advanceTimersByTimeAsync(1)

      expect(dispatched).toEqual([
        expect.objectContaining({
          title: 'A watcher needs you',
          notificationId: `avatar:item:${item.id}`
        })
      ])
    })

    it('writes no receipt while the native channel cannot notify, and retries until it can', async () => {
      const { hold, stores, native, setNativeReady } = desktopHold(false)
      hold.setPresence(lease())
      hold.offer(
        loopOfferInput(
          { id: 'loop_1', worktreeId: 'wt1' },
          'needs-you',
          { title: 'Loop needs you', body: 'docs-sweep stopped' },
          loopNotice
        )
      )

      await vi.advanceTimersByTimeAsync(AVATAR_PRESENCE_TTL_MS)

      const item = only(stores.inbox.listByState(['delivered-direct']))
      expect(native).toEqual([])
      expect(stores.deliveries.receipt(item.id)).toBeNull()

      setNativeReady(true)
      // the hold's retry interval
      await vi.advanceTimersByTimeAsync(30_000)

      expect(native).toEqual([expect.objectContaining({ title: 'Loop needs you' })])
      expect(stores.deliveries.receipt(item.id)).not.toBeNull()
    })
  })

  describe('restart', () => {
    let directory: string

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'avatar-hold-'))
    })
    afterEach(() => {
      rmSync(directory, { recursive: true, force: true })
    })

    it('replays each persisted DirectNotice once the lease is gone, a liaison decision included', async () => {
      const before = new AvatarHeldItemsFile(() => directory)
      const first = buildHold(before, before)
      first.hold.start()
      first.hold.setPresence(lease())
      first.hold.offer(input())
      first.hold.offer(
        input({
          kind: 'workstream-decision',
          holdKey: 'wsdec:ws1:dec_1',
          directNotice: {
            channel: 'workstream-decision',
            request: { workstreamId: 'ws1', decisionId: 'dec_1' }
          }
        })
      )
      first.hold.dispose()

      await vi.advanceTimersByTimeAsync(AVATAR_PRESENCE_TTL_MS)
      const after = new AvatarHeldItemsFile(() => directory)
      const second = buildHold(after, after)
      second.hold.start()
      await vi.advanceTimersByTimeAsync(0)

      expect(second.dispatched.map((request) => request.notificationId)).toEqual([
        'ask-pending-ask_1'
      ])
      expect(second.decisions).toEqual(['ws1/dec_1'])
      expect(after.listByState(['held'])).toEqual([])
    })

    it('keeps holding across a restart inside the lease, and still delivers at the deadline', async () => {
      const before = new AvatarHeldItemsFile(() => directory)
      const first = buildHold(before, before)
      first.hold.start()
      first.hold.setPresence(lease(AVATAR_DELIVERY_DEADLINE_MS * 2))
      first.hold.offer(input())
      first.hold.dispose()

      const after = new AvatarHeldItemsFile(() => directory)
      const second = buildHold(after, after)
      second.hold.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(second.dispatched).toEqual([])
      expect(second.hold.isHeld('ask:local:ask_1')).toBe(true)

      await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS)
      expect(second.dispatched).toHaveLength(1)
    })
  })
})

describe('avatarInbox.* callers', () => {
  const PAIRED_DESKTOP: RpcDispatchStreamingOptions = {
    clientKind: 'runtime',
    connectionId: 'conn-1',
    caller: { kind: 'paired-device', deviceId: 'desktop-device' }
  }

  function inboxRuntime() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: avatarInbox.* reads only its own binding off the runtime and admission reads getRuntimeId.
    const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
    const stores = createAvatarStores(new AvatarDatabase(':memory:'))
    const { hold } = buildHold(
      createInboxStoreHoldPersistence(stores.inbox),
      createDeliveryStoreReceipts(stores.deliveries)
    )
    bindAvatarInbox(runtime, { hold, feed: new AvatarHoldFeed(hold) })
    const paired = new RpcDispatcher({
      runtime,
      methods: AVATAR_INBOX_METHODS,
      callerScope: { kind: 'runtime-paired', grants: [] }
    })
    const local = new RpcDispatcher({ runtime, methods: AVATAR_INBOX_METHODS })
    return { hold, paired, local }
  }

  const presence = (ttlMs: number) => ({
    id: 'rpc_1',
    authToken: 'token',
    method: 'avatarInbox.presence',
    params: { avatarHostId: 'desktop-runtime', ttlMs }
  })

  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('accepts a paired desktop and clamps its TTL to the presence maximum', async () => {
    const { hold, paired } = inboxRuntime()

    const response = await paired.dispatch(presence(10 * 60_000), PAIRED_DESKTOP)

    expect(response).toMatchObject({ ok: true, result: { held: 0 } })
    expect(hold.liveLease()?.expiresAt).toBe(START + AVATAR_PRESENCE_TTL_MS)
  })

  it('refuses phones and local callers, and leaves the lease unset', async () => {
    const { hold, local } = inboxRuntime()
    const refused = {
      ok: false,
      error: { code: 'unauthorized', data: { reason: 'caller_not_allowed' } }
    }

    const fromPhone = await local.dispatch(presence(60_000), {
      clientKind: 'mobile',
      connectionId: 'conn-2',
      caller: { kind: 'paired-device', deviceId: 'phone-device' }
    })
    const fromLocalCli = await local.dispatch(presence(60_000), { caller: { kind: 'local-cli' } })

    expect(fromPhone).toMatchObject(refused)
    expect(fromLocalCli).toMatchObject(refused)
    expect(hold.liveLease()).toBeNull()
  })

  const release = (itemId: string) => ({
    id: 'rpc_2',
    authToken: 'token',
    method: 'avatarInbox.release',
    params: { itemIds: [itemId], outcome: 'delivered' }
  })

  // the transport stamps deviceId from the device token; avatarHostId in params is only a label
  const OTHER_PAIRED_CLIENT: RpcDispatchStreamingOptions = {
    clientKind: 'runtime',
    connectionId: 'conn-3',
    caller: { kind: 'paired-device', deviceId: 'other-device' }
  }

  it('releases only its own items for the avatar host holding the lease', async () => {
    const { hold, paired } = inboxRuntime()
    await paired.dispatch(presence(60_000), PAIRED_DESKTOP)
    hold.offer(input())
    const [held] = hold.items(['held'])

    const response = await paired.dispatch(release(held.id), PAIRED_DESKTOP)

    expect(response).toMatchObject({
      ok: true,
      result: { items: [{ itemId: held.id, state: 'batched' }] }
    })
  })

  it("refuses another paired client's release, renewal or end of the lease, even naming the same avatarHostId", async () => {
    const { hold, paired } = inboxRuntime()
    await paired.dispatch(presence(60_000), PAIRED_DESKTOP)
    hold.offer(input())
    const [held] = hold.items(['held'])
    const refused = {
      ok: false,
      error: { code: 'unauthorized', data: { reason: 'caller_not_allowed' } }
    }

    expect(await paired.dispatch(release(held.id), OTHER_PAIRED_CLIENT)).toMatchObject(refused)
    expect(await paired.dispatch(presence(0), OTHER_PAIRED_CLIENT)).toMatchObject(refused)
    expect(await paired.dispatch(presence(120_000), OTHER_PAIRED_CLIENT)).toMatchObject(refused)

    expect(hold.items(['held']).map((item) => item.id)).toEqual([held.id])
    expect(hold.liveLease()).toMatchObject({
      holderDeviceId: 'desktop-device',
      expiresAt: START + 60_000
    })
  })

  it('refuses a release with no live lease, and lets any paired client take a lapsed lease', async () => {
    const { hold, paired } = inboxRuntime()
    await paired.dispatch(presence(60_000), PAIRED_DESKTOP)
    hold.offer(input())
    vi.advanceTimersByTime(60_000)
    const [direct] = hold.items(['delivered-direct'])

    expect(await paired.dispatch(release(direct.id), PAIRED_DESKTOP)).toMatchObject({ ok: false })
    expect(await paired.dispatch(presence(60_000), OTHER_PAIRED_CLIENT)).toMatchObject({
      ok: true
    })
    expect(hold.liveLease()?.holderDeviceId).toBe('other-device')
  })
})
