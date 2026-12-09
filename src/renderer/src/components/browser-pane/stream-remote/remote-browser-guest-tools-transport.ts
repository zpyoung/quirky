import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type {
  BrowserGrabResult,
  BrowserCaptureSelectionScreenshotResult,
  BrowserExtractHoverResult,
  BrowserSetGrabModeResult
} from '../../../../../shared/browser-grab-types'
import type { BrowserGuestToolsTransport } from '../annotate/browser-guest-tools-transport'
import type { RemoteBrowserInputQueue } from './remote-browser-input-queue'

const GRAB_RPC_TIMEOUT_MS = 15_000
const GRAB_AWAIT_RPC_TIMEOUT_MS = 135_000

/** Runs guest tools on the page's host, after any pointer input the user made first. */
export function createRemoteBrowserGuestToolsTransport({
  target,
  worktree,
  remotePage,
  inputQueue
}: {
  target: RuntimeClientTarget
  worktree: string
  remotePage: string | null
  inputQueue: RemoteBrowserInputQueue
}): BrowserGuestToolsTransport {
  const awaitingSelections = new Set<AbortController>()

  const call = async <T>(
    method: string,
    params: Record<string, unknown>,
    options: { signal?: AbortSignal } = {}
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

  return {
    setGrabMode: ({ enabled }) => {
      return inputQueue.enqueue(async (): Promise<BrowserSetGrabModeResult> => {
        try {
          return (
            (await call<BrowserSetGrabModeResult>('browser.grab.setMode', { enabled })) ?? {
              ok: false,
              reason: 'not-ready'
            }
          )
        } catch {
          return enabled ? { ok: false, reason: 'injection-failed' } : { ok: true }
        }
      })
    },
    // Not queued: it waits for a click, and the click must be able to reach the page meanwhile.
    awaitGrabSelection: async ({ opId }): Promise<BrowserGrabResult> => {
      const controller = new AbortController()
      awaitingSelections.add(controller)
      try {
        return (
          (await call<BrowserGrabResult>(
            'browser.grab.await',
            { opId },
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
    cancelGrab: async (): Promise<boolean> => {
      // A rearm during the round trip starts a new wait that this cancel must not end.
      const cancelledSelections = [...awaitingSelections]
      // Ask the host to settle the pick first; aborting alone would leave its overlay armed until the call closes.
      const cancelled = await inputQueue.enqueue(() =>
        call<{ cancelled: boolean }>('browser.grab.cancel', {})
          .then((result) => result?.cancelled ?? false)
          .catch(() => false)
      )
      for (const controller of cancelledSelections) {
        controller.abort()
      }
      return cancelled
    },
    captureSelectionScreenshot: ({ rect }) => {
      return inputQueue.enqueue(async (): Promise<BrowserCaptureSelectionScreenshotResult> => {
        try {
          return (
            (await call<BrowserCaptureSelectionScreenshotResult>('browser.grab.captureSelection', {
              rect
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
