// A plugin host's availability stream and agent list, one per client and kept for its life: a
// phone has no way to end just this stream. One the host refuses or ends is opened again. The list
// is read again when the stream's roster revision changes, after a reconnect or a reopened stream,
// and by itself after a read that failed.

import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  decodeAgentSessionAvailabilityFrame,
  readAgentSessionRosterRevision,
  type AgentSessionAgentAvailability
} from '../../../src/shared/agent-session-agent-availability'
import type { AgentSessionRegisteredAgent } from '../../../src/shared/agent-session-registered-agents'
import { isPluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { isMobileMethodUnavailableError } from '../transport/mobile-method-unavailable'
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
  /** Rises when a reader's copy of the roster is old: an announced change, or a new stream. */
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

// `unavailable`: the host does not serve the method; asked again only on a new connection.
type StreamState = 'closed' | 'open' | 'unavailable'

/** The state a frame leaves the stream in when the client dropped it with that frame, else null. */
function droppedStreamState(frame: unknown): Exclude<StreamState, 'open'> | null {
  if (typeof frame !== 'object' || frame === null || !('type' in frame)) {
    return null
  }
  if (frame.type === 'end') {
    return 'closed'
  }
  if (frame.type !== 'error') {
    return null
  }
  const error = 'error' in frame && typeof frame.error === 'object' ? frame.error : null
  const code = error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
  const message =
    'message' in frame && typeof frame.message === 'string' ? frame.message : undefined
  return isMobileMethodUnavailableError(code, message) ? 'unavailable' : 'closed'
}

function createFeed(client: RpcClient, hostId: string): MobileHostAgentFeed {
  let snapshot: MobileHostAgentFeedSnapshot = {
    agents: null,
    availability: null,
    rosterChanges: 0
  }
  let watching = false
  let stream: StreamState = 'closed'
  // Called for a dropped stream too, or the logical client opens it again on a path change.
  let releaseStream = (): void => {}
  let reopen: ReturnType<typeof setTimeout> | undefined
  let reopenDelay = FIRST_RETRY_MS
  let seenRevision: number | undefined
  let listedRevision: number | 'unversioned' | null = null
  let latestRead = 0
  let connected = true
  let missedChanges = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryDelay = FIRST_RETRY_MS
  let readOwed = false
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

  const stopReopen = (): void => {
    clearTimeout(reopen)
    reopen = undefined
  }

  const release = (): void => {
    const pending = releaseStream
    releaseStream = () => {}
    pending()
  }

  // An idle host sends no further frame, so a failed read can't wait for one.
  const readFailed = (): void => {
    readOwed = true
    if (connected && listeners.size > 0) {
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
    readOwed = false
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
    // A host that never had a plugin agent must not redraw every list that follows the names.
    if (
      rows.some((row) => isPluginAgentId(row.agent)) ||
      Object.keys(storedMobileHostAgents(hostId)).length > 0
    ) {
      publishMobileHostAgentRows(hostId, rows)
    }
    update({ agents: new Map(rows.map((row) => [row.agent, row])) })
    // A name that can't be stored only costs the id showing after a restart.
    await keepNames().catch(() => undefined)
  }

  const open = (): void => {
    if (stream !== 'closed' || listeners.size === 0) {
      return
    }
    stopReopen()
    stream = 'open'
    const dispose = client.subscribe('agentSession.subscribeAvailability', {}, onFrame)
    // A stream dropped inside `subscribe` is released at once.
    if (stream === 'open') {
      releaseStream = dispose
    } else {
      dispose()
    }
  }

  const streamDropped = (next: Exclude<StreamState, 'open'>): void => {
    stream = next
    release()
    missedChanges = true
    listedRevision = null
    if (next === 'closed' && connected && listeners.size > 0) {
      reopen = setTimeout(open, reopenDelay)
      reopenDelay = Math.min(reopenDelay * 2, MAX_RETRY_MS)
    }
  }

  function onFrame(raw: unknown): void {
    const dropped = droppedStreamState(raw)
    if (dropped) {
      streamDropped(dropped)
      return
    }
    const availability = decodeAgentSessionAvailabilityFrame(raw)
    if (!availability) {
      return
    }
    reopenDelay = FIRST_RETRY_MS
    const revision = readAgentSessionRosterRevision(raw)
    // A restarted host may count from the same revision, so a new stream is a change too.
    const rosterChanged = missedChanges || (seenRevision !== undefined && revision !== seenRevision)
    missedChanges = false
    seenRevision = revision
    update({ availability, rosterChanges: snapshot.rosterChanges + (rosterChanged ? 1 : 0) })
    // A failed read of this same roster waits for its retry, or frames would outrun the backoff.
    const unread = listedRevision !== (revision ?? 'unversioned')
    if (rosterChanged || unread || (readOwed && retry === undefined)) {
      void readList()
    }
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      if (!watching) {
        watching = true
        client.onStateChange((state) => {
          connected = state === 'connected'
          if (connected) {
            reopenDelay = FIRST_RETRY_MS
            open()
            return
          }
          missedChanges = true
          listedRevision = null
          // A read the old connection still answers is out of date.
          latestRead += 1
          retryDelay = FIRST_RETRY_MS
          readOwed = false
          stopRetry()
          stopReopen()
          // The next connection may reach an updated host.
          if (stream === 'unavailable') {
            stream = 'closed'
          }
        })
      }
      // A waiting reopen keeps its delay however many readers arrive.
      if (reopen === undefined) {
        open()
      }
      if (readOwed && connected && retry === undefined) {
        void readList()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          stopReopen()
          stopRetry()
        }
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
