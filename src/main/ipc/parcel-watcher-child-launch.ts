import { fork, type ChildProcess } from 'node:child_process'
import { spawnProcess } from '@quirky/process-host'
import type { PipedChildProcess } from '@quirky/process-host/process-spec'
import { writeFileSync } from 'node:fs'
import {
  createWatcherCanaryDirectory,
  removeWatcherCanaryDirectory
} from './parcel-watcher-canary-directory'
import { reserveWatcherChild, WatcherChildCapacityError } from './parcel-watcher-child-registry'
import {
  registerWatcherChildPhysicalExit,
  wasWatcherChildSignalled
} from './parcel-watcher-child-termination'
import { watcherProcessEntryExists } from './parcel-watcher-entry-path'
import type { WatcherToHostMessage } from './parcel-watcher-process-protocol'
import { disableRustSidecarAfterFailure } from './rust-sidecar-discovery'

// Matches native/quirky-sidecar/src/canary.rs; the crash fuse still counts these restarts.
const CANARY_STALL_RESTART_EXIT_CODE = 2
const SIDECAR_PIPE_DRAIN_TIMEOUT_MS = 30_000

type WatcherChildMessage = (child: ChildProcess, message: WatcherToHostMessage) => void
type WatcherChildGone = (
  child: ChildProcess,
  code?: number | null,
  signal?: NodeJS.Signals | null
) => void

export type LaunchedWatcherChild = {
  child: ChildProcess
  canaryDir: string | null
}

export function launchWatcherChild(
  entryPath: string,
  currentCanaryDir: string | null,
  onMessage: WatcherChildMessage,
  onGone: WatcherChildGone,
  sidecarPath: string | null = null
): LaunchedWatcherChild | null {
  const releaseReservation = reserveWatcherChild()
  if (!releaseReservation) {
    console.error('[parcel-watcher-process] physical watcher child limit reached')
    // Why: capacity is transient and has an event-driven retry owner. Preserve
    // its type so the desktop root is not cached permanently unavailable.
    throw new WatcherChildCapacityError()
  }
  const canaryDir = currentCanaryDir ?? createWatcherCanaryDirectory()
  let nativeChild: PipedChildProcess | undefined
  let child: ChildProcess
  try {
    if (sidecarPath) {
      try {
        nativeChild = spawnProcess({
          program: sidecarPath,
          args: ['watch'],
          stdio: 'pipe',
          env: {
            ...process.env,
            QUIRKY_WATCHER_CANARY_DIR: canaryDir ?? undefined,
            QUIRKY_WATCHER_CANARY_STATUS: canaryDir ? undefined : 'failed'
          }
        })
      } catch (error) {
        disableRustSidecarAfterFailure()
        console.warn('[parcel-watcher-process] could not start quirky-sidecar:', error)
        if (!watcherProcessEntryExists(entryPath)) {
          throw error
        }
      }
    }
    child =
      nativeChild ??
      fork(entryPath, [], {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          ...(canaryDir ? { QUIRKY_WATCHER_CANARY_DIR: canaryDir } : {})
        }
      })
  } catch (error) {
    releaseReservation()
    removeWatcherCanaryDirectory(canaryDir)
    console.error('[parcel-watcher-process] failed to fork watcher process:', error)
    return null
  }
  const faultHarnessPidFile = process.env.QUIRKY_WATCHER_CHILD_PID_FILE
  if (faultHarnessPidFile && child.pid) {
    try {
      // Why: exclusive creation lets the harness identify the child without a
      // leaked test-only environment variable clobbering an existing file.
      writeFileSync(faultHarnessPidFile, String(child.pid), { flag: 'wx' })
    } catch {
      // Fault-injection observability must never affect watcher availability.
    }
  }
  child.stderr?.on('data', (chunk: Buffer) => {
    console.error('[parcel-watcher-process]', String(chunk).trimEnd())
  })
  child.stderr?.on('error', () => undefined)
  const signalPhysicalExit = registerWatcherChildPhysicalExit(child)
  let finalized = false
  const finalizePhysicalExit = (): void => {
    if (finalized) {
      return
    }
    finalized = true
    signalPhysicalExit()
    releaseReservation()
  }
  if (nativeChild) {
    attachSidecarTransport(nativeChild, onMessage, onGone, finalizePhysicalExit)
    return { child, canaryDir }
  }
  // SAFETY: the forked entry is built from the same WatcherToHostMessage protocol.
  child.on('message', (message) => onMessage(child, message as WatcherToHostMessage))
  // Why: Node can close IPC before emitting exit. Recover at disconnect so a
  // concurrent subscribe cannot replace the child without restoring old roots.
  child.on('disconnect', () => onGone(child))
  child.on('error', () => onGone(child))
  // Why: asynchronous spawn failures emit error then close without exit; close
  // must release the physical-process budget even though no child was created.
  child.once('close', finalizePhysicalExit)
  child.on('exit', (code, signal) => {
    finalizePhysicalExit()
    onGone(child, code, signal)
  })
  return { child, canaryDir }
}

function attachSidecarTransport(
  child: PipedChildProcess,
  onMessage: WatcherChildMessage,
  onGone: WatcherChildGone,
  finalizePhysicalExit: () => void
): void {
  child.stdin.on('error', () => undefined)
  child.stdout.on('error', () => undefined)
  let fragment = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    let start = 0
    // Only LF is a frame separator; filenames can contain Unicode line separators.
    for (let lf = chunk.indexOf('\n'); lf !== -1; lf = chunk.indexOf('\n', start)) {
      const line = fragment + chunk.slice(start, lf)
      fragment = ''
      start = lf + 1
      let message: WatcherToHostMessage
      try {
        // SAFETY: the signed helper writes the same tagged frames as the forked entry.
        message = JSON.parse(line) as WatcherToHostMessage
      } catch (error) {
        console.error('[parcel-watcher-process] invalid quirky-sidecar frame:', error)
        continue
      }
      onMessage(child, message)
    }
    fragment += chunk.slice(start)
  })

  let drainTimer: ReturnType<typeof setTimeout> | undefined
  child.once('exit', (code, signal) => {
    if (!wasWatcherChildSignalled(child) && (code !== CANARY_STALL_RESTART_EXIT_CODE || signal)) {
      disableRustSidecarAfterFailure()
    }
    finalizePhysicalExit()
    drainTimer = setTimeout(() => {
      child.stdout.destroy()
      child.stderr.destroy()
    }, SIDECAR_PIPE_DRAIN_TIMEOUT_MS)
    drainTimer.unref()
  })
  child.on('error', (error) => {
    if (!wasWatcherChildSignalled(child)) {
      disableRustSidecarAfterFailure()
      console.warn('[parcel-watcher-process] quirky-sidecar unavailable:', error)
    }
    onGone(child)
  })
  // `exit` proves the OS handles are gone; `close` also drains terminal frames before replay.
  child.once('close', (code, signal) => {
    clearTimeout(drainTimer)
    finalizePhysicalExit()
    onGone(child, code, signal)
  })
}
