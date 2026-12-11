import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import {
  AVATAR_INBOX_CAPABILITY,
  AVATAR_INBOX_LIAISON_RULES_CAPABILITY,
  AVATAR_INBOX_TRACKED_WORK_CAPABILITY
} from '../../shared/avatar/avatar-capability'
import {
  AVATAR_BATCH_WINDOW_MS,
  AVATAR_PRESENCE_RENEW_MS,
  type InboxItem,
  type InboxItemInput,
  type InboxItemKind,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import type { RuntimeRpcResponse } from '../../shared/runtime-rpc-envelope'
import type {
  FleetEnvironmentSubscriptionCallbacks,
  FleetEnvironmentTransport
} from '../fork-heimdall/fleet-environment-transport'
import {
  AVATAR_LATE_NOTE,
  createAvatarDirectDelivery,
  type NativeDirectNotice
} from './avatar-direct-delivery'
import { AvatarHold, type AvatarPresenceLease } from './avatar-hold'
import { createDeliveryStoreReceipts } from './avatar-hold-persistence'
import { AvatarInbox } from './avatar-inbox'
import type { AvatarInboxStore } from './avatar-inbox-store'
import { AvatarPass, avatarBatchNotificationId } from './avatar-pass'
import { AvatarRemoteInbox } from './avatar-remote-inbox'
import { createFakeRpc } from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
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
function fakeRemoteHost(tracksWork = false, liaisonRules = false) {
  const subscriptions: {
    params: unknown
    callbacks: FleetEnvironmentSubscriptionCallbacks
    closed: boolean
  }[] = []
  const presence: unknown[] = []
  const rulesAnswers: unknown[] = []
  let oldSchema = false
  let pairingRevision = 1
  const invalid = {
    id: 'r',
    ok: false,
    error: { code: 'invalid_argument', message: 'Unknown field' }
  } as const
  const ok = (result: unknown): RuntimeRpcResponse<unknown> => ({
    id: 'r',
    ok: true,
    result,
    _meta: { runtimeId: 'remote' }
  })
  const capabilities = [
    AVATAR_INBOX_CAPABILITY,
    ...(tracksWork ? [AVATAR_INBOX_TRACKED_WORK_CAPABILITY] : []),
    ...(liaisonRules ? [AVATAR_INBOX_LIAISON_RULES_CAPABILITY] : [])
  ]
  const environments: FleetEnvironmentTransport = {
    list: () => [{ id: REMOTE_ENV, pairingRevision }],
    availability: () => 'available',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mirror reads only `capabilities` of a status.
    status: async () => ok({ capabilities }) as never,
    read: async (_identity, method, params) => {
      if (method === 'avatarInbox.presence') {
        presence.push(params)
        if (oldSchema && typeof params === 'object' && params !== null && 'trackedWork' in params) {
          return invalid
        }
      }
      if (method === 'workstream.get') {
        return ok({
          workstream: { id: 'ws_owner', archivedAt: null, settings: { liaisonEnabled: true } }
        })
      }
      if (method === 'avatarInbox.answerLiaisonRules') {
        rulesAnswers.push(params)
      }
      return ok({ held: 0 })
    },
    mutate: async () => {
      throw new Error('the mirror never mutates through this path')
    },
    subscribe: async (_identity, _method, params, callbacks) => {
      const subscription = { params, callbacks, closed: false }
      subscriptions.push(subscription)
      if (oldSchema && typeof params === 'object' && params !== null && 'liaisonRules' in params) {
        callbacks.onResponse(invalid)
      }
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
    rulesAnswers,
    useOldSchema(): void {
      oldSchema = true
    },
    repair(): void {
      pairingRevision += 1
    },
    emit(event: unknown) {
      subscriptions.at(-1)!.callbacks.onResponse(ok(event))
    }
  }
}

/**
 * The avatar host as startup wires it: a running avatar, this host's hold with a live lease, one
 * mirrored paired host, the inbox between them, and the pass.
 */
async function avatarHost(tracksWork = false, liaisonRules = false) {
  const rig = await running()
  const inboxTimers = timers()
  const remoteTimers = timers()
  const remoteStates = new Map<string, InboxItemState>()
  const notices: { notificationId: string; count: number }[] = []
  const nativeFallbacks: NativeDirectNotice[] = []
  const receipts = createDeliveryStoreReceipts(rig.stores.deliveries)
  const delivery = createAvatarDirectDelivery({
    receipts,
    channels: {
      dispatch: () => null,
      native: (notice) => {
        nativeFallbacks.push(notice)
        return true
      },
      sendDecisionNow: async () => false
    }
  })
  const inbox = new AvatarInbox({
    stores: rig.stores,
    wake: (batch) => rig.runtime.wake(batch),
    now: () => NOW,
    setTimer: inboxTimers.setTimer
  })
  const remote = fakeRemoteHost(tracksWork, liaisonRules)
  const hold = new AvatarHold({
    hostId: AVATAR_LOCAL_HOST_ID,
    persistence: holdPersistence(rig.stores.inbox),
    deliver: (item, reason) => delivery.deliverHeldItemDirect(item, reason),
    pairedEnvironments: remote.environments,
    hasReceipt: (itemId) => receipts.has(itemId),
    remote: {
      release: async (_hostId, remoteItemIds) =>
        remoteItemIds.map((itemId) => ({ itemId, state: remoteStates.get(itemId) ?? 'batched' }))
    },
    now: () => NOW,
    setTimer: () => () => {}
  })
  hold.setPresence({ avatarHostId: 'desktop', expiresAt: NOW + 120_000 })
  hold.onItem((item) => inbox.add(item))
  const mirror = new AvatarRemoteInbox({
    environments: remote.environments,
    stores: rig.stores,
    liveRules: () => rig.stores.rules.listActive(),
    avatarHostId: () => 'desktop',
    onHeld: (item) => inbox.add(item),
    onNativeFallback: (item) => hold.notifyPairedNativeFallback(item),
    onChanged: () => {},
    now: () => NOW,
    setTimer: remoteTimers.setTimer
  })
  const dismiss = vi.fn(async (_id: string) => false)
  const pass = new AvatarPass({
    stores: rig.stores,
    hold,
    notify: async (notice) => {
      notices.push(notice)
      return true
    },
    dismiss,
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
    notices,
    dismiss,
    nativeFallbacks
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

  it('does not let a replacement pairing resolve a batch belonging to the prior owner', async () => {
    const host = await avatarHost()
    await mirrorConnected(host)
    host.remote.emit({ kind: 'item', item: remoteItem('old-batch-item', 'held'), cursor: 'c1' })
    const old = host.stores.inbox.findRemote(REMOTE_HOST, 'old-batch-item')!
    await host.pass.pass({ itemIds: [old.id] })

    host.remote.repair()
    host.remoteTimers.fire(AVATAR_PRESENCE_RENEW_MS)
    await vi.waitFor(() => expect(host.remote.subscriptions).toHaveLength(2))
    host.remote.emit({ kind: 'ready', cursor: 'n0' })
    host.remote.emit({
      kind: 'item',
      item: remoteItem(old.remoteItemId!, 'resolved', { mirroredPairingRevision: 1 }),
      cursor: 'n1'
    })
    expect(host.stores.inbox.get(old.id)?.state).toBe('batched')

    host.remote.emit({ kind: 'item', item: remoteItem('new-batch-item', 'held'), cursor: 'n2' })
    const fresh = host.stores.inbox.findRemote(REMOTE_HOST, 'new-batch-item')!
    const { batchId } = await host.pass.pass({ itemIds: [fresh.id] })
    host.remote.emit({ kind: 'item', item: remoteItem('new-batch-item', 'resolved'), cursor: 'n3' })
    await host.pass.dismissResolved()
    expect(host.dismiss.mock.calls).toEqual([[avatarBatchNotificationId(batchId)]])
    host.mirror.stop()
  })

  it.each(['deadline', 'lease-end'])(
    'shows a paired native fallback once on %s',
    async (reason) => {
      const host = await avatarHost()
      host.mirror.setPresent(true)
      await mirrorConnected(host)
      const held = remoteItem('ritm_native', 'held')
      host.remote.emit({ kind: 'item', item: held, cursor: 'c1' })
      expect(host.nativeFallbacks).toEqual([])
      if (reason === 'lease-end') {
        host.mirror.drainNativeFallbacks()
        expect(host.remote.subscriptions[0]?.closed).toBe(false)
      }
      const released = remoteItem(held.id, 'delivered-direct', {
        updatedAt: reason === 'deadline' ? held.deadlineAt : held.createdAt + 100
      })
      host.remote.emit({ kind: 'item', item: released, cursor: 'c2' })
      host.remote.emit({ kind: 'item', item: released, cursor: 'c3' })
      host.remote.emit({
        kind: 'item',
        item: remoteItem('not-observed-held', 'delivered-direct'),
        cursor: 'c4'
      })

      expect(host.nativeFallbacks).toEqual([
        expect.objectContaining({
          executionHost: REMOTE_HOST,
          body: `billing loop hit its 20-iteration cap${reason === 'deadline' ? `\n${AVATAR_LATE_NOTE}` : ''}`
        })
      ])
      host.mirror.stop()
    }
  )

  it.each([true, false])(
    'publishes only this paired owner’s tracked targets (supports tracking: %s)',
    async (tracksWork) => {
      const host = await avatarHost(tracksWork)
      host.stores.targets.touch({
        kind: 'automation',
        id: 'this-automation',
        hostId: REMOTE_HOST,
        repoId: null
      })
      host.stores.targets.touch({
        kind: 'worktree',
        id: 'local-workspace',
        hostId: AVATAR_LOCAL_HOST_ID,
        repoId: null
      })
      host.mirror.setPresent(true)
      await mirrorConnected(host)

      const initial = {
        avatarHostId: 'desktop',
        ttlMs: 120_000,
        ...(tracksWork ? { trackedWork: [{ kind: 'automation', id: 'this-automation' }] } : {})
      }
      expect(host.remote.presence).toEqual([initial])
      host.stores.targets.touch({
        kind: 'worktree',
        id: 'peer-workspace',
        hostId: REMOTE_HOST,
        repoId: null
      })

      if (tracksWork) {
        expect(host.remote.presence.at(-1)).toEqual({
          ...initial,
          trackedWork: expect.arrayContaining([
            { kind: 'automation', id: 'this-automation' },
            { kind: 'worktree', id: 'peer-workspace' }
          ])
        })
      } else {
        expect(host.remote.presence).toEqual([initial])
      }
      host.mirror.stop()
    }
  )

  it('shares only eligible global rules with the host that owns the requested live liaison', async () => {
    const host = await avatarHost(false, true)
    const common = { kind: 'judgment', coversKinds: ['workstream-decision'], action: null } as const
    const global = host.stores.rules.add(
      {
        ...common,
        coversKinds: [...common.coversKinds],
        text: 'Prefer the existing release window.',
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    host.stores.rules.add(
      {
        ...common,
        coversKinds: [...common.coversKinds],
        text: 'An unrelated project’s private decision.',
        scope: { kind: 'project', id: 'project-other' }
      },
      'user'
    )
    host.mirror.setPresent(true)
    await mirrorConnected(host)
    expect(host.remote.subscriptions[0]?.params).toEqual({ liaisonRules: true })
    host.remote.emit({
      kind: 'liaison-rules',
      requestId: 'a09b212c-69f7-4e1f-ad61-a348f48e2951',
      workstreamId: 'ws_owner'
    })
    host.remote.emit({
      kind: 'liaison-rules',
      requestId: '2c8d07c7-8de0-4d90-8966-65d3a62d46ec',
      workstreamId: 'ws_other'
    })
    await vi.waitFor(() =>
      expect(host.remote.rulesAnswers).toEqual([
        { requestId: 'a09b212c-69f7-4e1f-ad61-a348f48e2951', rules: [global] },
        { requestId: '2c8d07c7-8de0-4d90-8966-65d3a62d46ec', rules: [] }
      ])
    )
    host.mirror.stop()
  })

  it('continues renewing and mirroring after a paired host reverts to the old schema', async () => {
    const host = await avatarHost(true, true)
    host.mirror.setPresent(true)
    await mirrorConnected(host)
    host.remote.useOldSchema()
    host.mirror.setPresent(false)
    host.mirror.setPresent(true)
    host.remote.subscriptions[0]!.callbacks.onClose()
    host.remoteTimers.fire(1_000)
    await vi.waitFor(() => {
      expect(host.remote.presence.slice(1)).toEqual([
        { avatarHostId: 'desktop', ttlMs: 120_000, trackedWork: [] },
        { avatarHostId: 'desktop', ttlMs: 120_000 }
      ])
      expect(host.remote.subscriptions[1]?.closed).toBe(true)
    })
    host.remoteTimers.fire(1_000)
    await vi.waitFor(() => expect(host.remote.subscriptions[2]?.params).toEqual({ after: 'c0' }))
    host.remote.emit({ kind: 'item', item: remoteItem('ritm_old_wire', 'held'), cursor: 'c1' })
    expect(host.stores.inbox.findRemote(REMOTE_HOST, 'ritm_old_wire')?.state).toBe('held')
    host.mirror.stop()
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
      rpc: createFakeRpc(),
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
      },
      undefined,
      { id: loop.id, state: 'stopped' }
    )
    expect(host.stores.log.list().filter((entry) => entry.kind === 'user-acted')).toHaveLength(0)

    noteAvatarUserMutation(
      runtimeKey,
      'loops:stop',
      { loopId: 'loop-billing', mode: 'now' },
      {
        caller: { kind: 'desktop' },
        clientKind: 'runtime'
      },
      undefined,
      { id: loop.id, state: 'stopped' }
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
      rpc: createFakeRpc(),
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
