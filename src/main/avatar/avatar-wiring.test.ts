import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { InboxBatch } from '../../shared/avatar/avatar-types'
import { getDefaultSettings } from '../../shared/constants'
import { notifyLoop } from '../fork-loops/loop-notify'
import type * as NativeNotificationDelivery from '../ipc/native-notification-delivery'
import type * as NotificationDeliveryService from '../notifications/notification-delivery-service'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { bindAvatarStores } from '../runtime/rpc/methods/avatar'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'
import { avatarHoldFor, bindAvatarUserMethods, createAvatarAuthority } from './avatar-authority'
import { dispatchAvatarBatchNotice } from './avatar-batch-notice'
import type { AvatarTurnContext } from './avatar-gate-contract'
import { AvatarDatabase } from './avatar-database'
import { AvatarHold, setAvatarHold } from './avatar-hold'
import {
  createDeliveryStoreReceipts,
  createInboxStoreHoldPersistence
} from './avatar-hold-persistence'
import { AvatarInbox } from './avatar-inbox'
import { AvatarPass } from './avatar-pass'
import { AvatarPresence } from './avatar-presence'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import { createAvatarStores } from './avatar-stores'

const boundary = vi.hoisted(() => {
  const siteNotices: unknown[] = []
  const dispatched: unknown[] = []
  return { siteNotices, dispatched }
})

// the two notification boundaries: a site's own native notice, and the delivery service a pass dispatches to
vi.mock('electron', () => ({
  app: { once: () => undefined },
  Notification: { isSupported: () => true }
}))
vi.mock('../ipc/native-notification-delivery', async (importOriginal) => ({
  ...(await importOriginal<typeof NativeNotificationDelivery>()),
  deliverNativeNotification: (request: unknown) => {
    boundary.siteNotices.push(request)
  }
}))
vi.mock('../notifications/notification-delivery-service', async (importOriginal) => ({
  ...(await importOriginal<typeof NotificationDeliveryService>()),
  getActiveNotificationDeliveryService: () => ({
    dispatch: (request: unknown) => {
      boundary.dispatched.push(request)
      return { delivered: true }
    }
  })
}))

// the production dispatcher, admission and avatar handlers, without loading every other method
vi.mock('../runtime/rpc/methods', async () => ({
  ALL_RPC_METHODS: (await import('../runtime/rpc/methods/avatar')).AVATAR_METHODS
}))

const AVATAR_SESSION_ID = 'agent-session-0123456789abcdef0123456789abcdef'

function createWiring() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: avatar.log and admission read only getRuntimeId; the other services are never reached.
  const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  bindAvatarStores(runtime, stores)
  stores.log.append({ kind: 'up', target: null, body: { marker: 'wiring' } })
  const session = {
    currentSessionId: (): string | null => AVATAR_SESSION_ID,
    currentTurn: () => null
  }
  const { gate } = createAvatarAuthority({
    runtime,
    stores,
    userDataPath: '/nonexistent/avatar-wiring-test',
    session,
    hold: avatarHoldFor(runtime).port
  })
  setAvatarSessionIdProvider(() => session.currentSessionId())
  return { runtime, gate, stores }
}

describe('avatar wiring: gate dispatch against the RPC boundary', () => {
  afterEach(() => {
    setAvatarSessionIdProvider(null)
    setAvatarHold(null)
    boundary.siteNotices.length = 0
    boundary.dispatched.length = 0
  })

  it("admits the gate's in-process dispatch as the registered avatar and reaches the method", async () => {
    const { gate } = createWiring()

    const { result } = await gate.invoke(AVATAR_SESSION_ID, { verb: 'avatar.log', args: {} })

    expect(result).toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ body: { marker: 'wiring' } })])
    })
  })

  it("refuses the same method over a socket when the request names the avatar's session", async () => {
    const { runtime } = createWiring()
    const socket = new RpcDispatcher({ runtime })
    const request = { id: 'rpc_1', authToken: 'token', method: 'avatar.log', params: {} }

    const claimed = await socket.dispatch({
      ...request,
      caller: { agentSessionId: AVATAR_SESSION_ID }
    })
    const unclaimed = await socket.dispatch(request)

    expect(claimed).toMatchObject({ ok: false, error: { code: 'caller_not_allowed' } })
    expect(unclaimed).toMatchObject({ ok: true })
  })

  it('serves a stored check to you through avatar.checkGet, and to nobody else', async () => {
    const { runtime, stores } = createWiring()
    const socket = new RpcDispatcher({ runtime })
    const check = stores.checks.record({
      sessionId: AVATAR_SESSION_ID,
      turnId: 'turn-1',
      verb: 'hostedReview.show',
      target: null,
      facts: { label: 'PR #418', state: 'open' }
    })
    const checkGet = (checkId: string) => ({
      id: 'rpc_1',
      authToken: 'token',
      method: 'avatar.checkGet',
      params: { checkId }
    })

    const desktop = await socket.dispatch(checkGet(check.id), { caller: DESKTOP_RPC_CALLER })
    const unknown = await socket.dispatch(checkGet('chk_missing'), { caller: DESKTOP_RPC_CALLER })
    const agentCli = await socket.dispatch(checkGet(check.id))

    expect(desktop).toMatchObject({ ok: true, result: { check } })
    expect(unknown).toMatchObject({ ok: true, result: { check: null } })
    expect(agentCli).toMatchObject({
      ok: false,
      error: { code: 'unauthorized', data: { reason: 'caller_not_allowed' } }
    })
  })

  it('lets only you confirm a rule the avatar proposed (SC-8)', async () => {
    const { runtime, stores } = createWiring()
    bindAvatarUserMethods(runtime, {
      stores,
      userDataPath: () => '/nonexistent/avatar-wiring-test'
    })
    const socket = new RpcDispatcher({ runtime })
    const proposed = stores.rules.add(
      {
        text: 'merge when green',
        kind: 'judgment',
        action: null,
        scope: { kind: 'global', id: null }
      },
      'avatar'
    )
    const confirm = {
      id: 'rpc_1',
      authToken: 'token',
      method: 'avatar.ruleConfirm',
      params: { ruleId: proposed.id }
    }

    const agentCli = await socket.dispatch(confirm)
    expect(agentCli).toMatchObject({ ok: false, error: { data: { reason: 'caller_not_allowed' } } })
    expect(stores.rules.get(proposed.id)?.state).toBe('proposed')

    const desktop = await socket.dispatch(confirm, { caller: DESKTOP_RPC_CALLER })
    expect(desktop).toMatchObject({ ok: true, result: { rule: { state: 'active' } } })
  })

  it('holds an offer at a site while the lease is live, wakes the inbox, and passes one batch notice with receipts', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hold port, admission and the gate's in-host verbs read only getRuntimeId.
    const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
    const stores = createAvatarStores(new AvatarDatabase(':memory:'))
    const noTimer = () => () => undefined
    const hold = new AvatarHold({
      hostId: AVATAR_LOCAL_HOST_ID,
      persistence: createInboxStoreHoldPersistence(stores.inbox),
      deliver: async () => true,
      hasReceipt: (itemId) => createDeliveryStoreReceipts(stores.deliveries).has(itemId),
      setTimer: noTimer
    })
    setAvatarHold(hold)
    avatarHoldFor(runtime).attach(hold)
    const woken: InboxBatch[] = []
    const inbox = new AvatarInbox({
      stores,
      wake: (batch) => woken.push(batch) > 0,
      setTimer: noTimer
    })
    hold.onItem((item) => inbox.add(item))
    let turn: AvatarTurnContext | null = null
    const session = {
      currentSessionId: (): string | null => AVATAR_SESSION_ID,
      currentTurn: () => turn
    }
    const pass = new AvatarPass({
      stores,
      hold: avatarHoldFor(runtime).port,
      notify: dispatchAvatarBatchNotice,
      dismiss: () => undefined
    })
    const { gate } = createAvatarAuthority({
      runtime,
      stores,
      userDataPath: '/nonexistent/avatar-wiring-test',
      session,
      hold: avatarHoldFor(runtime).port,
      pass: (args) => pass.pass(args)
    })
    const presence = new AvatarPresence({
      localHold: () => hold,
      remote: { setPresent: () => undefined },
      release: { setPresent: () => undefined },
      avatarHostId: () => 'runtime-test',
      setTimer: noTimer
    })
    const defaults = getDefaultSettings('/nonexistent/home')
    const settings = { ...defaults, notifications: { ...defaults.notifications, enabled: true } }
    const store = { getSettings: () => settings }
    const loop = { id: 'loop-billing', name: 'billing', worktreeId: 'repo::/work/billing' }

    notifyLoop(store, loop, 'paused')
    expect(boundary.siteNotices).toHaveLength(1)

    presence.setPresent(true)
    notifyLoop(store, loop, 'needs-you', 'waiting on a schema answer')

    expect(boundary.siteNotices).toHaveLength(1)
    expect(woken).toHaveLength(1)
    const [item] = woken[0].items
    expect(item).toMatchObject({ holdKey: 'loop:loop-billing:needs-you', state: 'held' })

    turn = {
      turnId: 'turn-1',
      origin: 'inbox',
      batchId: woken[0].batchId,
      userText: null,
      screenContext: null,
      batchTargetKeys: []
    }
    const { result } = await gate.invoke(AVATAR_SESSION_ID, {
      verb: 'avatar_pass',
      args: { itemIds: [item.id] }
    })

    const { batchId } = z.object({ batchId: z.string() }).parse(result)
    const notificationId = `avatar:batch:${batchId}`
    expect(boundary.dispatched).toEqual([
      expect.objectContaining({ source: 'avatar', notificationId, title: '1 needs you' })
    ])
    expect(stores.deliveries.receipt(item.id)).toMatchObject({ channel: 'batch', notificationId })
    expect(stores.inbox.get(item.id)).toMatchObject({ state: 'batched', batchId })
  })
})
