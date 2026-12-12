import { z } from 'zod'
import { parseExecutionHostId } from '../../shared/execution-host'
import { isTerminalHandle } from '../../shared/terminal-handle-prefix'
import type { ObservedStageSession } from './pipeline-monitor-timers'
import { callPeer, type HostReadRuntime } from './workstream-host-reads'

type PeerRuntime = Pick<
  HostReadRuntime,
  'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
>

const READ_TTL_MS = 5_000
const PEER_STATUS_TIMEOUT_MS = 5_000
const STARTUP_GRACE_MS = 60_000
const TERMINAL_GONE = /terminal_(gone|exited|not_found|handle_stale)/

const peerAgentStatus = z.object({
  agentStatus: z.object({
    isRunningAgent: z.boolean(),
    status: z.enum(['working', 'permission', 'idle']).nullable()
  })
})

const remoteEnvironments = new Map<string, string>()

/** Records which paired runtime owns a terminal handle the launcher got back from a peer. */
export function rememberRemoteSession(sessionId: string, environmentId: string): void {
  remoteEnvironments.set(sessionId, environmentId)
}

/** The peer environment a terminal session lives on, or null for a local session. */
export function remoteEnvironmentOf(sessionId: string, hostId?: string): string | null {
  const known = remoteEnvironments.get(sessionId)
  if (known) {
    return known
  }
  const host = hostId ? parseExecutionHostId(hostId) : null
  return host?.kind === 'runtime' && isTerminalHandle(sessionId) ? host.environmentId : null
}

/** Interrupts the agent's turn on the peer; false when the session is not a remote one. */
export async function interruptRemoteSession(
  runtime: PeerRuntime,
  sessionId: string
): Promise<boolean> {
  const environmentId = remoteEnvironmentOf(sessionId)
  if (!environmentId) {
    return false
  }
  await callPeer(runtime, environmentId, 'terminal.send', {
    terminal: sessionId,
    text: '',
    enter: false,
    interrupt: true
  })
  return true
}

function isTerminalGone(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  const message = error instanceof Error ? error.message : String(error)
  return TERMINAL_GONE.test(code) || TERMINAL_GONE.test(message)
}

/**
 * Reads terminal-hosted scoped workers: a remote one by asking its peer, and the finished-turn
 * signal for any terminal one. An unreachable peer reads as alive, never as ended, so a flaky
 * link cannot send a working task to audit.
 */
export function createTerminalSessionObserver(runtime: PeerRuntime, now: () => number = Date.now) {
  const sawWorking = new Set<string>()
  const sawRunning = new Set<string>()
  const firstSeenAt = new Map<string, number>()
  const cache = new Map<string, { at: number; read: Promise<ObservedStageSession> }>()

  const readPeer = async (
    sessionId: string,
    environmentId: string
  ): Promise<ObservedStageSession> => {
    const startedAt = firstSeenAt.get(sessionId) ?? now()
    firstSeenAt.set(sessionId, startedAt)
    try {
      const raw = await callPeer(
        runtime,
        environmentId,
        'terminal.agentStatus',
        { terminal: sessionId },
        PEER_STATUS_TIMEOUT_MS
      )
      const parsed = peerAgentStatus.safeParse(raw)
      if (!parsed.success) {
        return { alive: true, status: 'idle' }
      }
      const { isRunningAgent, status } = parsed.data.agentStatus
      if (isRunningAgent) {
        sawRunning.add(sessionId)
      } else if (sawRunning.has(sessionId) || now() - startedAt >= STARTUP_GRACE_MS) {
        return { alive: false, status: 'idle' }
      }
      return {
        alive: true,
        status: status === 'working' ? 'working' : status === 'permission' ? 'attention' : 'idle'
      }
    } catch (error) {
      return isTerminalGone(error)
        ? { alive: false, status: 'idle' }
        : { alive: true, status: 'idle' }
    }
  }

  const readCached = (sessionId: string, environmentId: string): Promise<ObservedStageSession> => {
    const hit = cache.get(sessionId)
    if (hit && now() - hit.at < READ_TTL_MS) {
      return hit.read
    }
    const read = readPeer(sessionId, environmentId)
    cache.set(sessionId, { at: now(), read })
    return read
  }

  /** Adds `hasCompletedTurn` once an idle terminal has been seen working since it launched. */
  const withTurnState = (sessionId: string, obs: ObservedStageSession): ObservedStageSession => {
    if (!obs.alive) {
      return obs
    }
    if (obs.status === 'working') {
      sawWorking.add(sessionId)
    }
    return { ...obs, hasCompletedTurn: obs.status === 'idle' && sawWorking.has(sessionId) }
  }

  return {
    /** A local terminal worker from the agent rows; gone from them means ended. */
    observeLocal(sessionId: string, rows: readonly { paneKey: string; phase: string }[]) {
      const match = rows.find((row) => row.paneKey === sessionId)
      if (!match) {
        return { alive: false, status: 'idle' } satisfies ObservedStageSession
      }
      const status =
        match.phase === 'working' ? 'working' : match.phase === 'needs-you' ? 'attention' : 'idle'
      return withTurnState(sessionId, { alive: true, status })
    },

    /** Null when the session is not on a peer, so the caller reads it locally. */
    async observeRemote(binding: {
      sessionId: string
      hostId?: string
    }): Promise<ObservedStageSession | null> {
      const environmentId = remoteEnvironmentOf(binding.sessionId, binding.hostId)
      if (!environmentId) {
        return null
      }
      rememberRemoteSession(binding.sessionId, environmentId)
      const obs = await readCached(binding.sessionId, environmentId)
      return withTurnState(binding.sessionId, obs)
    },
    /** Null when the session is not on a peer. */
    async isRemoteSessionAlive(sessionId: string): Promise<boolean | null> {
      const environmentId = remoteEnvironmentOf(sessionId)
      if (!environmentId) {
        return null
      }
      return (await readCached(sessionId, environmentId)).alive
    }
  }
}
