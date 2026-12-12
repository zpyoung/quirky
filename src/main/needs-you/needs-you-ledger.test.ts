import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY } from '../../shared/avatar/avatar-capability'
import {
  AVATAR_DELIVERY_DEADLINE_MS,
  AVATAR_RESOLVED_ITEM_RETENTION_MS,
  type InboxItemInput
} from '../../shared/avatar/avatar-types'
import type { AvatarInboxSubscribeEvent } from '../../shared/rpc-contract/avatar-params'
import {
  countNeedsYou,
  worktreeKeysWaiting,
  type NeedsYouItem,
  type NeedsYouStreamFrame
} from '../../shared/needs-you/needs-you-types'
import { AvatarDatabase } from '../avatar/avatar-database'
import { inboxItem } from '../avatar/avatar-gate.test-fixture'
import { AvatarHold } from '../avatar/avatar-hold'
import { AvatarHoldFeed } from '../avatar/avatar-hold-feed'
import { createInboxStoreHoldPersistence } from '../avatar/avatar-hold-persistence'
import { readAvatarState } from '../avatar/avatar-inbox'
import { offerToAvatar, resolveAvatarItem } from '../avatar/avatar-offer'
import { emptyAvatarSessionState } from '../avatar/avatar-runtime-ports'
import { createAvatarStores } from '../avatar/avatar-stores'
import { botOrphanInput } from '../bots/bot-orphan'
import { NeedsYouFeed } from './needs-you-feed'
import { NeedsYouLedger, setNeedsYouLedger } from './needs-you-ledger'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { AVATAR_INBOX_METHODS, bindAvatarInbox } from '../runtime/rpc/methods/avatar-inbox'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

const START = Date.UTC(2026, 11, 7, 9, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000

function permission(overrides: Partial<InboxItemInput> = {}): InboxItemInput {
  return {
    kind: 'permission',
    source: { kind: 'permission', id: 'pane-1', worktreeId: 'wt_invoice' },
    originalText: 'Run rm -rf dist && pnpm build',
    floor: null,
    blocked: true,
    informational: false,
    holdKey: 'perm:tab_1:leaf_1:100',
    directNotice: null,
    ...overrides
  }
}

function loopCap(overrides: Partial<InboxItemInput> = {}): InboxItemInput {
  return {
    kind: 'loop-cap',
    source: { kind: 'loop', id: 'loop_1' },
    originalText: 'Raise the docs-sweep cap to 30?',
    floor: null,
    blocked: false,
    informational: false,
    holdKey: 'loop:loop_1:cap-iterations',
    directNotice: { channel: 'native', request: null },
    ...overrides
  }
}

function ciFailing(overrides: Partial<InboxItemInput> = {}): InboxItemInput {
  return {
    kind: 'ci-failing',
    source: { kind: 'ci', id: 'pr-812', worktreeId: 'wt_picker' },
    originalText: 'Checks are failing on PR #812',
    floor: null,
    blocked: false,
    informational: true,
    holdKey: 'ci:repo_1::feature%2Fpicker:812',
    directNotice: null,
    ...overrides
  }
}

function ledgerHost() {
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const persistence = createInboxStoreHoldPersistence(stores.inbox)
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: async () => true,
    hasReceipt: () => false,
    warn: () => {}
  })
  hold.start()
  const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local' })
  const heard: NeedsYouItem[] = []
  ledger.onChange((item) => heard.push(item))
  const holdFor = (ttlMs = 60_000) =>
    hold.setPresence({ avatarHostId: 'desktop', expiresAt: Date.now() + ttlMs })
  return { stores, hold, ledger, heard, holdFor }
}

describe('NeedsYouLedger', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    setNeedsYouLedger(null)
    vi.useRealTimers()
  })

  it('records a kind the avatar never sees as direct even while the avatar holds', () => {
    const { ledger, holdFor, stores } = ledgerHost()
    holdFor()

    expect(ledger.record(permission())).toBe('direct')

    const [item] = ledger.snapshot()
    expect(item).toMatchObject({ kind: 'permission', state: 'direct', group: 'blocking' })
    expect(countNeedsYou(ledger.snapshot())).toBe(1)
    expect(worktreeKeysWaiting(ledger.snapshot())).toEqual(new Set(['wt_invoice']))
    expect(stores.inbox.listByState(['direct'])).toHaveLength(1)
  })

  it('updates an open item under the same key in place instead of adding a second', () => {
    const { ledger, heard } = ledgerHost()
    ledger.record(ciFailing())
    const [first] = ledger.snapshot()
    vi.advanceTimersByTime(60_000)

    ledger.record(
      ciFailing({ originalText: 'Checks are still failing on PR #812', title: 'CI red' })
    )

    const items = ledger.snapshot()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: first?.id,
      originalText: 'Checks are still failing on PR #812',
      title: 'CI red'
    })
    expect(items[0]?.updatedAt).toBeGreaterThan(first?.updatedAt ?? 0)
    expect(heard).toHaveLength(2)
  })

  it('shows an item the avatar holds without counting it, and counts it once passed or past its deadline (SC-7)', () => {
    const { ledger, hold, holdFor } = ledgerHost()
    holdFor()

    expect(ledger.record(loopCap())).toBe('held')
    expect(ledger.snapshot()).toMatchObject([{ state: 'held', counted: false }])
    expect(countNeedsYou(ledger.snapshot())).toBe(0)

    hold.setPresence(null)

    expect(ledger.snapshot()).toMatchObject([{ state: 'delivered-direct', counted: true }])
    expect(countNeedsYou(ledger.snapshot())).toBe(1)
  })

  it('keeps the first resolution when the wait ends again, and ignores keys that are gone', () => {
    const { ledger } = ledgerHost()
    ledger.record(permission())

    ledger.resolve('perm:tab_1:leaf_1:100', { by: 'you', surface: 'terminal', at: START })
    ledger.resolve('perm:tab_1:leaf_1:100', { by: 'source', reason: 'withdrawn', at: START + 1 })
    ledger.resolve('perm:unknown:1')

    expect(ledger.snapshot()).toEqual([])
    expect(ledger.recent(Date.now())).toMatchObject([
      { state: 'resolved', resolution: { by: 'you', surface: 'terminal' } }
    ])
  })

  it('lets only the first answer take an item, and the source cannot overwrite who answered (SC-12)', () => {
    const { ledger } = ledgerHost()
    ledger.record(
      loopCap({ kind: 'workstream-decision', holdKey: 'wsdec:ws_1:dec_1', informational: false })
    )
    const [item] = ledger.snapshot()
    const phone = {
      by: 'you',
      surface: 'phone',
      answerLabel: 'Wait for migration',
      at: START
    } as const
    const desktop = {
      by: 'you',
      surface: 'desktop',
      answerLabel: 'Deploy now',
      at: START + 5
    } as const

    expect(ledger.claim(item?.id ?? '', phone).status).toBe('claimed')
    const late = ledger.claim(item?.id ?? '', desktop)
    ledger.resolve('wsdec:ws_1:dec_1', { by: 'source', at: START + 10 })

    expect(late).toMatchObject({
      status: 'resolved',
      item: { resolution: { surface: 'phone', answerLabel: 'Wait for migration' } }
    })
    expect(ledger.recent(Date.now())).toMatchObject([
      { state: 'resolved', resolution: { by: 'you', surface: 'phone' } }
    ])
  })

  it('gives a claim back when its action failed, so the item can be answered again', () => {
    const { ledger } = ledgerHost()
    ledger.record(permission({ kind: 'approval', holdKey: 'approval:local:ask_1' }))
    const [item] = ledger.snapshot()
    const first = { by: 'you', surface: 'desktop', at: START } as const

    ledger.claim(item?.id ?? '', first)
    ledger.unclaim(item?.id ?? '', first)

    expect(
      ledger.claim(item?.id ?? '', { by: 'you', surface: 'phone', at: START + 1 }).status
    ).toBe('claimed')
  })

  it('gives a claim back after the hold delivered the claimed item while its action ran', () => {
    const { ledger, holdFor, stores } = ledgerHost()
    holdFor()
    ledger.record(loopCap())
    const [item] = ledger.snapshot()
    const first = { by: 'you', surface: 'desktop', at: START } as const

    ledger.claim(item?.id ?? '', first)
    vi.advanceTimersByTime(AVATAR_DELIVERY_DEADLINE_MS + 1)
    expect(stores.inbox.get(item?.id ?? '')).toMatchObject({ state: 'delivered-direct' })
    ledger.unclaim(item?.id ?? '', first)

    expect(stores.inbox.get(item?.id ?? '')?.resolution ?? null).toBeNull()
    expect(
      ledger.claim(item?.id ?? '', { by: 'you', surface: 'phone', at: START + 1 }).status
    ).toBe('claimed')
  })

  it('clears updates, named or all, and never a blocking item', () => {
    const { ledger } = ledgerHost()
    ledger.record(permission())
    ledger.record(ciFailing())
    ledger.record(ciFailing({ holdKey: 'ci:repo_1::main:900' }))
    const blocking = ledger.snapshot().find((item) => item.group === 'blocking')
    const named = ledger.snapshot().find((item) => item.group === 'update')

    expect(
      ledger.clearUpdates({ itemIds: [blocking?.id ?? '', named?.id ?? ''] }, 'you', 'phone')
    ).toBe(1)
    expect(ledger.clearUpdates({ all: true }, 'you', 'desktop')).toBe(1)

    expect(ledger.snapshot()).toMatchObject([{ kind: 'permission' }])
    expect(ledger.recent(Date.now())).toHaveLength(2)
    expect(ledger.recent(Date.now())[0]).toMatchObject({
      resolution: { by: 'you', reason: 'cleared' }
    })
  })

  it("records a deleted bot's running worker as an update you can dismiss", () => {
    const { ledger } = ledgerHost()
    const input = botOrphanInput(
      { id: 'bot_shepherd', name: 'Shepherd' },
      { kind: 'loop', id: 'loop_fix', hostId: 'local', repoId: null }
    )
    ledger.record(input)
    ledger.record(input)

    const [row] = ledger.snapshot()
    expect(ledger.snapshot()).toHaveLength(1)
    expect(row).toMatchObject({
      group: 'update',
      holdKey: 'bot-orphan:bot_shepherd:loop:local:loop_fix'
    })
    expect(ledger.clearUpdates({ itemIds: [row?.id ?? ''] }, 'you', 'desktop')).toBe(1)
    expect(ledger.snapshot()).toEqual([])
  })

  it('keeps ended items for seven days, newest first, with the avatar and rule that settled one', () => {
    const { ledger, stores } = ledgerHost()
    ledger.record(permission())
    ledger.resolve('perm:tab_1:leaf_1:100', { by: 'source', reason: 'withdrawn', at: START })
    stores.inbox.save(
      inboxItem({
        kind: 'loop-cap',
        holdKey: 'loop:loop_2:cap-iterations',
        state: 'settled',
        settledBy: { ruleId: 'arule_raise', actions: ['loops:resume'] },
        updatedAt: START + 1000
      })
    )

    expect(ledger.recent(START + 1000).map((item) => item.holdKey)).toEqual([
      'loop:loop_2:cap-iterations',
      'perm:tab_1:leaf_1:100'
    ])
    expect(ledger.recent(START + 1000)[0]).toMatchObject({
      resolution: { by: 'rule', ruleId: 'arule_raise' }
    })
    expect(ledger.recent(START + AVATAR_RESOLVED_ITEM_RETENTION_MS + 1)).toHaveLength(1)
    expect(ledger.recent(START + 8 * DAY_MS)).toEqual([])
  })

  it('answers offerToAvatar and resolveAvatarItem for every kind once it is the host ledger', () => {
    const { ledger, holdFor } = ledgerHost()
    setNeedsYouLedger(ledger)
    holdFor()

    expect(offerToAvatar(loopCap())).toBe('held')
    expect(offerToAvatar(permission())).toBe('direct')
    resolveAvatarItem('loop:loop_1:cap-iterations')
    resolveAvatarItem('perm:tab_1:leaf_1:100')

    expect(ledger.snapshot()).toEqual([])
    expect(ledger.recent(Date.now())).toHaveLength(2)
  })

  it('includes kinds only Needs you records in the avatar state, with the shared count', () => {
    const { ledger, stores } = ledgerHost()
    ledger.record(permission())
    ledger.record(loopCap({ holdKey: 'loop:loop_9:cap-iterations' }))

    const state = readAvatarState(emptyAvatarSessionState(START), stores.inbox)

    expect(state.items.map((item) => item.kind)).toEqual(['permission', 'loop-cap'])
    expect(state.items.map((item) => item.id)).toEqual(ledger.snapshot().map((item) => item.id))
    expect(state.needsYou).toBe(2)
  })

  it('streams direct records and their first resolution through the paired feed, once each', () => {
    const { ledger, hold } = ledgerHost()
    const feed = new AvatarHoldFeed(hold, {
      onLedgerChange: (listener) => ledger.onChange(listener)
    })
    const events: AvatarInboxSubscribeEvent[] = []
    const stop = feed.subscribe(undefined, (event) => events.push(event))

    ledger.record(permission())
    ledger.record(loopCap())
    const permissionId = ledger.snapshot().find((item) => item.kind === 'permission')?.id
    ledger.resolve('perm:tab_1:leaf_1:100', { by: 'you', surface: 'desktop', at: START })
    ledger.resolve('perm:tab_1:leaf_1:100', { by: 'source', at: START + 1 })
    ledger.resolve('loop:loop_1:cap-iterations', { by: 'source', at: START + 2 })

    const items = events.flatMap((event) => (event.kind === 'item' ? [event.item] : []))
    expect(items.map((item) => [item.kind, item.state])).toEqual([
      ['permission', 'direct'],
      ['loop-cap', 'direct'],
      ['permission', 'resolved'],
      ['loop-cap', 'resolved']
    ])
    expect(items[0]).toMatchObject({ id: permissionId, hostId: 'local' })
    expect(items[2]?.resolution).toMatchObject({ by: 'you', surface: 'desktop' })
    expect(items[0]).not.toHaveProperty('counted')

    const last = events.at(-1)
    if (last?.kind !== 'item') {
      throw new Error('no item event')
    }
    stop()
    ledger.record(ciFailing())
    ledger.resolve('ci:repo_1::feature%2Fpicker:812', {
      by: 'you',
      surface: 'phone',
      at: START + 3
    })
    const resumed: AvatarInboxSubscribeEvent[] = []
    const stopResumed = feed.subscribe(last.cursor, (event) => resumed.push(event))
    expect(
      resumed.flatMap((event) =>
        event.kind === 'item' ? [[event.item.kind, event.item.state]] : []
      )
    ).toEqual([['ci-failing', 'resolved']])
    stopResumed()
    feed.dispose()
  })
})

describe('NeedsYouFeed', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function collect(feed: NeedsYouFeed, after?: string) {
    const frames: NeedsYouStreamFrame[] = []
    const stop = feed.subscribe(after, (frame) => frames.push(frame))
    return { frames, stop }
  }

  it('replays the open items then streams changes, and resumes from a cursor', () => {
    const { ledger } = ledgerHost()
    const feed = new NeedsYouFeed(ledger)
    ledger.record(permission())

    const first = collect(feed)
    ledger.record(ciFailing())
    const heardLive = first.frames.map((frame) => frame.type)
    const ready = first.frames.find((frame) => frame.type === 'ready')
    ledger.record(ciFailing({ holdKey: 'ci:repo_1::main:900' }))
    const resumed = collect(feed, ready?.type === 'ready' ? ready.cursor : undefined)

    expect(heardLive).toEqual(['item', 'ready', 'item'])
    expect(resumed.frames.map((frame) => frame.type)).toEqual(['item', 'item', 'ready'])
  })

  it('drops open and recent purged cards and makes an existing cursor refetch', () => {
    const { hold, ledger } = ledgerHost()
    const feed = new NeedsYouFeed(ledger)
    const removed = 'chat:target:pending'
    const ended = 'chat:target:ended'
    const remaining = 'chat:target-other:pending'
    for (const holdKey of [removed, ended, remaining]) {
      ledger.record(permission({ holdKey }))
    }
    ledger.resolve(ended)
    const live = collect(feed)
    const ready = live.frames.find((frame) => frame.type === 'ready')

    hold.purgeItems((item) => item.holdKey === removed || item.holdKey === ended)

    expect(live.frames.at(-1)).toEqual({ type: 'gap' })
    expect(collect(feed, ready?.cursor).frames).toEqual([{ type: 'gap' }])
    expect(ledger.recent(Date.now())).toEqual([])
    expect(ledger.snapshot().map((item) => item.holdKey)).toEqual([remaining])
  })

  it('answers a cursor it cannot resume with gap alone, so the client refetches', () => {
    const { ledger } = ledgerHost()
    const feed = new NeedsYouFeed(ledger)

    const stale = collect(feed, 'other-run:4')

    expect(stale.frames).toEqual([{ type: 'gap' }])
    expect(stale.stop).toBeNull()
  })
})

describe('avatarInbox.subscribe direct-items visibility', () => {
  afterEach(() => {
    setNeedsYouLedger(null)
  })

  function pairedHost() {
    const { ledger, hold } = ledgerHost()
    const feed = new AvatarHoldFeed(hold, {
      onLedgerChange: (listener) => ledger.onChange(listener)
    })
    const cleanups = new Map<string, () => void>()
    const runtime = {
      getRuntimeId: () => 'runtime-test',
      registerSubscriptionCleanup: (id: string, cleanup: () => void) => {
        cleanups.set(id, cleanup)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission and avatarInbox.* read only these members.
    } as unknown as QuirkyRuntimeService
    bindAvatarInbox(runtime, { hold, feed })
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: AVATAR_INBOX_METHODS,
      callerScope: { kind: 'runtime-paired', grants: [] }
    })
    return { ledger, feed, cleanups, dispatcher }
  }

  async function collectPaired(
    host: {
      dispatcher: RpcDispatcher
      cleanups: Map<string, () => void>
      feed: AvatarHoldFeed
    },
    clientCapabilities: readonly string[]
  ) {
    const replies: string[] = []
    const dispatch = host.dispatcher.dispatchStreaming(
      { id: 'rpc_1', authToken: 'token', method: 'avatarInbox.subscribe', params: {} },
      (reply) => replies.push(reply),
      {
        clientKind: 'runtime',
        connectionId: 'conn-1',
        caller: { kind: 'paired-device', deviceId: 'desktop-device' },
        clientCapabilities
      }
    )
    await vi.waitFor(() =>
      expect(replies.some((reply) => JSON.parse(reply).result?.kind === 'ready')).toBe(true)
    )
    const events = (): AvatarInboxSubscribeEvent[] =>
      replies.flatMap((reply) => {
        const frame = JSON.parse(reply)
        return frame.result === undefined ? [] : [frame.result]
      })
    const stop = async () => {
      for (const cleanup of host.cleanups.values()) {
        cleanup()
      }
      await dispatch
      host.feed.dispose()
    }
    return { events, replies, stop }
  }

  it('keeps direct kinds from a legacy paired client, and streams avatar-kind resolutions', async () => {
    const host = pairedHost()
    host.ledger.record(permission())
    host.ledger.record(loopCap())
    const loopCapId = host.ledger.snapshot().find((item) => item.kind === 'loop-cap')?.id
    const legacy = await collectPaired(host, [])

    const snapshot = legacy.events().flatMap((event) => (event.kind === 'item' ? [event.item] : []))
    expect(snapshot.map((item) => [item.kind, item.id])).toEqual([['loop-cap', loopCapId]])

    const replyCount = legacy.replies.length
    host.ledger.resolve('perm:tab_1:leaf_1:100', { by: 'you', surface: 'desktop', at: START })
    expect(legacy.replies).toHaveLength(replyCount)

    host.ledger.resolve('loop:loop_1:cap-iterations', { by: 'source', at: START + 1 })
    const items = legacy.events().flatMap((event) => (event.kind === 'item' ? [event.item] : []))
    expect(items.map((item) => [item.kind, item.state])).toEqual([
      ['loop-cap', 'direct'],
      ['loop-cap', 'resolved']
    ])
    await legacy.stop()
  })

  it('streams direct records and their first resolution to a client that negotiated support', async () => {
    const host = pairedHost()
    host.ledger.record(permission())
    host.ledger.record(loopCap())
    const ids = host.ledger.snapshot().map((item) => item.id)
    const capable = await collectPaired(host, [AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY])

    const snapshot = capable
      .events()
      .flatMap((event) => (event.kind === 'item' ? [event.item] : []))
    expect(snapshot.map((item) => [item.kind, item.id, item.hostId])).toEqual([
      ['permission', ids[0], 'local'],
      ['loop-cap', ids[1], 'local']
    ])
    expect(snapshot[0]).not.toHaveProperty('counted')

    host.ledger.resolve('perm:tab_1:leaf_1:100', { by: 'you', surface: 'desktop', at: START })
    const replyCount = capable.replies.length
    host.ledger.resolve('perm:tab_1:leaf_1:100', { by: 'source', at: START + 1 })

    const items = capable.events().flatMap((event) => (event.kind === 'item' ? [event.item] : []))
    expect(items.map((item) => [item.kind, item.state])).toEqual([
      ['permission', 'direct'],
      ['loop-cap', 'direct'],
      ['permission', 'resolved']
    ])
    expect(items[2]).toMatchObject({
      id: ids[0],
      resolution: { by: 'you', surface: 'desktop' }
    })
    expect(capable.replies).toHaveLength(replyCount)
    await capable.stop()
  })
})
