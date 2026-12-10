import { useEffect, useLayoutEffect, useRef } from 'react'
import { subscribeRuntimeEnvironment } from '@/runtime/runtime-environment-pairing-refresh'
import { withBrowserPaneUiRuntimeRpcSource } from '../../../../../shared/runtime-rpc-feature-interaction-source'
import {
  parseBrowserGuestDocumentEvent,
  type BrowserGuestDocumentEvent
} from '../../../../../shared/browser-guest-document-event'

// A dropped watch resumes once the host is back, backing off while it stays away.
const RESUBSCRIBE_MIN_DELAY_MS = 1_000
const RESUBSCRIBE_MAX_DELAY_MS = 30_000

/** The streamed page's document events, which a local webview would deliver to its pane directly. */
export function useRemoteBrowserGuestDocumentWatch({
  enabled,
  environmentId,
  worktree,
  remotePageId,
  onEvent
}: {
  enabled: boolean
  environmentId: string
  worktree: string
  remotePageId: string | null
  onEvent: (event: BrowserGuestDocumentEvent) => void
}): void {
  const onEventRef = useRef(onEvent)
  useLayoutEffect(() => {
    onEventRef.current = onEvent
  }, [onEvent])

  useEffect(() => {
    if (!enabled || !remotePageId) {
      return
    }
    return watchRemoteBrowserGuestDocument({ environmentId, worktree, remotePageId }, (event) =>
      onEventRef.current(event)
    )
  }, [enabled, environmentId, remotePageId, worktree])
}

/** Keeps `browser.grab.watch` open for one page until the returned disposer runs. */
function watchRemoteBrowserGuestDocument(
  page: { environmentId: string; worktree: string; remotePageId: string },
  onEvent: (event: BrowserGuestDocumentEvent) => void
): () => void {
  let disposed = false
  let stopAttempt: (() => void) | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let retryDelay = RESUBSCRIBE_MIN_DELAY_MS
  const scheduleRetry = (): void => {
    if (disposed || retry !== null) {
      return
    }
    retry = setTimeout(subscribe, retryDelay)
    retryDelay = Math.min(retryDelay * 2, RESUBSCRIBE_MAX_DELAY_MS)
  }
  function subscribe(): void {
    retry = null
    let ended = false
    let unsubscribe: (() => void) | null = null
    const stop = (): void => {
      ended = true
      unsubscribe?.()
      unsubscribe = null
    }
    stopAttempt = stop
    const finish = (documentLost: boolean): void => {
      if (ended || disposed) {
        return
      }
      stop()
      stopAttempt = null
      if (documentLost) {
        onEvent({ type: 'documentStart' })
      }
      scheduleRetry()
    }
    void subscribeRuntimeEnvironment(
      {
        selector: page.environmentId,
        method: 'browser.grab.watch',
        params: withBrowserPaneUiRuntimeRpcSource({
          worktree: page.worktree,
          page: page.remotePageId
        }),
        timeoutMs: 15_000
      },
      {
        onResponse: (response) => {
          if (ended || disposed) {
            return
          }
          if (!response.ok) {
            finish(true)
            return
          }
          const event = parseBrowserGuestDocumentEvent(response.result)
          if (event?.type === 'end') {
            finish(true)
          } else if (event) {
            retryDelay = RESUBSCRIBE_MIN_DELAY_MS
            onEvent(event)
          }
        },
        onError: () => finish(true),
        onClose: () => finish(true)
      }
    )
      .then((subscription) => {
        if (ended || disposed) {
          subscription.unsubscribe()
        } else {
          unsubscribe = subscription.unsubscribe
        }
      })
      .catch(() => finish(false))
  }
  subscribe()
  return () => {
    disposed = true
    if (retry !== null) {
      clearTimeout(retry)
    }
    stopAttempt?.()
  }
}
