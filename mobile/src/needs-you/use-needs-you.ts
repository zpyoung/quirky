import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { hostAskStreamFor } from '../ask/host-ask-stream'
import { loadHostCatalog } from '../transport/host-store'
import type { RpcClient } from '../transport/rpc-client'
import { useAllHostClients } from '../transport/use-all-host-clients'
import type { HostCatalogEntry } from '../transport/types'
import { recordNeedsYouCapability } from './needs-you-capable-hosts'
import { needsYouHostFeedFor, type NeedsYouHostFeedState } from './needs-you-host-feed'
import {
  answerNeedsYouItem,
  cancelNeedsYouItem,
  clearNeedsYouUpdates,
  type NeedsYouActionOutcome,
  type NeedsYouAnswer
} from './needs-you-operations'
import {
  buildNeedsYouView,
  EMPTY_NEEDS_YOU_VIEW,
  type NeedsYouHostInput,
  type NeedsYouItemRow,
  type NeedsYouOlderAskRow,
  type NeedsYouView
} from './needs-you-view'
import {
  answerOlderHostAsk,
  olderHostAsks,
  type OlderHostAskAnswerOutcome
} from './older-host-asks'

const NOW_REFRESH_MS = 30_000
const NO_ASKS = [] as const

const NO_HOSTS_VIEW: NeedsYouView = { ...EMPTY_NEEDS_YOU_VIEW, loading: false }

const UNREACHABLE_OUTCOME = {
  kind: 'failed',
  message: 'This host is out of reach. Try again when it reconnects.'
} as const

const NO_CONTACT_FEED: NeedsYouHostFeedState = {
  connection: 'disconnected',
  support: 'probing',
  appVersion: null,
  hasAskRegistry: false,
  hostLabel: null,
  loaded: false,
  items: [],
  settling: [],
  lastContactAt: null
}

export type NeedsYouController = {
  view: NeedsYouView
  /** Epoch ms the wait labels are measured against; refreshed every 30 s. */
  now: number
  answer: (row: NeedsYouItemRow, answer: NeedsYouAnswer) => Promise<NeedsYouActionOutcome>
  cancel: (row: NeedsYouItemRow) => Promise<NeedsYouActionOutcome>
  /** Done on one update, or Clear all on every host's updates. Resolves to an error message, or null. */
  clearUpdates: (target: NeedsYouItemRow | 'all') => Promise<string | null>
  answerOlderAsk: (
    row: NeedsYouOlderAskRow,
    value: string | boolean
  ) => Promise<OlderHostAskAnswerOutcome>
}

type ClientEntry = { hostId: string; client: RpcClient }

/** Keeps the previous array while the same clients are held, so effects keyed on it don't churn. */
function useStableClients<Entry extends ClientEntry>(clients: readonly Entry[]): readonly Entry[] {
  const held = useRef(clients)
  const unchanged =
    held.current.length === clients.length &&
    clients.every(
      (entry, index) =>
        held.current[index]?.hostId === entry.hostId && held.current[index]?.client === entry.client
    )
  if (!unchanged) {
    held.current = clients
  }
  return held.current
}

type Store = { subscribe: (listener: () => void) => () => void }

function subscribeToAll(stores: readonly Store[], listener: () => void): () => void {
  const stops = stores.map((store) => store.subscribe(listener))
  return () => {
    for (const stop of stops) {
      stop()
    }
  }
}

function useHostCatalog(
  pairedHostIds: readonly string[]
): ReadonlyMap<string, HostCatalogEntry> | null {
  const [catalog, setCatalog] = useState<ReadonlyMap<string, HostCatalogEntry> | null>(null)
  useEffect(() => {
    let stale = false
    void loadHostCatalog()
      .catch(() => [])
      .then((entries) => {
        if (!stale) {
          setCatalog(new Map(entries.map((entry) => [entry.id, entry])))
        }
      })
    return () => {
      stale = true
    }
  }, [pairedHostIds])
  return catalog
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), NOW_REFRESH_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}

/**
 * Everything waiting on you across the paired hosts as one list: each host's ledger stream, or its
 * pending asks when it has no ledger, with the actions the rows take. `connect: false` only reads
 * hosts the app already holds a client for, which is what the tab bar's badge on other screens
 * needs; the Needs you screens connect every paired host.
 */
export function useNeedsYou(
  pairedHostIds: readonly string[],
  options: { connect: boolean } = { connect: true }
): NeedsYouController {
  const { connect } = options
  const hostIds = useMemo(() => [...pairedHostIds], [pairedHostIds])
  const clients = useStableClients(
    useAllHostClients(hostIds, connect ? undefined : { autoConnectHostIds: [] })
  )
  const catalog = useHostCatalog(pairedHostIds)
  const now = useNow()
  const [version, setVersion] = useState(0)

  const askHostKey = clients
    .filter((entry) => {
      const feed = needsYouHostFeedFor(entry.client).getState()
      return feed.support === 'older' && feed.hasAskRegistry
    })
    .map((entry) => entry.hostId)
    .join(',')

  useEffect(
    () =>
      subscribeToAll(
        clients.map((entry) => needsYouHostFeedFor(entry.client)),
        () => setVersion((value) => value + 1)
      ),
    [clients]
  )

  useEffect(() => {
    const askHosts = new Set(askHostKey.split(',').filter((id) => id !== ''))
    return subscribeToAll(
      clients
        .filter((entry) => askHosts.has(entry.hostId))
        .map((entry) => hostAskStreamFor(entry.client)),
      () => setVersion((value) => value + 1)
    )
  }, [clients, askHostKey])

  const inputs = useMemo<NeedsYouHostInput[]>(() => {
    // `version` is the store tick: the feeds and ask streams are external, so it keys the reads
    void version
    const heldInputs = clients.map((entry): NeedsYouHostInput => {
      const feed = needsYouHostFeedFor(entry.client).getState()
      const askStream =
        feed.support === 'older' && feed.hasAskRegistry ? hostAskStreamFor(entry.client) : null
      const hostEntry = catalog?.get(entry.hostId)
      return {
        hostId: entry.hostId,
        name: hostEntry?.name ?? feed.hostLabel ?? entry.hostId,
        lastConnectedAt: hostEntry?.lastConnected ?? null,
        feed,
        olderAsks:
          askStream?.isSupported() === true
            ? olderHostAsks(entry.hostId, askStream.getState())
            : NO_ASKS
      }
    })
    if (!connect || catalog === null) {
      return heldInputs
    }
    const held = new Set(clients.map((entry) => entry.hostId))
    const unreached = hostIds.flatMap((hostId): NeedsYouHostInput[] => {
      const hostEntry = catalog.get(hostId)
      return held.has(hostId) || hostEntry === undefined
        ? []
        : [
            {
              hostId,
              name: hostEntry.name,
              lastConnectedAt: hostEntry.lastConnected,
              feed: NO_CONTACT_FEED,
              olderAsks: NO_ASKS
            }
          ]
    })
    return [...heldInputs, ...unreached]
  }, [clients, catalog, connect, hostIds, version])

  const view = useMemo(() => {
    if (hostIds.length === 0) {
      return NO_HOSTS_VIEW
    }
    const built = inputs.length === 0 ? EMPTY_NEEDS_YOU_VIEW : buildNeedsYouView(inputs, now)
    return {
      ...built,
      multiHost: hostIds.length > 1,
      loading: built.loading || (connect && catalog === null)
    }
  }, [hostIds, inputs, now, connect, catalog])

  const supportKey = inputs
    .map(
      (input) =>
        `${input.hostId}:${input.feed.connection === 'connected' ? input.feed.support : 'unknown'}`
    )
    .join('|')
  useEffect(() => {
    for (const input of inputs) {
      if (input.feed.connection === 'connected' && input.feed.support !== 'probing') {
        recordNeedsYouCapability(input.hostId, input.feed.support === 'ledger')
      }
    }
    // `inputs` changes on every store tick; capability only changes with `supportKey`
  }, [supportKey])

  const clientFor = useCallback(
    (hostId: string): RpcClient | null =>
      clients.find((entry) => entry.hostId === hostId)?.client ?? null,
    [clients]
  )
  const answer = useCallback(
    async (row: NeedsYouItemRow, reply: NeedsYouAnswer) => {
      const client = clientFor(row.hostId)
      return client === null ? UNREACHABLE_OUTCOME : answerNeedsYouItem(client, row.item.id, reply)
    },
    [clientFor]
  )
  const cancel = useCallback(
    async (row: NeedsYouItemRow) => {
      const client = clientFor(row.hostId)
      return client === null ? UNREACHABLE_OUTCOME : cancelNeedsYouItem(client, row.item.id)
    },
    [clientFor]
  )
  const clearUpdates = useCallback(
    async (target: NeedsYouItemRow | 'all'): Promise<string | null> => {
      const hostsWithUpdates =
        target === 'all' ? [...new Set(view.updates.map((row) => row.hostId))] : [target.hostId]
      const outcomes = await Promise.all(
        hostsWithUpdates.map((hostId) => {
          const client = clientFor(hostId)
          if (client === null) {
            return Promise.resolve({
              kind: 'failed' as const,
              message: UNREACHABLE_OUTCOME.message
            })
          }
          return clearNeedsYouUpdates(
            client,
            target === 'all' ? { all: true } : { itemIds: [target.item.id] }
          )
        })
      )
      const failed = outcomes.find((outcome) => outcome.kind !== 'cleared')
      if (failed === undefined) {
        return null
      }
      return failed.kind === 'failed' ? failed.message : 'This host cannot clear updates.'
    },
    [clientFor, view.updates]
  )
  const answerOlderAsk = useCallback(
    async (
      row: NeedsYouOlderAskRow,
      value: string | boolean
    ): Promise<OlderHostAskAnswerOutcome> => {
      const client = clientFor(row.hostId)
      return client === null
        ? { kind: 'failed', message: UNREACHABLE_OUTCOME.message }
        : answerOlderHostAsk(client, row.ask, value)
    },
    [clientFor]
  )

  return { view, now, answer, cancel, clearUpdates, answerOlderAsk }
}
