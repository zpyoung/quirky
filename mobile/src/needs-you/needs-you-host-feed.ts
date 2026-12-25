import {
  NEEDS_YOU_CAPABILITY,
  NEEDS_YOU_CHAT_PROMPTS_CAPABILITY
} from '../../../src/shared/avatar/avatar-capability'
import { ASK_REGISTRY_RUNTIME_CAPABILITY } from '../../../src/shared/fork-ask-question-tool/ask-question-capability'
import type { NeedsYouItem } from '../../../src/shared/needs-you/needs-you-types'
import { normalizeHostAppVersion } from '../transport/host-app-version'
import type { RpcClient } from '../transport/rpc-client'
import { startRuntimeStatusProbe } from '../transport/runtime-status-probe'
import type { ConnectionState } from '../transport/types'
import { readNeedsYouSnapshot } from './needs-you-operations'
import { readNeedsYouFrame, type NeedsYouFrameRead } from './needs-you-reply-schema'

/** How long a blocking item that just left stays on screen to say who answered it. */
export const NEEDS_YOU_SETTLING_MS = 6_000
const REOPEN_DELAY_MS = 2_000

/** `probing` until the host's capabilities are read; `older` is a host without the ledger. */
export type NeedsYouHostSupport = 'probing' | 'ledger' | 'older'

export type NeedsYouHostFeedState = {
  connection: ConnectionState
  support: NeedsYouHostSupport
  chatPrompts?: boolean
  /** The host's own Quirky version, for the older-host banner. */
  appVersion: string | null
  hasAskRegistry: boolean
  hostLabel: string | null
  /** True once the ledger's replay finished, so an empty list means nothing is waiting. */
  loaded: boolean
  items: readonly NeedsYouItem[]
  /** Blocking items that just ended, newest state, kept briefly so their row can say who answered. */
  settling: readonly NeedsYouItem[]
  /** When this phone last heard from the host, once the connection has dropped. */
  lastContactAt: number | null
}

export type NeedsYouHostFeed = {
  getState: () => NeedsYouHostFeedState
  subscribe: (listener: () => void) => () => void
}

const feedsByClient = new WeakMap<RpcClient, NeedsYouHostFeed>()

/**
 * One host's Needs you ledger as this phone sees it, shared by every screen that reads it. The
 * host has no needsYou unsubscribe, only socket close, so a client keeps one stream for as long as
 * it is connected rather than reopening it, and leaking it host-side, on every screen mount.
 */
export function needsYouHostFeedFor(client: RpcClient): NeedsYouHostFeed {
  const existing = feedsByClient.get(client)
  if (existing) {
    return existing
  }
  const created = createNeedsYouHostFeed(client)
  feedsByClient.set(client, created)
  return created
}

function hasEnded(item: NeedsYouItem): boolean {
  return item.state === 'resolved' || item.state === 'settled'
}

function createNeedsYouHostFeed(client: RpcClient): NeedsYouHostFeed {
  const open = new Map<string, NeedsYouItem>()
  const settling = new Map<string, { item: NeedsYouItem; expiresAt: number }>()
  const listeners = new Set<() => void>()
  let state: NeedsYouHostFeedState = {
    connection: client.getState(),
    support: 'probing',
    appVersion: null,
    hasAskRegistry: false,
    hostLabel: null,
    loaded: false,
    items: [],
    settling: [],
    lastContactAt: null
  }
  let cursor: string | null = null
  // Ids the current cursor-less replay has named; whatever it did not name has since left.
  let replaySeen: Set<string> | null = null
  let closeStream: (() => void) | null = null
  let stopProbe: (() => void) | null = null
  let stopStateWatch: (() => void) | null = null
  let reopenTimer: ReturnType<typeof setTimeout> | null = null
  let pruneTimer: ReturnType<typeof setTimeout> | null = null
  // Bumped on every connection change so a late snapshot never lands on a newer connection.
  let generation = 0
  // A repeated `connected` must not tear down a stream that is already running.
  let sessionOpen = false

  const publish = (patch: Partial<NeedsYouHostFeedState> = {}): void => {
    state = {
      ...state,
      ...patch,
      items: [...open.values()],
      settling: [...settling.values()].map((entry) => entry.item)
    }
    for (const listener of listeners) {
      listener()
    }
  }

  const pruneSettling = (): void => {
    pruneTimer = null
    const now = Date.now()
    for (const [id, entry] of settling) {
      if (entry.expiresAt <= now) {
        settling.delete(id)
      }
    }
    publish()
    scheduleSettlingPrune()
  }

  function scheduleSettlingPrune(): void {
    if (pruneTimer !== null || settling.size === 0) {
      return
    }
    const next = Math.min(...[...settling.values()].map((entry) => entry.expiresAt))
    pruneTimer = setTimeout(pruneSettling, Math.max(0, next - Date.now()))
  }

  const applyItem = (item: NeedsYouItem): void => {
    if (!hasEnded(item)) {
      open.set(item.id, item)
      settling.delete(item.id)
      return
    }
    const wasOpen = open.delete(item.id)
    const shown = settling.get(item.id)
    // a host sends an ended item again when its answer is picked up; that must not revive the row
    if (item.group !== 'blocking' || (!wasOpen && !shown)) {
      return
    }
    settling.set(item.id, {
      item,
      expiresAt: shown?.expiresAt ?? Date.now() + NEEDS_YOU_SETTLING_MS
    })
    scheduleSettlingPrune()
  }

  const replaceOpen = (items: readonly NeedsYouItem[]): void => {
    open.clear()
    for (const item of items) {
      if (!hasEnded(item)) {
        open.set(item.id, item)
      }
    }
  }

  function openStream(): void {
    closeStream?.()
    replaySeen = cursor === null ? new Set() : null
    closeStream = client.subscribe(
      'needsYou.subscribe',
      cursor === null ? {} : { after: cursor },
      onFrame
    )
  }

  function refetchThenReopen(): void {
    const run = generation
    void readNeedsYouSnapshot(client).then((snapshot) => {
      if (run !== generation) {
        return
      }
      if (snapshot.kind === 'answered') {
        replaceOpen(snapshot.items)
        publish({ hostLabel: snapshot.hostLabel ?? state.hostLabel })
      }
      openStream()
    })
  }

  function onFrame(data: unknown): void {
    const frame: NeedsYouFrameRead | null = readNeedsYouFrame(data)
    if (frame === null) {
      return
    }
    switch (frame.type) {
      case 'item':
        cursor = frame.cursor
        replaySeen?.add(frame.item.id)
        applyItem(frame.item)
        if (replaySeen === null) {
          publish()
        }
        return
      case 'ready':
        cursor = frame.cursor
        if (replaySeen !== null) {
          for (const id of open.keys()) {
            if (!replaySeen.has(id)) {
              open.delete(id)
            }
          }
          replaySeen = null
        }
        publish({ loaded: true })
        return
      case 'gap':
        cursor = null
        closeStream?.()
        closeStream = null
        refetchThenReopen()
        return
      case 'end':
        closeStream = null
        if (state.connection === 'connected' && state.support === 'ledger') {
          reopenTimer = setTimeout(openStream, REOPEN_DELAY_MS)
        }
        return
      case 'error':
        // a host that advertises the ledger but refuses this phone reads like an older host
        closeStream = null
        publish({ support: 'older' })
        return
    }
  }

  function beginLedger(): void {
    const run = generation
    void readNeedsYouSnapshot(client).then((snapshot) => {
      if (run !== generation || snapshot.kind !== 'answered') {
        return
      }
      // the stream's replay is authoritative once it lands; the snapshot only fills the wait
      if (!state.loaded) {
        for (const item of snapshot.items) {
          applyItem(item)
        }
      }
      publish({ hostLabel: snapshot.hostLabel ?? state.hostLabel })
    })
    openStream()
  }

  function endSession(): void {
    sessionOpen = false
    generation += 1
    stopProbe?.()
    stopProbe = null
    closeStream?.()
    closeStream = null
    replaySeen = null
    if (reopenTimer !== null) {
      clearTimeout(reopenTimer)
      reopenTimer = null
    }
  }

  function onConnectionState(next: ConnectionState): void {
    if (next === 'connected' && sessionOpen) {
      return
    }
    endSession()
    if (next !== 'connected') {
      const wasConnected = state.connection === 'connected'
      publish({
        connection: next,
        loaded: false,
        lastContactAt: wasConnected
          ? (client.getLastInboundAt?.() ?? Date.now())
          : (state.lastContactAt ?? client.getLastConnectedAt())
      })
      return
    }
    sessionOpen = true
    publish({ connection: next, lastContactAt: null })
    stopProbe = startRuntimeStatusProbe(client, (status) => {
      const capabilities = status?.capabilities ?? []
      const ledger = capabilities.includes(NEEDS_YOU_CAPABILITY)
      publish({
        support: ledger ? 'ledger' : 'older',
        chatPrompts: capabilities.includes(NEEDS_YOU_CHAT_PROMPTS_CAPABILITY),
        appVersion: normalizeHostAppVersion(status?.appVersion),
        hasAskRegistry: capabilities.includes(ASK_REGISTRY_RUNTIME_CAPABILITY)
      })
      if (ledger) {
        beginLedger()
      }
    })
  }

  const start = (): void => {
    if (stopStateWatch) {
      return
    }
    stopStateWatch = client.onStateChange(onConnectionState)
    onConnectionState(client.getState())
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      start()
      return () => {
        listeners.delete(listener)
      }
    }
  }
}
