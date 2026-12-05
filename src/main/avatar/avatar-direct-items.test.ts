import { describe, expect, it, vi } from 'vitest'
import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import type { AvatarInboxSubscribeEvent } from '../../shared/rpc-contract/avatar-params'
import { AvatarDatabase } from './avatar-database'
import { AvatarHold } from './avatar-hold'
import { AvatarHoldFeed } from './avatar-hold-feed'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { setup } from './avatar-runtime.test-fixture'
import { createAvatarStores } from './avatar-stores'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { bindAvatarRuntime, bindAvatarStores } from '../runtime/rpc/methods/avatar'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'

// the production dispatcher and admission with only the avatar handlers registered
vi.mock('../runtime/rpc/methods', async () => ({
  ALL_RPC_METHODS: (await import('../runtime/rpc/methods/avatar')).AVATAR_METHODS
}))

function escalation(askId: string): InboxItemInput {
  return {
    kind: 'workstream-escalation',
    source: { kind: 'workstream-escalation', id: askId },
    originalText: `Worker question ${askId}`,
    floor: null,
    blocked: true,
    informational: false,
    holdKey: `wsesc:${askId}`,
    directNotice: {
      channel: 'delivery-service',
      request: { source: 'pending-ask', title: 'A worker needs you', body: askId }
    }
  }
}

/** A host whose avatar is down: no lease ever set. */
function downHost() {
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const hold = new AvatarHold({
    hostId: 'local',
    persistence: createInboxStoreHoldPersistence(stores.inbox),
    deliver: async () => true,
    hasReceipt: () => false,
    warn: () => {}
  })
  hold.start()
  return { stores, hold, feed: new AvatarHoldFeed(hold) }
}

function collect(feed: AvatarHoldFeed, after?: string) {
  const events: AvatarInboxSubscribeEvent[] = []
  const stop = feed.subscribe(after, (event) => events.push(event))
  return { events, stop }
}

function itemKeys(events: AvatarInboxSubscribeEvent[]): string[] {
  return events.flatMap((event) => (event.kind === 'item' ? [event.item.holdKey] : []))
}

function readyCursor(events: AvatarInboxSubscribeEvent[]): string {
  const ready = events.find((event) => event.kind === 'ready')
  if (ready?.kind !== 'ready') {
    throw new Error('no ready event')
  }
  return ready.cursor
}

describe('items offered while the avatar is down', () => {
  it('are recorded as direct and show in avatar.state as needing you', async () => {
    const rig = setup({ settings: { engine: { agent: 'codex', model: null } } })
    await rig.runtime.start()
    const hold = new AvatarHold({
      hostId: 'local',
      persistence: createInboxStoreHoldPersistence(rig.stores.inbox),
      deliver: async () => true,
      hasReceipt: () => false,
      warn: () => {}
    })
    hold.start()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission and avatar.state read only getRuntimeId; the bindings are keyed by this object.
    const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
    bindAvatarStores(runtime, rig.stores)
    bindAvatarRuntime(runtime, rig.runtime)

    expect(hold.offer(escalation('ask_1'))).toBe('direct')
    expect(hold.offer(escalation('ask_2'))).toBe('direct')
    const response = await new RpcDispatcher({ runtime }).dispatch(
      { id: 'rpc_1', authToken: 'token', method: 'avatar.state', params: {} },
      { caller: DESKTOP_RPC_CALLER }
    )

    expect(response).toMatchObject({
      ok: true,
      result: {
        session: { status: 'down', downReason: 'no-eligible-engine' },
        needsYou: 2,
        items: [
          expect.objectContaining({ holdKey: 'wsesc:ask_1', state: 'direct' }),
          expect.objectContaining({ holdKey: 'wsesc:ask_2', state: 'direct' })
        ]
      }
    })
  })

  it('reach the avatar host through subscribe: a snapshot, then ready, then each new item', () => {
    const { hold, feed } = downHost()
    hold.offer(escalation('ask_1'))

    const { events } = collect(feed)
    hold.offer(escalation('ask_2'))

    expect(events.map((event) => event.kind)).toEqual(['item', 'ready', 'item'])
    expect(itemKeys(events)).toEqual(['wsesc:ask_1', 'wsesc:ask_2'])
  })

  it('resume after a cursor with only the later changes, and resolution streams too', () => {
    const { hold, feed } = downHost()
    hold.offer(escalation('ask_1'))
    const first = collect(feed)
    first.stop()

    hold.offer(escalation('ask_2'))
    hold.resolveHoldKey('wsesc:ask_1')
    const resumed = collect(feed, readyCursor(first.events))

    expect(resumed.events.map((event) => event.kind)).toEqual(['item', 'item', 'ready'])
    expect(
      resumed.events.flatMap((event) =>
        event.kind === 'item' ? [[event.item.holdKey, event.item.state]] : []
      )
    ).toEqual([
      ['wsesc:ask_2', 'direct'],
      ['wsesc:ask_1', 'resolved']
    ])
  })

  it('answer a cursor from another run with a gap and a full snapshot', () => {
    const { hold, feed } = downHost()
    hold.offer(escalation('ask_1'))

    const { events } = collect(feed, 'previous-run:42')

    expect(events.map((event) => event.kind)).toEqual(['gap', 'item', 'ready'])
  })
})
