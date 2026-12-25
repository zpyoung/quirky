import { useEffect, useState } from 'react'
import type { NeedsYouItem } from '../../src/shared/needs-you/needs-you-types'
import { needsYouHostFeedFor } from '../src/needs-you/needs-you-host-feed'
import { answerNeedsYouItem, cancelNeedsYouItem } from '../src/needs-you/needs-you-operations'
import { buildNeedsYouView } from '../src/needs-you/needs-you-view'
import { NeedsYouSections } from '../src/needs-you/NeedsYouSections'
import { createNeedsYouDeliveryHosts } from './needs-you-delivery-host'

function subscribeToAll(
  hosts: ReturnType<typeof createNeedsYouDeliveryHosts>,
  listener: () => void
): () => void {
  const stops = hosts.map((host) => needsYouHostFeedFor(host.client).subscribe(listener))
  return () => {
    for (const stop of stops) {
      stop()
    }
  }
}

/**
 * The real Needs you list over three scripted hosts: the app's host feed, view builder, rows and
 * answer call, without its pairing store.
 */
export function NeedsYouDeliveryScene() {
  const [hosts] = useState(createNeedsYouDeliveryHosts)
  // an ended row leaves after 6 s, sooner than the emulator's tree dump can be relied on
  const [ended] = useState(() => new Map<string, NeedsYouItem>())
  const [, setVersion] = useState(0)
  const [now] = useState(() => Date.now())

  useEffect(() => subscribeToAll(hosts, () => setVersion((version) => version + 1)), [hosts])

  const view = buildNeedsYouView(
    hosts.map((host, index) => {
      const feed = needsYouHostFeedFor(host.client).getState()
      for (const item of feed.settling) {
        ended.set(item.id, item)
      }
      return {
        hostId: host.id,
        name: host.name,
        lastConnectedAt: null,
        feed: index === 0 ? { ...feed, settling: [...ended.values()] } : feed,
        olderAsks: []
      }
    }),
    now
  )
  const clientFor = (hostId: string) =>
    (hosts.find((host) => host.id === hostId) ?? hosts[0]).client

  return (
    <NeedsYouSections
      variant="tab"
      onOpenSource={() => {}}
      controller={{
        view,
        now,
        answer: (row, reply) => answerNeedsYouItem(clientFor(row.hostId), row.item.id, reply),
        cancel: (row) => cancelNeedsYouItem(clientFor(row.hostId), row.item.id),
        clearUpdates: async () => null,
        answerOlderAsk: async () => ({ kind: 'answered' })
      }}
    />
  )
}
