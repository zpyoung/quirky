// A plugin host's availability stream and agent list, one per client and kept for its life: a
// phone has no way to end just this stream. The list is read again when the stream's roster
// revision changes, and after a reconnect.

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
  /** Counts the roster changes announced since the first frame, for readers holding a copy. */
  rosterChanges: number
}

export type MobileHostAgentFeed = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => MobileHostAgentFeedSnapshot
}

const STORED_KEY_PREFIX = 'quirky:plugin-agents:'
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
  const restored = loadStoredMobileHostAgents(hostId)
  const listeners = new Set<() => void>()
  const update = (next: Partial<MobileHostAgentFeedSnapshot>): void => {
    snapshot = { ...snapshot, ...next }
    for (const listener of listeners) {
      listener()
    }
  }

  async function readList(): Promise<void> {
    const read = ++latestRead
    try {
      const verdict = registeredAgentsRead.interpret(await registeredAgentsRead.request(client))
      if (read !== latestRead) {
        return
      }
      if (!verdict.accepted || !verdict.value) {
        listedRevision = null
        return
      }
      publishMobileHostAgentRows(hostId, verdict.value)
      update({ agents: new Map(verdict.value.map((row) => [row.agent, row])) })
      // Only after the restore, or this write would drop what it had not read back yet.
      await restored
      const kept = storedMobileHostAgents(hostId)
      if (Object.keys(kept).length > 0) {
        await AsyncStorage.setItem(`${STORED_KEY_PREFIX}${hostId}`, JSON.stringify(kept))
      }
    } catch {
      // The next frame asks again.
      if (read === latestRead) {
        listedRevision = null
      }
    }
  }

  const onFrame = (raw: unknown): void => {
    const availability = decodeAgentSessionAvailabilityFrame(raw)
    if (!availability) {
      return
    }
    const revision = readAgentSessionRosterRevision(raw)
    const rosterChanged = seenRevision !== undefined && revision !== seenRevision
    seenRevision = revision
    update({ availability, rosterChanges: snapshot.rosterChanges + (rosterChanged ? 1 : 0) })
    if (listedRevision !== (revision ?? 'unversioned')) {
      listedRevision = revision ?? 'unversioned'
      void readList()
    }
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      if (!opened) {
        opened = true
        // A restarted host may count from the same revision, so a new connection reads again.
        client.onStateChange((state) => {
          if (state !== 'connected') {
            listedRevision = null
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
