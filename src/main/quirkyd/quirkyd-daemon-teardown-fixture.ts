/**
 * Teardown for integration tests whose quirkyd started a real terminal daemon in a temp profile.
 *
 * The daemon outlives quirkyd by design and only its pid record names it. Killing it is not
 * enough: until it has exited it can still remove its socket, pid and token files and append
 * to its log, so a recursive delete racing it fails with ENOTEMPTY (seen on macOS).
 * An idle-retiring daemon deletes its pid record before it exits, so callers record the pid
 * before stopping quirkyd (the daemon's last client) and teardown still waits on it.
 */
import { removeTree } from '../../shared/tree-removal'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseLinuxStartTicks } from '../agent-hooks/managed-hook-owner-identity'
import { DaemonEndpointOwnershipError } from '../daemon/daemon-endpoint-adoption'
import { daemonEndpointProtocol } from '../daemon/daemon-endpoint-generation'
import { parseLinuxProcessState } from '../daemon/daemon-incarnation-evidence'
import { readDaemonPidRecord } from '../daemon/daemon-endpoint-incarnation'
import { readLinuxStat } from '../daemon/daemon-process-inspection'
import { cleanupDaemonForProtocol } from '../daemon/daemon-protocol-cleanup'
import type { spawnProcess } from '@quirky/process-host'

const EXIT_WAIT_MS = 10_000
const POLL_MS = 50
const REMOVE_ATTEMPTS = 8
const REMOVE_RETRY_MS = 150

type ProcessExitDependencies = {
  platform?: NodeJS.Platform
  signalProcess?: (pid: number) => void
  readStat?: typeof readLinuxStat
}

const sleep = (ms: number): Promise<void> => new Promise((settle) => setTimeout(settle, ms))

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

async function hasExited(pid: number, dependencies: ProcessExitDependencies): Promise<boolean> {
  const signalProcess = dependencies.signalProcess ?? ((pid) => process.kill(pid, 0))
  try {
    signalProcess(pid)
  } catch (error) {
    // EPERM still proves the process exists.
    return errorCode(error) === 'ESRCH'
  }
  if ((dependencies.platform ?? process.platform) !== 'linux') {
    return false
  }
  const stat = await (dependencies.readStat ?? readLinuxStat)(pid)
  // An unreaped zombie has exited even though kill(pid, 0) still succeeds.
  return (
    stat.status === 'present' &&
    stat.value.startsWith(`${pid} (`) &&
    /^\d+$/.test(parseLinuxStartTicks(stat.value) ?? '') &&
    parseLinuxProcessState(stat.value) === 'Z'
  )
}

/** Requires process exit; Linux zombies have exited but still await their parent's reaper. */
export async function waitForProcessExit(
  pids: Iterable<number>,
  dependencies: ProcessExitDependencies = {}
): Promise<void> {
  let remaining = [...pids]
  const deadline = Date.now() + EXIT_WAIT_MS
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<null>((settle) => {
    deadlineTimer = setTimeout(() => settle(null), EXIT_WAIT_MS)
  })
  try {
    while (remaining.length > 0) {
      const exited = await Promise.race([
        Promise.all(remaining.map((pid) => hasExited(pid, dependencies))),
        timedOut
      ])
      if (exited === null) {
        break
      }
      remaining = remaining.filter((_pid, index) => !exited[index])
      if (remaining.length === 0 || Date.now() >= deadline) {
        break
      }
      await sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())))
    }
  } finally {
    clearTimeout(deadlineTimer)
  }
  if (remaining.length > 0) {
    throw new Error(`Processes did not exit: ${remaining.join(', ')}`)
  }
}

/** SIGKILLs each pid and requires the OS to confirm its exit. */
export async function killAndAwaitExit(pids: Iterable<number>): Promise<void> {
  const pending = [...pids]
  for (const pid of pending) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  await waitForProcessExit(pending)
}

/** Kills a spawned child and waits for its exit event. */
export async function killChildAndWait(child: ReturnType<typeof spawnProcess>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }
  const exited = new Promise((settle) => child.once('exit', settle))
  child.kill('SIGKILL')
  await exited
}

/** Daemon pids seen per profile, kept because a retiring daemon deletes its record early. */
const recordedProfiles = new Map<string, Set<number>>()

function readProfileDaemons(daemonDir: string): { pid: number; generation: number }[] {
  return (existsSync(daemonDir) ? readdirSync(daemonDir) : []).flatMap((name) => {
    const match = /^daemon-v(\d+)\.pid$/u.exec(name)
    const pid = match ? readDaemonPidRecord(join(daemonDir, name))?.pid : undefined
    return pid && match ? [{ pid, generation: Number(match[1]) }] : []
  })
}

function recordDaemonPids(daemonDir: string): Set<number> {
  const pids = recordedProfiles.get(daemonDir) ?? new Set<number>()
  recordedProfiles.set(daemonDir, pids)
  for (const { pid } of readProfileDaemons(daemonDir)) {
    pids.add(pid)
  }
  return pids
}

/** Call before stopping quirkyd: losing its last client lets the daemon delete its pid record. */
export async function recordProfileDaemons(userData: string): Promise<void> {
  recordDaemonPids(join(userData, 'daemon'))
}

/** Authenticates each profile daemon, shuts down its PTYs, and requires its exit. */
export async function killProfileDaemons(userData: string): Promise<void> {
  const daemonDir = join(userData, 'daemon')
  const recorded = recordDaemonPids(daemonDir)
  recordedProfiles.delete(daemonDir)
  const daemons = readProfileDaemons(daemonDir)
  const retiring = [...recorded].filter((pid) => !daemons.some((daemon) => daemon.pid === pid))
  const results = await Promise.allSettled([
    // Already past its pid record, so only its exit is left to prove.
    waitForProcessExit(retiring),
    ...daemons.map(async ({ pid, generation }) => {
      try {
        await cleanupDaemonForProtocol(daemonDir, daemonEndpointProtocol(generation), pid, {
          endpointGeneration: generation
        })
      } catch (error) {
        // Natural retirement can close authentication; only OS exit proof can finish teardown.
        if (
          !(error instanceof DaemonEndpointOwnershipError) ||
          error.message !== 'Daemon cleanup aborted: the expected daemon could not be verified'
        ) {
          throw error
        }
      }
      await waitForProcessExit([pid])
    })
  ])
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Profile daemon shutdown incomplete')
  }
}

/** Removes a test root, retrying a late writer's ENOTEMPTY/EBUSY on every platform. */
export async function removeTestRoot(root: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await removeTree(root)
      return
    } catch (error) {
      if (
        attempt >= REMOVE_ATTEMPTS ||
        !['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(errorCode(error) ?? '')
      ) {
        throw error
      }
      await sleep(REMOVE_RETRY_MS)
    }
  }
}
