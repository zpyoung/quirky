import { stat } from 'node:fs/promises'
import { WatcherChildCapacityError } from './parcel-watcher-child-registry'
import {
  isWatcherCrashFuseFailure,
  isWatcherProcessFailure
} from './parcel-watcher-process-failure'
import {
  waitForMountedWatcherRoot,
  waitForWatcherCrashFuseCooldown,
  type WaitForLocalWatcherRetry
} from './filesystem-watcher-local-capacity'
import {
  type LocalWatcherInstallResult,
  type LocalWatcherInstallToken,
  type WatchedRoot,
  watcherLifecycleState
} from './filesystem-watcher-lifecycle-state'
import { createLocalWatcher } from './filesystem-watcher-local-events'
import {
  registerWatcherSenderCleanup,
  rememberUnwatchableRoot,
  retainLocalWatcherPhysicalFailure,
  trackDetachedLocalUnsubscribe
} from './filesystem-watcher-listener-lifecycle'
import { cancelLocalBatchFlush } from './filesystem-watcher-batch-control'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'

export async function installLocalWatcher(
  rootKey: string,
  rootPath: string,
  cancelToken: LocalWatcherInstallToken,
  scheduleCapacityRetry: (
    listeners: Map<number, Electron.WebContents>,
    waitForRetry?: WaitForLocalWatcherRetry
  ) => void
): Promise<LocalWatcherInstallResult> {
  let root: WatchedRoot
  const waitForRoot = waitForMountedWatcherRoot(rootPath)
  try {
    try {
      const s = await stat(rootPath)
      if (!s.isDirectory()) {
        console.warn(`[filesystem-watcher] not a directory: ${rootKey}`)
        rememberUnwatchableRoot(rootKey)
        return 'unavailable'
      }
    } catch (error) {
      if (waitForRoot && isDefinitiveAbsence(error) && !cancelToken.cancelled) {
        scheduleCapacityRetry(cancelToken.listeners, waitForRoot)
        return 'capacity'
      }
      console.warn(`[filesystem-watcher] cannot stat root: ${rootKey}`)
      rememberUnwatchableRoot(rootKey)
      return 'unavailable'
    }

    try {
      root = await createLocalWatcher(
        rootKey,
        rootPath,
        cancelToken.abortController.signal,
        (listeners) => {
          if (!watcherLifecycleState.localWatchersClosed) {
            scheduleCapacityRetry(listeners, waitForWatcherCrashFuseCooldown)
          }
        },
        waitForRoot ? (listeners) => scheduleCapacityRetry(listeners, waitForRoot) : undefined
      )
    } catch (error) {
      // Why: setup can fail after its child misses the exit deadline; retain that owner even when the renderer-facing error is swallowed.
      retainLocalWatcherPhysicalFailure(rootKey, error)
      if (cancelToken.cancelled) {
        if (isWatcherProcessFailure(error) && error.code === 'process_unavailable') {
          throw error
        }
        return 'cancelled'
      }
      // Why: capacity is transient — allow retry once another child exits instead of caching this root as permanently failed.
      if (error instanceof WatcherChildCapacityError) {
        scheduleCapacityRetry(cancelToken.listeners)
        return 'capacity'
      }
      if (isWatcherCrashFuseFailure(error)) {
        scheduleCapacityRetry(cancelToken.listeners, waitForWatcherCrashFuseCooldown)
        return 'capacity'
      }
      rememberUnwatchableRoot(rootKey)
      return 'unavailable'
    }
  } finally {
    if (watcherLifecycleState.inFlightLocalInstalls.get(rootKey) === cancelToken) {
      watcherLifecycleState.inFlightLocalInstalls.delete(rootKey)
    }
  }

  const liveListeners = new Map(
    Array.from(cancelToken.listeners.entries()).filter(([, listener]) => !listener.isDestroyed())
  )
  if (cancelToken.cancelled || liveListeners.size === 0) {
    cancelLocalBatchFlush(root)
    void trackDetachedLocalUnsubscribe(rootKey, root)
    return 'cancelled'
  }

  root.listeners = liveListeners
  watcherLifecycleState.watchedRoots.set(rootKey, root)
  for (const listener of liveListeners.values()) {
    registerWatcherSenderCleanup(listener)
  }
  return 'installed'
}
