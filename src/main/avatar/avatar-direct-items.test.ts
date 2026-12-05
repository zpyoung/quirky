import { describe, expect, it } from 'vitest'
import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import type { AvatarInboxSubscribeEvent } from '../../shared/rpc-contract/avatar-params'
import { AvatarDatabase } from './avatar-database'
import { AvatarHold } from './avatar-hold'
import { AvatarHoldFeed } from './avatar-hold-feed'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { createAvatarStores } from './avatar-stores'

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
  it('are recorded as direct in the inbox table the avatar state reads', () => {
    const { stores, hold } = downHost()

    expect(hold.offer(escalation('ask_1'))).toBe('direct')
    expect(hold.offer(escalation('ask_2'))).toBe('direct')

    expect(stores.inbox.listByState(['direct']).map((item) => item.holdKey)).toEqual([
      'wsesc:ask_1',
      'wsesc:ask_2'
    ])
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
