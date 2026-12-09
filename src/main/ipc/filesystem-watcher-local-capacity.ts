import { stat } from 'node:fs/promises'
import { getExternalVolumeRoot, onExternalVolumesMounted } from './external-volume-mounts'
import type { WebContents } from 'electron'
import { onWatcherChildCapacityAvailable } from './parcel-watcher-child-registry'
import type { LocalWatcherCapacityRetry } from './filesystem-watcher-lifecycle-state'
import { watcherLifecycleState } from './filesystem-watcher-lifecycle-state'
import {
  clearLocalCapacityRetry,
  registerWatcherSenderCleanup
} from './filesystem-watcher-listener-lifecycle'
import { isWatcherRemovalInProgressError } from './watcher-removal-gate'
import type { FsChangedPayload } from '../../shared/filesystem-entry-types'
import { publishLocalWatchPause, sendLocalWatchPauseTo } from './filesystem-watcher-pause-state'
import { getLocalWatcherRoot } from './filesystem-watcher-paths'
import { CRASH_FUSE_COOLDOWN_INITIAL_MS } from './parcel-watcher-crash-fuse'

export type SubscribeLocalWatcher = (worktreePath: string, sender: WebContents) => Promise<void>

/** Calls `retry` when installing may succeed again; returns a cancel. */
export type WaitForLocalWatcherRetry = (retry: () => Promise<void>) => () => void

// Why the base cooldown: the fuse settles lazily on the next subscribe, so an escalated fuse costs one failed attempt per interval.
export const waitForWatcherCrashFuseCooldown: WaitForLocalWatcherRetry = (retry) => {
  const timer = setTimeout(() => void retry(), CRASH_FUSE_COOLDOWN_INITIAL_MS)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export function waitForMountedWatcherRoot(rootPath: string): WaitForLocalWatcherRetry | undefined {
  const root = getExternalVolumeRoot(rootPath)
  if (!root || process.platform !== 'darwin') {
    return undefined
  }
  return (retry) => {
    let cancelled = false
    let checking = false
    const check = async (): Promise<void> => {
      if (cancelled || checking) {
        return
      }
      checking = true
      const accessible = await stat(rootPath).then(
        (stats) => stats.isDirectory(),
        () => false
      )
      checking = false
      if (!cancelled && accessible) {
        cancel()
        await retry()
      }
    }
    const unsubscribe = onExternalVolumesMounted((volumes) => {
      if (volumes.has(root)) {
        void check()
      }
    })
    const cancel = () => {
      cancelled = true
      unsubscribe()
    }
    void check()
    return cancel
  }
}

export function scheduleLocalCapacityRetry(
  rootKey: string,
  worktreePath: string,
  listeners: Map<number, WebContents>,
  subscribe: SubscribeLocalWatcher,
  waitForRetry: WaitForLocalWatcherRetry = onWatcherChildCapacityAvailable
): void {
  const existing = watcherLifecycleState.pendingLocalCapacityRetries.get(rootKey)
  if (existing) {
    const rootPath = getLocalWatcherRoot(worktreePath).path
    for (const listener of listeners.values()) {
      if (!listener.isDestroyed()) {
        existing.listeners.set(listener.id, listener)
        // Merging changes no pause input, so a publish would not reach the new listener.
        sendLocalWatchPauseTo(rootKey, rootPath, listener)
      }
    }
    return
  }

  let retry!: LocalWatcherCapacityRetry
  const cancelWait = waitForRetry(async () => {
    if (watcherLifecycleState.pendingLocalCapacityRetries.get(rootKey) !== retry) {
      return
    }
    watcherLifecycleState.pendingLocalCapacityRetries.delete(rootKey)
    await Promise.all(
      [...retry.listeners.values()].map(async (listener) => {
        if (listener.isDestroyed()) {
          return
        }
        await subscribe(worktreePath, listener).catch((error: unknown) => {
          if (!isWatcherRemovalInProgressError(error)) {
            console.error(`[filesystem-watcher] capacity retry failed for ${rootKey}:`, error)
          }
        })
        // Why: the IPC call returned before this install, so writes in between were never reported.
        const root = watcherLifecycleState.watchedRoots.get(rootKey)
        if (root?.listeners.has(listener.id) && !listener.isDestroyed()) {
          listener.send('fs:changed', {
            worktreePath: root.rootPath,
            events: [{ kind: 'overflow', absolutePath: root.rootPath }],
            resync: true
          } satisfies FsChangedPayload)
        }
      })
    )
  })
  retry = { listeners: new Map(), cancelWait }
  watcherLifecycleState.pendingLocalCapacityRetries.set(rootKey, retry)
  for (const listener of listeners.values()) {
    if (!listener.isDestroyed()) {
      retry.listeners.set(listener.id, listener)
      registerWatcherSenderCleanup(listener)
    }
  }
  if (retry.listeners.size === 0) {
    clearLocalCapacityRetry(rootKey)
    return
  }
  // A root whose watch dropped after install (crash fuse) has no subscribe in flight to announce it.
  publishLocalWatchPause(rootKey, getLocalWatcherRoot(worktreePath).path)
}
