import { readFileSync, unlinkSync } from 'node:fs'
import {
  activeDaemonEndpoint,
  daemonEndpointProtocol,
  listDaemonEndpoints
} from './daemon-endpoint-generation'
import {
  getDaemonHistoryDir as getHistoryDir,
  probeDaemonSocket as probeSocket
} from './daemon-launch-paths'
import { parseDaemonPidFile } from './daemon-pid-file-parse'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { PREVIOUS_DAEMON_PROTOCOL_VERSIONS } from './types'

function legacyDaemonProcessMayBeAlive(runtimeDir: string, generation: number): boolean {
  try {
    const parsed = parseDaemonPidFile(
      readFileSync(getDaemonPidPath(runtimeDir, generation), 'utf8')
    )
    if (!parsed) {
      return false
    }
    process.kill(parsed.pid, 0)
    return true
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM'
  }
}

// Why: callers that own an isolated runtime namespace must keep discovery history out of app userData.
export async function createLegacyDaemonAdapters(
  runtimeDir: string,
  historyPath = getHistoryDir()
): Promise<DaemonPtyAdapter[]> {
  const adapters: DaemonPtyAdapter[] = []
  const active = activeDaemonEndpoint(runtimeDir)
  const endpoints = new Set<number>([
    ...PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
    ...(await listDaemonEndpoints(runtimeDir))
  ])
  for (const generation of endpoints) {
    const protocolVersion = daemonEndpointProtocol(generation)
    if (
      generation === active ||
      (protocolVersion !== daemonEndpointProtocol(active) &&
        !PREVIOUS_DAEMON_PROTOCOL_VERSIONS.some((version) => version === protocolVersion))
    ) {
      continue
    }
    const socketPath = getDaemonSocketPath(runtimeDir, generation)
    const tokenPath = getDaemonTokenPath(runtimeDir, generation)
    const responsive = await probeSocket(socketPath)
    if (
      !responsive &&
      (generation === protocolVersion || !legacyDaemonProcessMayBeAlive(runtimeDir, generation))
    ) {
      // Why: a recycled stale pid later turns an identity check into a PowerShell spawn, so delete leaked pid/token files — but only when the pid-process is provably gone (a live daemon can transiently fail the probe, and dropping its token makes its sessions permanently unadoptable).
      if (
        generation === protocolVersion &&
        !legacyDaemonProcessMayBeAlive(runtimeDir, generation)
      ) {
        for (const stalePath of [getDaemonPidPath(runtimeDir, generation), tokenPath]) {
          try {
            unlinkSync(stalePath)
          } catch {
            // Best-effort
          }
        }
      }
      continue
    }
    // Keep old-protocol PTYs routed to their original daemon during upgrade; legacy adapters never respawn (new code would recreate stale env semantics).
    // historyPath is still needed for cleanup — without it a later v4 session reusing the same ID could false-restore stale scrollback.bin.
    adapters.push(
      new DaemonPtyAdapter({
        socketPath,
        tokenPath,
        pidPath: getDaemonPidPath(runtimeDir, generation),
        profileScope: runtimeDir,
        runtimeDir,
        protocolVersion,
        historyPath
      })
    )
  }
  return adapters
}
