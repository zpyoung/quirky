import { stat } from 'node:fs/promises'
import { WatcherChildCapacityError } from './parcel-watcher-child-registry'
import { isWatcherProcessFailure } from './parcel-watcher-process-failure'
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
import {
  waitForMountedWatcherRoot,
  type WaitForLocalWatcherRetry
} from './filesystem-watcher-local-capacity'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'

export async function installLocalWatcher(
  rootKey: string,
  rootPath: string,
  cancelToken: LocalWatcherInstallToken,
  scheduleRetry: (
    listeners: Map<number, Electron.WebContents>,
    wait?: WaitForLocalWatcherRetry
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
        scheduleRetry(cancelToken.listeners, waitForRoot)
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
        waitForRoot ? (listeners) => scheduleRetry(listeners, waitForRoot) : undefined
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
        scheduleRetry(cancelToken.listeners)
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
