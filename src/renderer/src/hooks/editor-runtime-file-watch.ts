import type { FsChangedPayload } from '../../../shared/filesystem-entry-types'
import { subscribeRuntimeFileChanges } from '@/runtime/runtime-file-watch-client'
import { subscribeRuntimeHostContactRegained } from '@/runtime/runtime-host-contact-regained'
import { onRuntimeEnvironmentsRetired } from '@/runtime/runtime-environment-revision'
import { isRuntimeEnvironmentPairingChangedError } from '@/runtime/runtime-environment-pairing-refresh'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'

// A reconnect can refuse the re-watch mid transport swap; without a retry Source Control waits for its 60 s poll.
const PAIRING_REFUSAL_RETRY_DELAYS_MS = [250, 1_000, 4_000]

export function subscribeEditorRuntimeFileWatch(
  target: EditorExternalWatchTarget & { runtimeEnvironmentId: string },
  onPayload: (payload: FsChangedPayload) => void,
  onError: (error: unknown) => void,
  onFirstReady?: () => void
): () => void {
  let readySeen = false
  let disposed = false
  let attempt = 0
  let unsubscribe: (() => void) | null = null
  let pairingRetries = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null

  const clearRetry = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }
  const retryAfterPairingRefusal = (error: unknown, failedAttempt: number, resync: boolean) => {
    if (retryTimer) {
      return true
    }
    const delayMs = PAIRING_REFUSAL_RETRY_DELAYS_MS[pairingRetries]
    if (delayMs === undefined || !isRuntimeEnvironmentPairingChangedError(error)) {
      return false
    }
    pairingRetries += 1
    // No catalog read per watch: main re-reads the current pairing on every subscribe.
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!disposed && attempt === failedAttempt) {
        start(resync)
      }
    }, delayMs)
    return true
  }

  const start = (resync: boolean): void => {
    if (disposed) {
      return
    }
    clearRetry()
    const currentAttempt = ++attempt
    unsubscribe?.()
    unsubscribe = null
    const isCurrent = (): boolean => !disposed && attempt === currentAttempt
    const fail = (error: unknown): void => {
      if (!isCurrent() || retryAfterPairingRefusal(error, currentAttempt, resync)) {
        return
      }
      onError(error)
    }
    void subscribeRuntimeFileChanges(
      {
        target: runtimeTargetForOwnerEnvironment(target.runtimeEnvironmentId),
        worktreeId: target.worktreeId,
        worktreePath: target.worktreePath,
        connectionId: target.connectionId
      },
      (payload) => {
        if (isCurrent()) {
          onPayload(payload)
        }
      },
      fail,
      () => {
        if (isCurrent()) {
          pairingRetries = 0
        }
        if (isCurrent() && !readySeen) {
          readySeen = true
          onFirstReady?.()
        }
      }
    )
      .then((stop) => {
        if (!isCurrent()) {
          stop()
          return
        }
        unsubscribe = stop
        // A restored stream cannot replay file changes missed while contact was lost.
        if (resync) {
          onPayload({
            worktreePath: target.worktreePath,
            events: [{ kind: 'overflow', absolutePath: target.worktreePath }],
            resync: true
          })
        }
      })
      .catch(fail)
  }
  const stopContact = subscribeRuntimeHostContactRegained(target.runtimeEnvironmentId, () => {
    pairingRetries = 0
    start(true)
  })
  const stopRetirement = onRuntimeEnvironmentsRetired((ids) => {
    if (ids.includes(target.runtimeEnvironmentId)) {
      dispose()
    }
  })
  function dispose(): void {
    if (disposed) {
      return
    }
    disposed = true
    attempt += 1
    clearRetry()
    unsubscribe?.()
    unsubscribe = null
    stopContact()
    stopRetirement()
  }
  start(false)
  return dispose
}
