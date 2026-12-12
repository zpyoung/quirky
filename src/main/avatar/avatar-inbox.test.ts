import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import {
  AVATAR_INBOX_CAPABILITY,
  AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY
} from '../../shared/avatar/avatar-capability'
import {
  AVATAR_BATCH_WINDOW_MS,
  type InboxItem,
  type InboxItemInput,
  type InboxItemKind,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import type { AvatarInboxSubscribeEvent } from '../../shared/rpc-contract/avatar-params'
import type { RuntimeRpcResponse } from '../../shared/runtime-rpc-envelope'
import type {
  FleetEnvironmentSubscriptionCallbacks,
  FleetEnvironmentTransport
} from '../fork-heimdall/fleet-environment-transport'
import { AvatarHold, type AvatarPresenceLease } from './avatar-hold'
import { AvatarHoldFeed } from './avatar-hold-feed'
import { AvatarInbox, readAvatarState } from './avatar-inbox'
import type { AvatarInboxStore } from './avatar-inbox-store'
import { AvatarPass } from './avatar-pass'
import { AvatarRemoteInbox } from './avatar-remote-inbox'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { emptyAvatarSessionState } from './avatar-runtime-ports'
import {
  AvatarUserActions,
  bindAvatarUserActions,
  noteAvatarUserMutation
} from './avatar-user-actions'
import { NOW, rootSubmission, running, runningTurn, userRow } from './avatar-runtime.test-fixture'

const REMOTE_ENV = 'env-remote'
const REMOTE_HOST = `runtime:${REMOTE_ENV}`

type Timer = { run: () => void; delayMs: number; cancelled: boolean }

function timers() {
  const scheduled: Timer[] = []
  return {
    scheduled,
    setTimer: (run: () => void, delayMs: number) => {
      const timer = { run, delayMs, cancelled: false }
      scheduled.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    /** Runs every live timer of this delay once. */
    fire(delayMs: number) {
      for (const timer of scheduled.filter((t) => t.delayMs === delayMs && !t.cancelled)) {
        timer.cancelled = true
        timer.run()
      }
    }
  }
}

function holdPersistence(inbox: AvatarInboxStore) {
  let lease: AvatarPresenceLease | null = null
  return {
    save: (item: InboxItem) => inbox.save(item),
    get: (id: string) => inbox.get(id),
    findByHoldKey: (holdKey: string, states: readonly InboxItemState[]) =>
      inbox.findByHoldKey(holdKey, states),
    listByState: (states: readonly InboxItemState[]) => inbox.listByState(states),
    transition: (
      ids: readonly string[],
      from: readonly InboxItemState[],
      change: (item: InboxItem) => InboxItem
    ) => inbox.transition(ids, from, change),
    deleteItems: (ids: readonly string[]) => inbox.deleteItems(ids),
    lease: () => lease,
    saveLease: (next: AvatarPresenceLease | null) => {
      lease = next
    }
  }
}

function offer(
  kind: InboxItemKind,
  holdKey: string,
  text: string,
  blocked = false
): InboxItemInput {
  return {
    kind,
    source: { kind, id: holdKey },
    originalText: text,
    floor: null,
    blocked,
    informational: false,
    holdKey,
    directNotice: {
      channel: 'native',
      request: { title: text, body: text, notificationId: holdKey }
    }
  }
}

function remoteItem(
  id: string,
  state: InboxItemState,
  overrides: Partial<InboxItem> = {}
): InboxItem {
  return {
    ...offer('loop-cap', `loop:${id}:cap`, 'billing loop hit its 20-iteration cap'),
    id,
    hostId: AVATAR_LOCAL_HOST_ID,
    remoteItemId: null,
    summary: null,
    deadlineAt: NOW + 900_000,
    state,
    batchId: null,
    settledBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  }
}

/** A paired host that advertises the inbox; tests push its subscription events by hand. */
function fakeRemoteHost(capabilities: readonly string[] = [AVATAR_INBOX_CAPABILITY]) {
  const subscriptions: {
    params: unknown
    callbacks: FleetEnvironmentSubscriptionCallbacks
    closed: boolean
  }[] = []
  const presence: unknown[] = []
  const ok = (result: unknown): RuntimeRpcResponse<unknown> => ({
    id: 'r',
    ok: true,
    result,
    _meta: { runtimeId: 'remote' }
  })
  const environments: FleetEnvironmentTransport = {
    list: () => [{ id: REMOTE_ENV, pairingRevision: 1 }],
    availability: () => 'available',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mirror reads only `capabilities` of a status.
    status: async () => ok({ capabilities }) as never,
    read: async (_identity, method, params) => {
      if (method === 'avatarInbox.presence') {
        presence.push(params)
      }
      return ok({ held: 0 })
    },
    mutate: async () => {
      throw new Error('the mirror never mutates through this path')
    },
    subscribe: async (_identity, _method, params, callbacks) => {
      const subscription = { params, callbacks, closed: false }
      subscriptions.push(subscription)
      return {
        requestId: `sub-${subscriptions.length}`,
        close: () => {
          subscription.closed = true
        },
        sendBinary: () => false
      }
    }
  }
  return {
    environments,
    subscriptions,
    presence,
    emit(event: unknown) {
      subscriptions.at(-1)!.callbacks.onResponse(ok(event))
    }
  }
}

/**
 * The avatar host as startup wires it: a running avatar, this host's hold with a live lease, one
 * mirrored paired host, the inbox between them, and the pass.
 */
async function avatarHost(options: { remoteCapabilities?: readonly string[] } = {}) {
  const rig = await running()
  const inboxTimers = timers()
  const remoteTimers = timers()
  const remoteStates = new Map<string, InboxItemState>()
  const notices: { notificationId: string; count: number }[] = []
  const inbox = new AvatarInbox({
    stores: rig.stores,
    wake: (batch) => rig.runtime.wake(batch),
    now: () => NOW,
    setTimer: inboxTimers.setTimer
  })
  const hold = new AvatarHold({
    hostId: AVATAR_LOCAL_HOST_ID,
    persistence: holdPersistence(rig.stores.inbox),
    deliver: async () => true,
    hasReceipt: (itemId) => rig.stores.deliveries.receipt(itemId) !== null,
    remote: {
      release: async (_hostId, remoteItemIds) =>
        remoteItemIds.map((itemId) => ({ itemId, state: remoteStates.get(itemId) ?? 'batched' }))
    },
    now: () => NOW,
    setTimer: () => () => {}
  })
  hold.setPresence({ avatarHostId: 'desktop', expiresAt: NOW + 120_000 })
  hold.onItem((item) => inbox.add(item))
  const remote = fakeRemoteHost(options.remoteCapabilities)
  const mirror = new AvatarRemoteInbox({
    environments: remote.environments,
    stores: rig.stores,
    avatarHostId: () => 'desktop',
    onHeld: (item) => inbox.add(item),
    onChanged: () => {},
    now: () => NOW,
    setTimer: remoteTimers.setTimer
  })
  const pass = new AvatarPass({
    stores: rig.stores,
    hold,
    notify: async (notice) => {
      notices.push(notice)
      return true
    },
    dismiss: () => {},
    now: () => NOW
  })
  return {
    ...rig,
    inbox,
    inboxTimers,
    remoteTimers,
    hold,
    remote,
    remoteStates,
    mirror,
    pass,
    notices
  }
}

/** The launch's own seed turn, so the next turn is read on its own merits. */
async function pastSeed(host: Awaited<ReturnType<typeof avatarHost>>) {
  host.host.journal.items = [runningTurn('turn-seed', 'seed-row', 1)]
  host.host.working('avatar-1')
  await vi.waitFor(() => expect(host.runtime.currentTurn()?.turnId).toBe('turn-seed'))
  host.host.journal.items = []
  host.host.completeTurn('avatar-1', 'turn-seed')
}

async function mirrorConnected(host: Awaited<ReturnType<typeof avatarHost>>, cursor = 'c0') {
  host.mirror.start()
  await vi.waitFor(() => expect(host.remote.subscriptions).toHaveLength(1))
  host.remote.emit({ kind: 'ready', cursor })
}

function wakePayload(text: string): {
  items: { id: string; kind: string }[]
  userActions: { method: string; target: { kind: string; id: string } | null }[]
} {
  const body = text.slice(text.indexOf('>') + 1, text.lastIndexOf('</inbox-batch>'))
  return JSON.parse(body)
}

describe('AvatarInbox', () => {
  it('wakes the avatar once for items from the liaison, a watcher and a remote loop in one window (SC-2)', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    await mirrorConnected(host)

    host.hold.offer(offer('workstream-decision', 'wsdec:acme-412:8', 'Add decimal.js to web?'))
    host.hold.offer(
      offer('heimdall-escalation', 'heimdall:w1:e1', 'approve review fixes on PR #418')
    )
    host.remote.emit({ kind: 'item', item: remoteItem('ritm_cap', 'held'), cursor: 'c1' })

    expect(host.host.sent).toHaveLength(0)
    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)

    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    const { items } = wakePayload(host.host.sent[0]!.text)
    expect(items.map((item) => item.kind)).toEqual([
      'workstream-decision',
      'heimdall-escalation',
      'loop-cap'
    ])
    const mirrored = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_cap')
    expect(items[2]!.id).toBe(mirrored!.id)
  })

  it('sends a blocked item at once without waiting for the window (SC-3)', async () => {
    const host = await avatarHost()
    await pastSeed(host)

    host.hold.offer(offer('loop-needs-you', 'loop:billing:needs-you', 'pick a fixture'))
    expect(host.host.sent).toHaveLength(0)
    host.hold.offer(offer('workstream-decision', 'wsdec:acme-412:9', 'tax-ui is stuck', true))

    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    expect(wakePayload(host.host.sent[0]!.text).items).toHaveLength(2)
  })

  it("sends the wake as the host's own turn, never stamped as your send", async () => {
    const host = await avatarHost()
    await pastSeed(host)

    host.hold.offer(offer('loop-needs-you', 'loop:billing:needs-you', 'pick a fixture', true))
    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))

    const [caller, mutation] = host.host.raw.send.mock.calls[0]!
    expect(caller).toEqual({ callerKey: 'avatar-wake' })
    expect(mutation).not.toHaveProperty('userSend')
    expect(mutation).not.toHaveProperty('personsMessage')
    expect(mutation).toMatchObject({ body: { role: 'user' } })
    expect(mutation).not.toHaveProperty('body.from')
  })

  it('never merges a wake with your queued message, and the wake alone opens an inbox turn', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    host.host.journal.queued = [{ clientMessageId: 'yours' }]

    host.hold.offer(offer('workstream-decision', 'wsdec:acme-412:10', 'tax-ui is stuck', true))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(host.host.sent).toHaveLength(0)

    // your message runs first, as your own turn
    host.host.journal.queued = []
    host.host.journal.items = [
      runningTurn('turn-user', 'user-row', 3),
      userRow('user-row', 4, 'stop the billing loop')
    ]
    host.host.journal.submissions = [rootSubmission('user-row')]
    host.host.working('avatar-1')
    await vi.waitFor(() => expect(host.runtime.currentTurn()?.turnId).toBe('turn-user'))
    expect(host.runtime.currentTurn()).toMatchObject({ origin: 'user', batchId: null })
    expect(host.runtime.state().turnOriginsByTurnId['turn-user']).toEqual({
      origin: 'user',
      batchId: null
    })

    host.host.journal.items = []
    host.host.completeTurn('avatar-1', 'turn-user')
    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    expect(host.runtime.state().turnOriginsByTurnId).toEqual({})

    const wake = host.host.sent[0]!
    host.host.journal.items = [
      runningTurn('turn-wake', agentJournalSubmissionKey(wake.clientMessageId), 5)
    ]
    host.host.working('avatar-1')
    await vi.waitFor(() => expect(host.runtime.currentTurn()?.turnId).toBe('turn-wake'))
    expect(host.runtime.currentTurn()?.origin).toBe('inbox')
  })

  it('shows every open kind in avatar.state with the shared needs-you count, and drops resolved ones', async () => {
    const host = await avatarHost()
    const save = (id: string, state: InboxItemState, overrides: Partial<InboxItem> = {}) =>
      host.stores.inbox.save(remoteItem(id, state, overrides))
    save('itm_perm', 'direct', { kind: 'permission' })
    save('itm_chat', 'direct', { kind: 'chat-prompt' })
    save('itm_decision', 'delivered-direct', { kind: 'workstream-decision' })
    save('itm_ask', 'batched', { kind: 'ask' })
    save('itm_cap', 'held', { kind: 'loop-cap' })
    save('itm_finished', 'direct', { kind: 'finished', informational: true })
    save('itm_done', 'resolved', { kind: 'permission' })
    save('itm_settled', 'settled', { kind: 'loop-cap' })

    const state = readAvatarState(emptyAvatarSessionState(NOW), host.stores.inbox)
    expect(state.items.map((item) => item.id)).toEqual([
      'itm_perm',
      'itm_chat',
      'itm_decision',
      'itm_ask',
      'itm_cap',
      'itm_finished'
    ])
    // permission, chat-prompt, the delivered-direct decision and the batched ask count;
    // the held loop-cap and the informational finished update do not.
    expect(state.needsYou).toBe(4)

    host.stores.inbox.transition(['itm_decision'], ['delivered-direct'], (item) => ({
      ...item,
      state: 'resolved'
    }))
    const after = readAvatarState(emptyAvatarSessionState(NOW), host.stores.inbox)
    expect(after.items.map((item) => item.id)).not.toContain('itm_decision')
    expect(after.needsYou).toBe(3)
  })

  it('mirrors paired permission and chat prompts as themselves without waking, and drops a kind it does not know', async () => {
    const host = await avatarHost({
      remoteCapabilities: [AVATAR_INBOX_CAPABILITY, AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY]
    })
    await pastSeed(host)
    await mirrorConnected(host)

    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_perm', 'direct', { kind: 'permission' }),
      cursor: 'c1'
    })
    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_chat', 'direct', { kind: 'chat-prompt' }),
      cursor: 'c2'
    })
    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_future', 'held', {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a newer host's kind this build does not know.
        kind: 'future-kind' as InboxItemKind
      }),
      cursor: 'c3'
    })

    const local = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_perm')
    expect(local).toMatchObject({ kind: 'permission', state: 'direct' })
    const chat = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_chat')
    expect(chat).toMatchObject({ kind: 'chat-prompt', state: 'direct' })
    expect(host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_future')).toBeNull()
    const state = readAvatarState(emptyAvatarSessionState(NOW), host.stores.inbox)
    expect(state.items.map((item) => item.id)).toContain(local!.id)
    expect(state.items.map((item) => item.id)).toContain(chat!.id)
    expect(state.needsYou).toBe(2)

    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)
    expect(host.host.sent).toHaveLength(0)
  })

  it('tracks a mirrored decision through its words, its resolution, and a stale replay', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    await mirrorConnected(host)
    const decision = (state: InboxItemState, overrides: Partial<InboxItem> = {}) =>
      remoteItem('ritm_dec', state, { kind: 'workstream-decision', ...overrides })

    host.remote.emit({ kind: 'item', item: decision('held', { title: 'first' }), cursor: 'c1' })
    host.remote.emit({
      kind: 'item',
      item: decision('held', { title: 'updated', originalText: 'updated words' }),
      cursor: 'c2'
    })

    const updated = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_dec')!
    expect(updated).toMatchObject({
      title: 'updated',
      originalText: 'updated words',
      state: 'held'
    })
    expect(
      host.stores.inbox.listByState(['held']).filter((item) => item.remoteItemId === 'ritm_dec')
    ).toHaveLength(1)

    host.remote.emit({
      kind: 'item',
      item: decision('resolved', { resolution: { by: 'you', at: NOW } }),
      cursor: 'c3'
    })
    const resolved = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_dec')!
    expect(resolved).toMatchObject({ state: 'resolved', resolution: { by: 'you', at: NOW } })
    expect(
      readAvatarState(emptyAvatarSessionState(NOW), host.stores.inbox).items.map((item) => item.id)
    ).not.toContain(resolved.id)

    host.remote.emit({ kind: 'item', item: decision('held'), cursor: 'c4' })
    expect(host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_dec')?.state).toBe('resolved')
  })

  it('keeps a decision delivered-direct at its deadline visible without waking for it', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    await mirrorConnected(host)

    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_deadline', 'held', { kind: 'workstream-decision' }),
      cursor: 'c1'
    })
    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_deadline', 'delivered-direct', { kind: 'workstream-decision' }),
      cursor: 'c2'
    })

    const local = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_deadline')!
    expect(local).toMatchObject({ state: 'delivered-direct', batchId: null })
    const state = readAvatarState(emptyAvatarSessionState(NOW), host.stores.inbox)
    expect(state.items.map((item) => item.id)).toContain(local.id)
    expect(state.needsYou).toBe(1)

    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)
    expect(host.host.sent).toHaveLength(0)
  })

  it('resolves mirrored copies a gap snapshot no longer carries, and wakes only for the rest', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    await mirrorConnected(host)

    host.remote.emit({ kind: 'item', item: remoteItem('ritm_gone', 'held'), cursor: 'c1' })
    host.remote.emit({ kind: 'gap' })
    host.remote.emit({ kind: 'item', item: remoteItem('ritm_kept', 'held'), cursor: 'c2' })
    host.remote.emit({ kind: 'ready', cursor: 'c2' })

    const gone = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_gone')!
    const kept = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_kept')!
    expect(gone.state).toBe('resolved')
    expect(kept.state).toBe('held')
    const state = readAvatarState(emptyAvatarSessionState(NOW), host.stores.inbox)
    expect(state.items.map((item) => item.id)).not.toContain(gone.id)
    expect(state.items.map((item) => item.id)).toContain(kept.id)

    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)
    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    expect(wakePayload(host.host.sent[0]!.text).items.map((item) => item.id)).toEqual([kept.id])
  })

  it('wakes for a held mirror stranded while the avatar was down, once', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    await mirrorConnected(host)
    const stranded = host.stores.inbox.save(
      remoteItem('ritm_stranded', 'held', { hostId: REMOTE_HOST, remoteItemId: 'ritm_stranded' })
    )

    host.mirror.setPresent(true)
    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)
    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    expect(wakePayload(host.host.sent[0]!.text).items.map((item) => item.id)).toEqual([stranded.id])

    host.mirror.setPresent(false)
    host.mirror.setPresent(true)
    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)
    expect(host.host.sent).toHaveLength(1)
  })

  it('drops direct Needs-you kinds from a host without direct-items support', async () => {
    const host = await avatarHost()
    await mirrorConnected(host)

    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_perm', 'direct', {
        kind: 'permission',
        holdKey: 'perm:tab_1:leaf_1:100'
      }),
      cursor: 'c1'
    })
    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_chat', 'direct', {
        kind: 'chat-prompt',
        holdKey: 'chat-prompt:sess_1:prompt_1'
      }),
      cursor: 'c2'
    })

    expect(host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_perm')).toBeNull()
    expect(host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_chat')).toBeNull()
    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)
    expect(host.host.sent).toHaveLength(0)
  })

  it('mirrors a direct Needs-you kind from a negotiated host, without waking or resurrecting it', async () => {
    const host = await avatarHost({
      remoteCapabilities: [AVATAR_INBOX_CAPABILITY, AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY]
    })
    await mirrorConnected(host)

    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_perm', 'direct', {
        kind: 'permission',
        holdKey: 'perm:tab_1:leaf_1:100'
      }),
      cursor: 'c1'
    })

    const mirrored = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_perm')
    expect(mirrored).toMatchObject({
      kind: 'permission',
      state: 'direct',
      hostId: REMOTE_HOST,
      remoteItemId: 'ritm_perm'
    })
    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)
    expect(host.host.sent).toHaveLength(0)

    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_perm', 'resolved', {
        kind: 'permission',
        holdKey: 'perm:tab_1:leaf_1:100',
        resolution: { by: 'you', surface: 'desktop', at: NOW }
      }),
      cursor: 'c2'
    })
    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_perm', 'direct', {
        kind: 'permission',
        holdKey: 'perm:tab_1:leaf_1:100'
      }),
      cursor: 'c3'
    })

    expect(host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_perm')).toMatchObject({
      id: mirrored!.id,
      state: 'resolved'
    })
    expect(
      host.stores.inbox
        .listByState(['direct', 'held', 'batched', 'delivered-direct', 'resolved'])
        .filter((item) => item.hostId === REMOTE_HOST)
    ).toHaveLength(1)
    expect(host.host.sent).toHaveLength(0)
  })

  it('reopens the batch window for a pending item after the inbox was disposed', async () => {
    const host = await avatarHost()
    await pastSeed(host)

    host.hold.offer(offer('loop-cap', 'loop:reopen:cap', 'docs loop hit its cap'))
    const [item] = host.stores.inbox.listByState(['held'])
    host.inbox.dispose()
    host.inbox.add(item!)
    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)

    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    expect(wakePayload(host.host.sent[0]!.text).items.map((entry) => entry.id)).toEqual([item!.id])
  })

  it('resends a gap snapshot to live subscribers when the hold purges an item', async () => {
    const host = await avatarHost()
    const feed = new AvatarHoldFeed(host.hold)
    const events: AvatarInboxSubscribeEvent[] = []
    const stop = feed.subscribe(undefined, (event) => events.push(event))

    host.hold.offer(offer('ask', 'ask:purge-1', 'first question'))
    host.hold.offer(offer('ask', 'ask:purge-2', 'second question'))
    host.hold.purgeItems((item) => item.holdKey === 'ask:purge-1')

    expect(events.map((event) => event.kind)).toEqual([
      'ready',
      'item',
      'item',
      'gap',
      'item',
      'ready'
    ])
    const afterGap = events.slice(events.findIndex((event) => event.kind === 'gap'))
    expect(
      afterGap.flatMap((event) => (event.kind === 'item' ? [event.item.holdKey] : []))
    ).toEqual(['ask:purge-2'])
    stop()
    feed.dispose()
  })

  it('leaves out an item delivered directly while the wake waited for the turn to end (SC-17)', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    host.host.journal.working = true

    host.hold.offer(offer('workstream-decision', 'wsdec:acme-412:12', 'tax-ui is stuck', true))
    host.hold.offer(offer('loop-paused', 'loop:docs:paused', 'docs loop paused', true))
    const [late] = host.stores.inbox.listByState(['held'])
    host.stores.inbox.transition([late!.id], ['held'], (item) => ({
      ...item,
      state: 'delivered-direct'
    }))

    host.host.journal.working = false
    host.host.completeTurn('avatar-1', 'turn-long')
    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    const sentIds = wakePayload(host.host.sent[0]!.text).items.map((item) => item.id)
    expect(sentIds).not.toContain(late!.id)
    expect(sentIds).toHaveLength(1)
  })

  it('never passes a mirrored item twice across a reconnect replay and a gap (SC-11)', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    await mirrorConnected(host)
    host.remote.emit({ kind: 'item', item: remoteItem('ritm_11', 'held'), cursor: 'c1' })
    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)
    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    const local = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_11')!

    await host.pass.pass({ itemIds: [local.id] })
    expect(host.notices).toHaveLength(1)
    expect(host.stores.inbox.get(local.id)?.state).toBe('batched')

    // the Mac slept: the stream closed, and the host delivered a second item directly meanwhile
    host.remote.subscriptions[0]!.callbacks.onClose()
    host.remoteTimers.fire(1_000)
    await vi.waitFor(() => expect(host.remote.subscriptions).toHaveLength(2))
    expect(host.remote.subscriptions[1]!.params).toEqual({ after: 'c1' })
    host.remote.emit({ kind: 'item', item: remoteItem('ritm_11', 'batched'), cursor: 'c2' })
    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_12', 'delivered-direct'),
      cursor: 'c3'
    })
    host.remote.emit({ kind: 'ready', cursor: 'c3' })

    // after a gap the host sends its whole hold again, reconciled by remoteItemId
    host.remote.emit({ kind: 'gap' })
    host.remote.emit({ kind: 'item', item: remoteItem('ritm_11', 'batched'), cursor: 'd1' })
    host.remote.emit({
      kind: 'item',
      item: remoteItem('ritm_12', 'delivered-direct'),
      cursor: 'd2'
    })
    host.inboxTimers.fire(AVATAR_BATCH_WINDOW_MS)

    const direct = host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_12')!
    expect(direct.state).toBe('delivered-direct')
    expect(host.stores.inbox.get(local.id)?.state).toBe('batched')
    expect(
      host.stores.inbox
        .listByState(['direct', 'held', 'batched', 'delivered-direct'])
        .filter((item) => item.hostId === REMOTE_HOST)
    ).toHaveLength(2)
    await expect(host.pass.pass({ itemIds: [local.id, direct.id] })).rejects.toMatchObject({
      code: 'avatar_verb_refused'
    })
    expect(host.host.sent).toHaveLength(1)
    expect(host.notices).toHaveLength(1)
  })

  it('carries your stop of a loop it steers on the next wake, without a turn of its own (SC-9)', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    const runtimeKey = {}
    const loop = {
      kind: 'loop' as const,
      id: 'loop-billing',
      hostId: AVATAR_LOCAL_HOST_ID,
      repoId: null
    }
    host.stores.targets.touch(loop)
    const actions = new AvatarUserActions({
      stores: host.stores,
      currentTurnId: () => host.runtime.currentTurn()?.turnId ?? null,
      steer: (entries) => host.runtime.steerUserActions(entries),
      queue: (entry) => host.inbox.addUserAction(entry)
    })
    bindAvatarUserActions(runtimeKey, actions)

    noteAvatarUserMutation(
      runtimeKey,
      'loops:stop',
      { loopId: 'loop-billing', mode: 'now' },
      {
        caller: { kind: 'local-cli' },
        clientKind: undefined
      }
    )
    expect(host.stores.log.list().filter((entry) => entry.kind === 'user-acted')).toHaveLength(0)

    noteAvatarUserMutation(
      runtimeKey,
      'loops:stop',
      { loopId: 'loop-billing', mode: 'now' },
      {
        caller: { kind: 'desktop' },
        clientKind: 'runtime'
      }
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(host.host.sent).toHaveLength(0)

    host.hold.offer(offer('loop-paused', 'loop:docs:paused', 'docs loop paused', true))
    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    expect(wakePayload(host.host.sent[0]!.text).userActions).toEqual([
      { method: 'loops:stop', target: loop, at: NOW }
    ])
    bindAvatarUserActions(runtimeKey, null)
  })

  it('steers your action into the running turn when the avatar touched that target in it (SC-9)', async () => {
    const host = await avatarHost()
    await pastSeed(host)
    const runtimeKey = {}
    const actions = new AvatarUserActions({
      stores: host.stores,
      currentTurnId: () => host.runtime.currentTurn()?.turnId ?? null,
      steer: (entries) => host.runtime.steerUserActions(entries),
      queue: (entry) => host.inbox.addUserAction(entry)
    })
    bindAvatarUserActions(runtimeKey, actions)
    host.host.journal.items = [
      runningTurn('turn-user', 'user-row', 3),
      userRow('user-row', 4, 'keep an eye on the billing loop')
    ]
    host.host.journal.submissions = [rootSubmission('user-row')]
    host.host.journal.working = true
    host.host.working('avatar-1')
    await vi.waitFor(() => expect(host.runtime.currentTurn()?.turnId).toBe('turn-user'))
    host.stores.targets.touch({
      kind: 'loop',
      id: 'loop-billing',
      hostId: AVATAR_LOCAL_HOST_ID,
      repoId: null
    })

    noteAvatarUserMutation(
      runtimeKey,
      'loops:pause',
      { loopId: 'loop-billing', mode: 'now' },
      {
        caller: { kind: 'desktop' },
        clientKind: 'runtime'
      }
    )

    await vi.waitFor(() => expect(host.host.sent).toHaveLength(1))
    expect(wakePayload(host.host.sent[0]!.text)).toMatchObject({
      items: [],
      userActions: [{ method: 'loops:pause' }]
    })
    expect(host.runtime.currentTurn()?.origin).toBe('user')
    bindAvatarUserActions(runtimeKey, null)
  })
})
