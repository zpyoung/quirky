import { fork, type ChildProcess } from 'node:child_process'
import { spawnProcess } from '@quirky/process-host'
import { writeFileSync } from 'node:fs'
import {
  BUN_STANDALONE_INTERPRETER_ARGS,
  isBunCompiledExecutable
} from '../../shared/bun-compiled-executable'
import {
  createWatcherCanaryDirectory,
  removeWatcherCanaryDirectory
} from './parcel-watcher-canary-directory'
import { reserveWatcherChild, WatcherChildCapacityError } from './parcel-watcher-child-registry'
import { registerWatcherChildPhysicalExit } from './parcel-watcher-child-termination'
import { watcherProcessEntryExists } from './parcel-watcher-entry-path'
import type { WatcherToHostMessage } from './parcel-watcher-process-protocol'
import {
  WatcherSidecarTransport,
  type WatcherChildGone,
  type WatcherChildMessage
} from './parcel-watcher-sidecar-transport'
import { recordRustSidecarSpawnFailure } from './rust-sidecar-discovery'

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
  let nativeChild: ChildProcess | undefined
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
        recordRustSidecarSpawnFailure(error)
        if (!watcherProcessEntryExists(entryPath)) {
          throw error
        }
      }
    }
    const standalone = !nativeChild && isBunCompiledExecutable()
    child =
      nativeChild ??
      fork(entryPath, [], {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        ...(standalone ? { execArgv: [...BUN_STANDALONE_INTERPRETER_ARGS] } : {}),
        env: {
          ...process.env,
          ...(standalone ? { BUN_BE_BUN: '1' } : { ELECTRON_RUN_AS_NODE: '1' }),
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
    new WatcherSidecarTransport(nativeChild, onMessage, onGone, finalizePhysicalExit)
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
