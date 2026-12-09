import type { WebContents } from 'electron'
import { beginWatcherInstall } from './watcher-removal-gate'
import type { LocalWatcherInstallToken } from './filesystem-watcher-lifecycle-state'
import {
  WATCHER_TEARDOWN_GRACE_MS,
  watcherLifecycleState
} from './filesystem-watcher-lifecycle-state'
import { getLocalWatcherRoot } from './filesystem-watcher-paths'
import {
  addCancelledInstallWaiter,
  addInFlightLocalInstallListener,
  addLocalWatchListener,
  clearLocalCapacityRetry,
  forgetCancelledInstallWaiter,
  rememberUnwatchableRoot,
  registerWatcherSenderCleanup,
  takeCancelledInstallWaiter,
  takeLocalCapacityRetryListeners,
  trackDetachedLocalUnsubscribe
} from './filesystem-watcher-listener-lifecycle'
import { cancelLocalBatchFlush } from './filesystem-watcher-batch-control'
import { scheduleLocalCapacityRetry } from './filesystem-watcher-local-capacity'
import { installLocalWatcher } from './filesystem-watcher-local-install'
import { undeliveredBatchPayload } from './filesystem-watcher-local-events'
import { isCurrentWatcherSender } from './filesystem-watcher-sender-lifetime'
import { publishLocalWatchPause, sendLocalWatchPauseTo } from './filesystem-watcher-pause-state'
import type { WatchWorktreeResult } from '../../shared/watch-worktree-result'
import type { FsChangedPayload } from '../../shared/filesystem-entry-types'

// ── Subscribe / Unsubscribe ──────────────────────────────────────────

const cancelledInstallWaiters = watcherLifecycleState.cancelledLocalInstallWaiters

/** Whether this renderer now listens to the root, waits on its capacity retry, or has nothing. */
export function localWatchResultFor(worktreePath: string, senderId: number): WatchWorktreeResult {
  const { key } = getLocalWatcherRoot(worktreePath)
  if (watcherLifecycleState.watchedRoots.get(key)?.listeners.has(senderId)) {
    return 'watching'
  }
  // Why in-flight too: a capacity retry that already started reinstalling has left the retry queue.
  if (
    watcherLifecycleState.pendingLocalCapacityRetries.get(key)?.listeners.has(senderId) ||
    watcherLifecycleState.inFlightLocalInstalls.get(key)?.listeners.has(senderId)
  ) {
    return 'deferred'
  }
  return 'unavailable'
}

export async function subscribeLocalWatcher(
  worktreePath: string,
  sender: WebContents,
  generation = watcherLifecycleState.localWatcherLifecycleGeneration,
  senderSignal = registerWatcherSenderCleanup(sender)
): Promise<void> {
  if (
    !isCurrentWatcherSender(sender, senderSignal) ||
    watcherLifecycleState.localWatchersClosed ||
    generation !== watcherLifecycleState.localWatcherLifecycleGeneration
  ) {
    return
  }
  const finishInstall = beginWatcherInstall(worktreePath)
  try {
    await subscribeWhileRemovalAllowed(worktreePath, sender, generation, senderSignal)
    // Every subscribe outcome settles here; publish even for a retired sender, whose install may have carried other windows.
    const { key, path } = getLocalWatcherRoot(worktreePath)
    if (isCurrentWatcherSender(sender, senderSignal)) {
      sendLocalWatchPauseTo(key, path, sender)
    } else {
      publishLocalWatchPause(key, path)
    }
  } finally {
    finishInstall()
  }
}

async function subscribeWhileRemovalAllowed(
  worktreePath: string,
  sender: WebContents,
  generation: number,
  senderSignal: AbortSignal
): Promise<void> {
  if (
    !isCurrentWatcherSender(sender, senderSignal) ||
    watcherLifecycleState.localWatchersClosed ||
    generation !== watcherLifecycleState.localWatcherLifecycleGeneration
  ) {
    return
  }
  const { key: rootKey, path: rootPath } = getLocalWatcherRoot(worktreePath)
  if (sender.isDestroyed()) {
    return
  }

  // Don't retry roots that already failed — avoids repeated error spam.
  if (watcherLifecycleState.unwatchableRoots.has(rootKey)) {
    rememberUnwatchableRoot(rootKey)
    return
  }

  const root = watcherLifecycleState.watchedRoots.get(rootKey)

  // Cancel any pending grace-period teardown — a new listener arrived.
  const pendingTeardown = watcherLifecycleState.pendingTeardowns.get(rootKey)
  if (pendingTeardown) {
    clearTimeout(pendingTeardown)
    watcherLifecycleState.pendingTeardowns.delete(rootKey)
  }
  const capacityRetryListeners = takeLocalCapacityRetryListeners(rootKey)
  const retrySignals = new Map(
    capacityRetryListeners.map((listener) => [listener.id, registerWatcherSenderCleanup(listener)])
  )

  if (root) {
    for (const listener of capacityRetryListeners) {
      addLocalWatchListener(rootKey, listener)
    }
    addLocalWatchListener(rootKey, sender)
    return
  }

  const pendingInstall = watcherLifecycleState.pendingLocalInstallPromises.get(rootKey)
  if (pendingInstall) {
    const inFlight = watcherLifecycleState.inFlightLocalInstalls.get(rootKey)
    const canJoinInstall = inFlight && !inFlight.abortController.signal.aborted
    if (canJoinInstall) {
      // Why: an unwatch may cancel an install while another renderer awaits the same root; a new live listener keeps it alive.
      addInFlightLocalInstallListener(inFlight, sender)
      for (const listener of capacityRetryListeners) {
        addInFlightLocalInstallListener(inFlight, listener)
      }
    }
    const waitToken = canJoinInstall
      ? null
      : addCancelledInstallWaiter(cancelledInstallWaiters, rootKey, sender)
    const result = await pendingInstall
    const stillWanted =
      waitToken === null ||
      takeCancelledInstallWaiter(cancelledInstallWaiters, rootKey, sender.id, waitToken)
    const liveCapacityListeners = capacityRetryListeners.filter((listener) =>
      isCurrentWatcherSender(listener, retrySignals.get(listener.id)!)
    )
    const senderIsCurrent = stillWanted && isCurrentWatcherSender(sender, senderSignal)
    if (
      result === 'cancelled' &&
      !canJoinInstall &&
      !watcherLifecycleState.localWatchersClosed &&
      generation === watcherLifecycleState.localWatcherLifecycleGeneration
    ) {
      // Why: AbortSignal can't be revived; listeners arriving after cancellation wait out that generation, then own a fresh install.
      if (watcherLifecycleState.pendingLocalInstallPromises.get(rootKey) === pendingInstall) {
        watcherLifecycleState.pendingLocalInstallPromises.delete(rootKey)
      }
      const retryListeners = new Map(
        liveCapacityListeners.map((listener) => [listener.id, listener])
      )
      if (senderIsCurrent) {
        retryListeners.set(sender.id, sender)
      }
      for (const listener of retryListeners.values()) {
        if (!listener.isDestroyed()) {
          await subscribeWhileRemovalAllowed(
            worktreePath,
            listener,
            generation,
            listener === sender ? senderSignal : retrySignals.get(listener.id)!
          )
        }
      }
      return
    }
    if (!inFlight) {
      if (result === 'installed') {
        for (const listener of liveCapacityListeners) {
          addLocalWatchListener(rootKey, listener)
        }
      } else if (result === 'capacity') {
        const retryListeners = new Map(
          liveCapacityListeners.map((listener) => [listener.id, listener])
        )
        if (senderIsCurrent) {
          retryListeners.set(sender.id, sender)
        }
        scheduleLocalCapacityRetry(rootKey, worktreePath, retryListeners, subscribeLocalWatcher)
      }
    }
    if (
      result === 'installed' &&
      watcherLifecycleState.watchedRoots.has(rootKey) &&
      senderIsCurrent &&
      (!inFlight || inFlight.listeners.has(sender.id))
    ) {
      addLocalWatchListener(rootKey, sender)
    }
    return
  }

  const cancelToken: LocalWatcherInstallToken = {
    cancelled: false,
    listeners: new Map(),
    abortController: new AbortController()
  }
  watcherLifecycleState.inFlightLocalInstalls.set(rootKey, cancelToken)
  for (const listener of capacityRetryListeners) {
    addInFlightLocalInstallListener(cancelToken, listener)
  }
  addInFlightLocalInstallListener(cancelToken, sender)
  const installPromise = installLocalWatcher(
    rootKey,
    rootPath,
    cancelToken,
    (listeners, waitForRetry) =>
      scheduleLocalCapacityRetry(
        rootKey,
        worktreePath,
        listeners,
        subscribeLocalWatcher,
        waitForRetry
      )
  )
  watcherLifecycleState.pendingLocalInstallPromises.set(rootKey, installPromise)
  try {
    await installPromise
  } finally {
    if (watcherLifecycleState.pendingLocalInstallPromises.get(rootKey) === installPromise) {
      watcherLifecycleState.pendingLocalInstallPromises.delete(rootKey)
    }
  }
}

/** With `handOver`, returns the events this sender had queued but not yet received, so a caller moving coverage to another watch keeps them. */
export function unsubscribeLocalWatcher(
  worktreePath: string,
  senderId: number,
  handOver = false
): FsChangedPayload | undefined {
  const { key: rootKey } = getLocalWatcherRoot(worktreePath)
  forgetCancelledInstallWaiter(cancelledInstallWaiters, rootKey, senderId)
  const suspended = watcherLifecycleState.suspendedLocalWatcherListeners.get(rootKey)
  suspended?.listeners.delete(senderId)
  if (suspended?.listeners.size === 0) {
    watcherLifecycleState.suspendedLocalWatcherListeners.delete(rootKey)
  }
  const capacityRetry = watcherLifecycleState.pendingLocalCapacityRetries.get(rootKey)
  if (capacityRetry) {
    capacityRetry.listeners.delete(senderId)
    if (capacityRetry.listeners.size === 0) {
      clearLocalCapacityRetry(rootKey)
    }
  }
  const inFlight = watcherLifecycleState.inFlightLocalInstalls.get(rootKey)
  if (inFlight) {
    inFlight.listeners.delete(senderId)
    inFlight.cancelled = inFlight.listeners.size === 0
    // Why: last normal disconnect must abort the pending native/forked install (same early-cancel as closeLocalWatcherForWorktreePath).
    if (inFlight.cancelled) {
      inFlight.abortController.abort()
    }
  }

  const root = watcherLifecycleState.watchedRoots.get(rootKey)
  if (!root) {
    return undefined
  }

  const undelivered =
    root.listeners.delete(senderId) && handOver ? undeliveredBatchPayload(root) : undefined

  // Defer teardown when the last subscriber leaves so rapid worktree switches reuse the native watcher.
  if (root.listeners.size === 0) {
    if (root.batch.timer) {
      clearTimeout(root.batch.timer)
      // Why: a cleared handle can't be refresh()ed; null it so a grace-window re-subscribe arms a fresh window.
      root.batch.timer = null
    }
    // Why: duplicate unwatch calls for a root would leak overwritten grace timers; keep just one.
    if (watcherLifecycleState.pendingTeardowns.has(rootKey)) {
      return undelivered
    }

    const teardownTimer = setTimeout(() => {
      watcherLifecycleState.pendingTeardowns.delete(rootKey)
      // Re-check: a new listener may have arrived during the grace period.
      const currentRoot = watcherLifecycleState.watchedRoots.get(rootKey)
      if (!currentRoot || currentRoot.listeners.size > 0) {
        return
      }
      void trackDetachedLocalUnsubscribe(rootKey, currentRoot)
      cancelLocalBatchFlush(currentRoot)
      watcherLifecycleState.watchedRoots.delete(rootKey)
    }, WATCHER_TEARDOWN_GRACE_MS)

    watcherLifecycleState.pendingTeardowns.set(rootKey, teardownTimer)
  }
  return undelivered
}
