import type { PtyDataEvent } from '../providers/pty-provider-events'
import type { PtyProcessInfo } from '../providers/pty-process-info'
import { STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION } from './daemon-protocol-version'
import type { HandoffClient, HandoffSession } from './daemon-client-handoff'
import type { DaemonPtyAdapter } from './daemon-pty-adapter'

export type HandoffAdapterSurface = Pick<
  DaemonPtyAdapter,
  'spawn' | 'write' | 'writeWithSettlement' | 'onData' | 'protocolVersion' | 'detachSession'
>

export type DaemonHandoffClient = HandoffClient & {
  /** Stops the sequence tracking subscription; the attachment itself is untouched. */
  dispose(): void
}

export type DaemonHandoffClientDeps = {
  /** Overrides the adapter's own non-killing `detachSession`. */
  detachSession?: (id: string) => void
}

/** Whether the daemon behind this adapter honors `attachOnly` without creating a process. */
export function daemonSupportsAttachOnly(adapter: Pick<HandoffAdapterSurface, 'protocolVersion'>) {
  return adapter.protocolVersion >= STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION
}

/**
 * Presents a live daemon PTY adapter as a handoff client without changing it. The confirmed
 * sequence is the highest `seq` this wrapper has seen on the adapter's stream for a session,
 * seeded from the attach boundary so a quiet session still has a cursor.
 */
export function createDaemonHandoffClient(
  adapter: HandoffAdapterSurface,
  deps: DaemonHandoffClientDeps = {}
): DaemonHandoffClient {
  const confirmed = new Map<string, number>()
  const stopTracking = adapter.onData((event) => {
    if (event.seq !== undefined) {
      confirmed.set(event.id, Math.max(confirmed.get(event.id) ?? event.seq, event.seq))
    }
  })
  return {
    async spawn(opts) {
      const result = await adapter.spawn({
        sessionId: opts.sessionId,
        cols: opts.cols,
        rows: opts.rows,
        attachOnly: opts.attachOnly,
        expectedIncarnationId: opts.expectedIncarnationId,
        expectedIncarnationIsAuthoritative: opts.expectedIncarnationIsAuthoritative
      })
      const cursor = result.providerSequence
      if (cursor) {
        const known = confirmed.get(result.id)
        confirmed.set(
          result.id,
          cursor.generation === 'continued' && known !== undefined
            ? Math.max(known, cursor.value)
            : cursor.value
        )
      }
      return result
    },
    write: (id, data) => adapter.write(id, data),
    writeWithSettlement: (id, data) => adapter.writeWithSettlement(id, data),
    onData(callback: (payload: PtyDataEvent) => void) {
      return adapter.onData((event) => callback(event))
    },
    getConfirmedSequence: (id) => confirmed.get(id) ?? null,
    detach(id) {
      if (deps.detachSession) {
        deps.detachSession(id)
      } else {
        adapter.detachSession(id)
      }
      confirmed.delete(id)
    },
    dispose: stopTracking
  }
}

export type HandoffSessionSources = {
  /** Live sessions as the owning daemon inventory reports them. */
  processes: readonly Pick<PtyProcessInfo, 'id' | 'incarnationId'>[]
  /** Spawns that have not replied; the owner of these is not yet knowable. */
  inFlightSpawns: readonly { sessionId: string; cols: number; rows: number }[]
  sizeOf(sessionId: string): { cols: number; rows: number }
  /** True when the session's PTY is hosted by a provider relay rather than the local daemon. */
  isRemote(sessionId: string): boolean
}

/**
 * Builds the session list a handoff plans over. An in-flight spawn is listed as spawning even
 * when inventory already shows its id, so a half-created owner is never trusted.
 */
export function buildHandoffSessions(sources: HandoffSessionSources): HandoffSession[] {
  const inFlight = new Map(sources.inFlightSpawns.map((spawn) => [spawn.sessionId, spawn]))
  const sessions: HandoffSession[] = []
  const listed = new Set<string>()
  for (const process of sources.processes) {
    if (listed.has(process.id)) {
      continue
    }
    listed.add(process.id)
    const spawning = inFlight.has(process.id)
    sessions.push({
      sessionId: process.id,
      expectedIncarnationId: spawning ? undefined : process.incarnationId,
      spawning,
      remote: sources.isRemote(process.id),
      ...sources.sizeOf(process.id)
    })
  }
  for (const spawn of inFlight.values()) {
    if (!listed.has(spawn.sessionId)) {
      sessions.push({
        sessionId: spawn.sessionId,
        expectedIncarnationId: undefined,
        spawning: true,
        remote: sources.isRemote(spawn.sessionId),
        cols: spawn.cols,
        rows: spawn.rows
      })
    }
  }
  return sessions
}
