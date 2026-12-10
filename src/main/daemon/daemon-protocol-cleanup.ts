import { unlinkSync } from 'node:fs'
import { DaemonClient } from './client'
import {
  DaemonEndpointOwnershipError,
  readDaemonEndpointIdentity
} from './daemon-endpoint-adoption'
import { preferredDaemonEndpoint } from './daemon-endpoint-generation'
import { endpointIsProvenDead, probeSocketConnect } from './daemon-endpoint-probe'
import { probeDaemonSocket as probeSocket } from './daemon-launch-paths'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  countLiveDaemonSessions,
  type ListSessionsResult
} from './types'

const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000

export type OrphanedDaemonCleanupResult = {
  /** True when a live daemon socket was found and torn down; false when none was running. */
  cleaned: boolean
  /** Number of live PTY sessions killed during cleanup (surfaced to the user). */
  killedCount: number
  /** Running chat relays ended by cleanup, separate from the PTY count. */
  killedRelayCount?: number
  preservedLiveRelays?: true
  relayGuardedShutdown?: true
}

export async function cleanupDaemonForProtocol(
  runtimeDir: string,
  protocolVersion: number,
  /** When set, stop only if the authenticated endpoint owner is this pid; never fall back to a pid kill. */
  expectedOwnerPid?: number,
  {
    relayPolicy = 'probe',
    endpointGeneration = preferredDaemonEndpoint(runtimeDir, protocolVersion)
  }: { relayPolicy?: 'keep-known' | 'probe' | 'kill'; endpointGeneration?: number } = {}
): Promise<OrphanedDaemonCleanupResult> {
  const socketPath = getDaemonSocketPath(runtimeDir, endpointGeneration)
  const tokenPath = getDaemonTokenPath(runtimeDir, endpointGeneration)
  const pidPath = getDaemonPidPath(runtimeDir, endpointGeneration)

  const alive = await probeSocket(socketPath)
  if (!alive) {
    if (protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      // Endpoint absence doesn't prove the PID record belongs to the current protocol; leave artifact cleanup to the owning daemon.
      return { cleaned: false, killedCount: 0 }
    }
    try {
      unlinkSync(pidPath)
    } catch {
      // Best-effort
    }
    return { cleaned: false, killedCount: 0 }
  }

  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
  let killedCount = 0
  let killedRelayCount = 0
  let didRequestShutdown = false
  let didKillStaleDaemon = false
  let relayGuardedShutdown = false
  try {
    await client.ensureConnected()
    if (expectedOwnerPid !== undefined && client.getDaemonIdentity()?.pid !== expectedOwnerPid) {
      throw new DaemonEndpointOwnershipError(
        'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
      )
    }
    const inventory: ListSessionsResult = await client
      .request<ListSessionsResult>('listSessions', undefined)
      .catch(() => ({ sessions: [] }))
    killedCount = countLiveDaemonSessions({ sessions: inventory.sessions })
    // Relays kept only for output collection have no process left to kill.
    killedRelayCount = countLiveDaemonSessions({
      sessions: [],
      liveRelays: inventory.runningRelays ?? inventory.liveRelays ?? 0
    })

    relayGuardedShutdown =
      relayPolicy !== 'kill' && readDaemonEndpointIdentity(client)?.providerRelayKeep === true
    if (relayPolicy === 'keep-known' && !relayGuardedShutdown) {
      return { cleaned: false, killedCount: 0, preservedLiveRelays: true }
    }
    // Use the single-shot `shutdown` RPC (kills all sessions then exits) to avoid racing per-session `kill` calls against the daemon exiting.
    const reply = await client
      .request<{ relaysKept?: true }>('shutdown', {
        killSessions: true,
        ...(relayPolicy === 'kill' ? { killChatRelays: true } : {})
      })
      .catch(() => {
        // A socket can close before the reply. Endpoint exit below still has to prove shutdown.
        return undefined
      })
    if (reply?.relaysKept === true) {
      return { cleaned: false, killedCount: 0, preservedLiveRelays: true }
    }
    didRequestShutdown = true
  } catch (error) {
    if (expectedOwnerPid !== undefined) {
      // A targeted stop never kills by pid: the owner it would find may be a replacement.
      throw error instanceof DaemonEndpointOwnershipError
        ? error
        : new DaemonEndpointOwnershipError(
            'Daemon cleanup aborted: the expected daemon could not be verified'
          )
    }
    if (relayPolicy === 'keep-known' || relayGuardedShutdown) {
      return endpointIsProvenDead(await probeSocketConnect(socketPath))
        ? { cleaned: false, killedCount: 0 }
        : { cleaned: false, killedCount: 0, preservedLiveRelays: true }
    }
    // Previous-protocol daemons may be wedged or too old for the RPC path; fall back to PID cleanup (only unlinks a live socket after proving the process is killed).
    const killOutcome = await killStaleDaemon(runtimeDir, socketPath, tokenPath, endpointGeneration)
    didKillStaleDaemon = killOutcome.killed
    if (killOutcome.liveOwnerSurvived) {
      // Why: something still owns the endpoint. Returning as if it were cleaned lets restart
      // fork a replacement that cannot publish onto the held name, leaving the user with no
      // daemon instead of the one still running.
      throw new DaemonEndpointOwnershipError(
        'Daemon cleanup aborted: the existing daemon could not be confirmed stopped'
      )
    }
  } finally {
    client.disconnect()
  }

  const result: OrphanedDaemonCleanupResult = {
    cleaned: didRequestShutdown || didKillStaleDaemon,
    killedCount,
    ...(killedRelayCount > 0 ? { killedRelayCount } : {}),
    ...(relayGuardedShutdown ? { relayGuardedShutdown: true } : {})
  }

  if (didRequestShutdown && protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION) {
    if (!(await waitForDaemonEndpointExit(socketPath))) {
      // Never fork a replacement while the old incarnation may still own the endpoint or be disposing terminal children.
      throw new Error('Timed out waiting for daemon self-shutdown')
    }
    return result
  }

  try {
    unlinkSync(pidPath)
  } catch {
    // Best-effort
  }

  return result
}

async function waitForDaemonEndpointExit(socketPath: string): Promise<boolean> {
  const deadline = Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  while (Date.now() < deadline) {
    if (!(await probeSocket(socketPath))) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return !(await probeSocket(socketPath))
}
