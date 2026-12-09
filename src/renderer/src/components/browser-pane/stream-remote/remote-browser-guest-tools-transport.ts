import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type {
  BrowserGrabResult,
  BrowserCaptureSelectionScreenshotResult,
  BrowserExtractHoverResult,
  BrowserNavigateGrabResult,
  BrowserNavigateGrabArgs,
  BrowserSetGrabLabelAvoidAreaArgs,
  BrowserSetGrabModeResult
} from '../../../../../shared/browser-grab-types'
import {
  BROWSER_GRAB_CLEAN_VIEWER_BUDGET_MS,
  type BrowserCaptureCleanPageArgs,
  type BrowserCleanPageCapture
} from '../../../../../shared/browser-grab-clean-capture'
import type { BrowserGuestToolsTransport } from '../annotate/browser-guest-tools-transport'
import type { RemoteBrowserInputQueue } from './remote-browser-input-queue'

const GRAB_RPC_TIMEOUT_MS = 15_000
const GRAB_AWAIT_RPC_TIMEOUT_MS = 135_000

/** Runs guest tools on the page's host, after any pointer input the user made first. */
export function createRemoteBrowserGuestToolsTransport({
  target,
  worktree,
  remotePage,
  scopedRequests = false,
  inputQueue
}: {
  target: RuntimeClientTarget
  worktree: string
  remotePage: string | null
  scopedRequests?: boolean
  inputQueue: RemoteBrowserInputQueue
}): BrowserGuestToolsTransport {
  const awaitingSelections = new Map<AbortController, string | undefined>()
  const queuedStarts = new Map<string, { retired: boolean }>()
  let currentRequestId: string | undefined
  let navigation: { retired: boolean } | undefined

  const call = async <T>(
    method: string,
    params: Record<string, unknown>,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<T | null> => {
    if (!remotePage) {
      return null
    }
    return callRuntimeRpc<T>(
      target,
      method,
      { ...params, worktree, page: remotePage },
      {
        // Give the host's 120-second selection deadline time to arrive.
        timeoutMs: options.signal ? GRAB_AWAIT_RPC_TIMEOUT_MS : GRAB_RPC_TIMEOUT_MS,
        ...options,
        suppressFeatureInteraction: true
      }
    )
  }

  const enqueueStart = <R>(
    requestId: string | undefined,
    retired: R,
    start: () => Promise<R>
  ): Promise<R> => {
    if (!requestId) {
      return inputQueue.enqueue(start)
    }
    const pending = { retired: false }
    queuedStarts.set(requestId, pending)
    return inputQueue
      .enqueue(() => {
        if (queuedStarts.get(requestId) === pending) {
          queuedStarts.delete(requestId)
        }
        return pending.retired ? Promise.resolve(retired) : start()
      })
      .finally(() => {
        if (queuedStarts.get(requestId) === pending) {
          queuedStarts.delete(requestId)
        }
      })
  }

  return {
    scopedRequests,
    ...(scopedRequests
      ? {
          captureCleanPage: ({ requestId }: BrowserCaptureCleanPageArgs, signal: AbortSignal) =>
            enqueueStart(requestId, null, () => {
              if (signal.aborted) {
                return Promise.resolve(null)
              }
              return call<BrowserCleanPageCapture>(
                'browser.grab.captureClean',
                { requestId },
                { signal, timeoutMs: BROWSER_GRAB_CLEAN_VIEWER_BUDGET_MS }
              )
            }),
          setGrabLabelAvoidArea: ({ area }: BrowserSetGrabLabelAvoidAreaArgs) =>
            call<boolean>('browser.grab.labelAvoidArea', { area }).then(
              (result) => result ?? false
            ),
          grabPickedElementPresent: ({ selectionId }: { selectionId: string }) =>
            call<boolean>('browser.grab.pickedPresent', { selectionId }),
          navigateGrabSelection: ({
            direction
          }: BrowserNavigateGrabArgs): Promise<BrowserNavigateGrabResult> => {
            if (navigation) {
              return Promise.resolve({ ok: false, reason: 'Navigation in progress' })
            }
            const pending = { retired: false }
            navigation = pending
            return inputQueue
              .enqueue(async (): Promise<BrowserNavigateGrabResult> => {
                if (pending.retired) {
                  return { ok: false, reason: 'Cancelled' }
                }
                return (
                  (await call<BrowserNavigateGrabResult>('browser.grab.navigate', {
                    direction
                  })) ?? { ok: false, reason: 'Page unavailable' }
                )
              })
              .finally(() => {
                if (navigation === pending) {
                  navigation = undefined
                }
              })
          }
        }
      : {}),
    setGrabMode: ({ enabled, requestId, paletteKeys }) => {
      if (enabled) {
        currentRequestId = requestId
      }
      return enqueueStart(
        requestId,
        { ok: false, reason: 'not-ready' },
        async (): Promise<BrowserSetGrabModeResult> => {
          try {
            return (
              (await call<BrowserSetGrabModeResult>('browser.grab.setMode', {
                enabled,
                ...(requestId ? { requestId } : {}),
                ...(scopedRequests && paletteKeys ? { paletteKeys } : {})
              })) ?? {
                ok: false,
                reason: 'not-ready'
              }
            )
          } catch {
            return enabled ? { ok: false, reason: 'injection-failed' } : { ok: true }
          }
        }
      )
    },
    // Not queued: it waits for a click, and the click must be able to reach the page meanwhile.
    awaitGrabSelection: async ({ opId, requestId }): Promise<BrowserGrabResult> => {
      const controller = new AbortController()
      awaitingSelections.set(controller, requestId)
      try {
        return (
          (await call<BrowserGrabResult>(
            'browser.grab.await',
            { opId, ...(requestId ? { requestId } : {}) },
            { signal: controller.signal }
          )) ?? { opId, kind: 'error', reason: 'Guest not ready' }
        )
      } catch (error) {
        return controller.signal.aborted
          ? { opId, kind: 'cancelled', reason: 'user' }
          : {
              opId,
              kind: 'error',
              reason: error instanceof Error ? error.message : 'Selection failed'
            }
      } finally {
        awaitingSelections.delete(controller)
      }
    },
    cancelGrab: async ({ requestId }): Promise<boolean> => {
      for (const [id, pending] of queuedStarts) {
        if (requestId === undefined || id === requestId) {
          pending.retired = true
        }
      }
      if (navigation && (requestId === undefined || currentRequestId === requestId)) {
        navigation.retired = true
      }
      const cancelledSelections = [...awaitingSelections].filter(
        ([, id]) => requestId === undefined || id === requestId
      )
      const cancel = () =>
        call<{ cancelled: boolean }>('browser.grab.cancel', requestId ? { requestId } : {})
          .then((result) => result?.cancelled ?? false)
          .catch(() => false)
      // A scoped cancel must reach the host while page admission is waiting.
      const cancelled = await (scopedRequests ? cancel() : inputQueue.enqueue(cancel))
      for (const [controller] of cancelledSelections) {
        controller.abort()
      }
      return cancelled
    },
    captureSelectionScreenshot: ({ rect, selectionId }) => {
      return inputQueue.enqueue(async (): Promise<BrowserCaptureSelectionScreenshotResult> => {
        try {
          return (
            (await call<BrowserCaptureSelectionScreenshotResult>('browser.grab.captureSelection', {
              rect,
              ...(scopedRequests && selectionId ? { selectionId } : {})
            })) ?? { ok: false, reason: 'Guest not ready' }
          )
        } catch (error) {
          return { ok: false, reason: error instanceof Error ? error.message : 'Capture failed' }
        }
      })
    },
    // C/S read the element under the pointer, so they wait for the moves made before the key.
    extractHoverPayload: () => {
      return inputQueue.enqueue(async (): Promise<BrowserExtractHoverResult> => {
        try {
          return (
            (await call<BrowserExtractHoverResult>('browser.grab.extractHover', {})) ?? {
              ok: false,
              reason: 'Guest not ready'
            }
          )
        } catch (error) {
          return { ok: false, reason: error instanceof Error ? error.message : 'Hover read failed' }
        }
      })
    },
    setAnnotationViewportBridge: async ({ enabled, emitViewport, markers, selectionId, token }) => {
      const result = await call<{ applied: boolean }>('browser.grab.viewportBridge', {
        enabled,
        emitViewport,
        markers,
        ...(selectionId === undefined ? {} : { selectionId }),
        token
      })
      return result?.applied ?? false
    },
    // The renderer sees every streamed key before the host, so no guest forwards chords back.
    onGrabModeToggle: () => () => {},
    onGrabActionShortcut: () => () => {}
  }
}
