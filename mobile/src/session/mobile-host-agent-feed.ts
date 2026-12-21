// A plugin host's availability stream and agent list, one per client and kept for its life: a
// phone has no way to end just this stream. The list is read again when the stream's roster
// revision changes, after a reconnect, and by itself after a read that failed.

import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  decodeAgentSessionAvailabilityFrame,
  readAgentSessionRosterRevision,
  type AgentSessionAgentAvailability
} from '../../../src/shared/agent-session-agent-availability'
import type { AgentSessionRegisteredAgent } from '../../../src/shared/agent-session-registered-agents'
import type { RpcClient } from '../transport/rpc-client'
import {
  publishMobileHostAgentRows,
  restoreStoredMobileHostAgents,
  storedMobileHostAgents
} from './mobile-host-agent-directory'
import { registeredAgentsRead } from './mobile-registered-agents-operations'

export type MobileHostAgentFeedSnapshot = {
  /** The agents the host listed; null until a list has been read. */
  agents: ReadonlyMap<string, AgentSessionRegisteredAgent> | null
  availability: ReadonlyMap<string, AgentSessionAgentAvailability> | null
  /** Rises when a reader's copy of the roster is old: an announced change, or a new connection. */
  rosterChanges: number
}

export type MobileHostAgentFeed = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => MobileHostAgentFeedSnapshot
}

const STORED_KEY_PREFIX = 'quirky:plugin-agents:'
const FIRST_RETRY_MS = 1_000
const MAX_RETRY_MS = 30_000
const feeds = new WeakMap<RpcClient, MobileHostAgentFeed>()

/** Brings back what was kept about a host's agents, for those it no longer lists. */
export async function loadStoredMobileHostAgents(hostId: string): Promise<void> {
  try {
    const stored: unknown = JSON.parse(
      (await AsyncStorage.getItem(`${STORED_KEY_PREFIX}${hostId}`)) ?? 'null'
    )
    if (typeof stored === 'object' && stored !== null) {
      restoreStoredMobileHostAgents(hostId, { ...stored })
    }
  } catch {
    // An unreadable entry only costs a name: the id shows until the host lists it.
  }
}

function createFeed(client: RpcClient, hostId: string): MobileHostAgentFeed {
  let snapshot: MobileHostAgentFeedSnapshot = {
    agents: null,
    availability: null,
    rosterChanges: 0
  }
  let opened = false
  let seenRevision: number | undefined
  let listedRevision: number | 'unversioned' | null = null
  let latestRead = 0
  let connected = true
  let newConnection = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryDelay = FIRST_RETRY_MS
  const restored = loadStoredMobileHostAgents(hostId)
  const listeners = new Set<() => void>()
  const update = (next: Partial<MobileHostAgentFeedSnapshot>): void => {
    snapshot = { ...snapshot, ...next }
    for (const listener of listeners) {
      listener()
    }
  }

  const stopRetry = (): void => {
    clearTimeout(retry)
    retry = undefined
  }

  // An idle host sends no further frame, so a failed read can't wait for one.
  const readFailed = (): void => {
    listedRevision = null
    if (connected) {
      retry = setTimeout(() => void readList(), retryDelay)
      retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS)
    }
  }

  async function keepNames(): Promise<void> {
    // Only after the restore, or this write would drop what it had not read back yet.
    await restored
    const kept = storedMobileHostAgents(hostId)
    if (Object.keys(kept).length > 0) {
      await AsyncStorage.setItem(`${STORED_KEY_PREFIX}${hostId}`, JSON.stringify(kept))
    }
  }

  async function readList(): Promise<void> {
    stopRetry()
    const read = ++latestRead
    listedRevision = seenRevision ?? 'unversioned'
    let rows: AgentSessionRegisteredAgent[] | null = null
    try {
      const verdict = registeredAgentsRead.interpret(await registeredAgentsRead.request(client))
      rows = verdict.accepted ? verdict.value : null
    } catch {
      // Counted as a failed read below.
    }
    if (read !== latestRead) {
      return
    }
    if (!rows) {
      readFailed()
      return
    }
    retryDelay = FIRST_RETRY_MS
    publishMobileHostAgentRows(hostId, rows)
    update({ agents: new Map(rows.map((row) => [row.agent, row])) })
    // A name that can't be stored only costs the id showing after a restart.
    await keepNames().catch(() => undefined)
  }

  const onFrame = (raw: unknown): void => {
    const availability = decodeAgentSessionAvailabilityFrame(raw)
    if (!availability) {
      return
    }
    const revision = readAgentSessionRosterRevision(raw)
    // A restarted host may count from the same revision, so a new connection is a change too.
    const rosterChanged = newConnection || (seenRevision !== undefined && revision !== seenRevision)
    newConnection = false
    seenRevision = revision
    update({ availability, rosterChanges: snapshot.rosterChanges + (rosterChanged ? 1 : 0) })
    if (listedRevision !== (revision ?? 'unversioned')) {
      void readList()
    }
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      if (!opened) {
        opened = true
        client.onStateChange((state) => {
          connected = state === 'connected'
          if (!connected) {
            newConnection = true
            listedRevision = null
            // A read the old connection still answers is out of date.
            latestRead += 1
            retryDelay = FIRST_RETRY_MS
            stopRetry()
          }
        })
        client.subscribe('agentSession.subscribeAvailability', {}, onFrame)
      }
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot
  }
}

export function mobileHostAgentFeed(client: RpcClient, hostId: string): MobileHostAgentFeed {
  let feed = feeds.get(client)
  if (!feed) {
    feed = createFeed(client, hostId)
    feeds.set(client, feed)
  }
  return feed
}
