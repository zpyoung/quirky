import type { RuntimeRpcResponse } from '../../../../../shared/runtime-rpc-envelope'
import { readBrowserScreencastFrameSeq } from '../../../../../shared/browser-screencast-protocol'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type {
  BrowserScreencastReadyResult,
  BrowserScreencastResult
} from '../../../../../shared/runtime-types'
import { withBrowserPaneUiRuntimeRpcSource } from '../../../../../shared/runtime-rpc-feature-interaction-source'
import { e2eConfig } from '@/lib/e2e-config'
import { isRemoteBrowserPageMissingCode } from './remote-browser-stream-errors'
import type {
  RemoteBrowserDialogPage,
  RemoteBrowserJavaScriptDialog
} from './remote-browser-javascript-dialog'
import type { RemoteBrowserViewportSize } from './remote-browser-stream-tokens'
import { showRemoteBrowserDownloadNotice } from './remote-browser-download-notice'
import type {
  BrowserScreencastContextMenuResult,
  BrowserScreencastDriverResult,
  BrowserScreencastPointer
} from '../../../../../shared/runtime-browser-contracts'
import type { BrowserAgentPointerPoint } from '../../../../../shared/browser-agent-activity-contract'
import type { RemoteBrowserPagePrompts } from './remote-browser-page-prompts'
import { supportsLocalStreamedBrowserFiles } from './remote-browser-viewer-files'

export type RemoteBrowserScreencastSubscribe = (
  args: { selector: string; method: string; params?: unknown; timeoutMs?: number },
  callbacks: {
    onResponse: (response: RuntimeRpcResponse<unknown>) => void
    onBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void
    onError?: (error: { code: string; message: string }) => void
    onClose?: () => void
  }
) => Promise<{ unsubscribe: () => void }>

export type RemoteBrowserScreencastRequest = {
  environmentId: string
  worktree: string
  pageId: string
  viewportSize: RemoteBrowserViewportSize | null
  deviceScaleFactor: number
}

type E2eRemoteBrowserScreencastWindow = Window & {
  __remoteBrowserScreencastObserver?: { snapshot: () => { subscribeCount: number } }
}

let e2eScreencastSubscribeCount = 0

function recordE2eScreencastSubscribe(): void {
  if (!e2eConfig.exposeStore || typeof window === 'undefined') {
    return
  }
  e2eScreencastSubscribeCount += 1
  const target = window as E2eRemoteBrowserScreencastWindow
  target.__remoteBrowserScreencastObserver ??= {
    snapshot: () => ({ subscribeCount: e2eScreencastSubscribeCount })
  }
}

// Why: isCurrent gates the two channels the runtime can deliver a stale event on; frames and close
// carry their own supersession checks downstream, so they are forwarded unguarded.
export type RemoteBrowserScreencastEvents = {
  isCurrent: () => boolean
  onReady: (event: BrowserScreencastReadyResult) => void
  onDriver?: (event: BrowserScreencastDriverResult) => void
  onPointer?: (pointer: BrowserScreencastPointer) => void
  onAgentCursor?: (point: BrowserAgentPointerPoint | null) => void
  onContextMenu?: (event: BrowserScreencastContextMenuResult) => void
  onEnded: () => void
  onFailed: (message: string) => void
  // Why: a transport-level error reports without closing the stream, which the runtime still owns.
  onTransportError: (message: string) => void
  onPageMissing: () => void
  onFrame: (bytes: Uint8Array<ArrayBufferLike>) => void
  onClosed: () => void
  /** This stream's page dialog; a stopped stream's host dismisses it, so it closes with the stream. */
  javaScriptDialog: RemoteBrowserJavaScriptDialog
  pagePrompts?: RemoteBrowserPagePrompts
}

// Translates one runtime screencast subscription's raw RPC envelope traffic into the semantic
// events a pane cares about.
export async function openRemoteBrowserScreencastStream(
  subscribe: RemoteBrowserScreencastSubscribe,
  request: RemoteBrowserScreencastRequest,
  events: RemoteBrowserScreencastEvents
): Promise<{ unsubscribe: () => void }> {
  recordE2eScreencastSubscribe()
  const dialogPage: RemoteBrowserDialogPage = {
    target: { kind: 'environment', environmentId: request.environmentId },
    worktree: request.worktree,
    pageId: request.pageId
  }
  const ackLifetime = new AbortController()
  let ackSubscriptionId: string | undefined
  let pendingAck: number | null = null
  let ackInFlight = false
  const sendAck = (): void => {
    if (
      !ackSubscriptionId ||
      pendingAck === null ||
      ackInFlight ||
      !events.isCurrent() ||
      ackLifetime.signal.aborted
    ) {
      return
    }
    const seq = pendingAck
    pendingAck = null
    ackInFlight = true
    void callRuntimeRpc(
      dialogPage.target,
      'browser.screencast.ack',
      { subscriptionId: ackSubscriptionId, seq },
      {
        skipCompatibilityCheck: true,
        suppressFeatureInteraction: true,
        timeoutMs: 5000,
        signal: ackLifetime.signal
      }
    )
      .catch(() => {})
      .finally(() => {
        ackInFlight = false
        sendAck()
      })
  }
  const subscription = await subscribe(
    {
      selector: request.environmentId,
      method: 'browser.screencast',
      params: withBrowserPaneUiRuntimeRpcSource({
        worktree: request.worktree,
        page: request.pageId,
        format: 'jpeg',
        quality: 70,
        maxWidth: 3840,
        maxHeight: 2160,
        viewportWidth: request.viewportSize?.width,
        viewportHeight: request.viewportSize?.height,
        // A viewport preset brings its own device; otherwise the page renders at this display's scale.
        deviceScaleFactor:
          request.viewportSize?.device?.deviceScaleFactor ?? request.deviceScaleFactor,
        mobile: request.viewportSize?.device?.mobile === true,
        downloads: 1,
        driverEvents: 1,
        pointerEvents: 1,
        frameAck: 1,
        ...(events.pagePrompts ? { pagePrompts: 1 } : {}),
        ...(events.onAgentCursor ? { agentCursor: 1 } : {}),
        ...(events.onContextMenu ? { contextMenus: 1 } : {}),
        ...(supportsLocalStreamedBrowserFiles() ? { fileTransfers: 1 } : {}),
        // Pace by time, not by skipping frames: a skipped frame on a static page (one hover repaint) never arrives, while the host holds the newest paced frame.
        everyNthFrame: 1,
        minFrameIntervalMs: 33
      }),
      timeoutMs: 15_000
    },
    {
      onResponse: (response) => {
        if (
          response.ok &&
          response.result &&
          typeof response.result === 'object' &&
          'type' in response.result &&
          response.result.type === 'ready' &&
          'frameAck' in response.result &&
          response.result.frameAck === true &&
          'subscriptionId' in response.result &&
          typeof response.result.subscriptionId === 'string'
        ) {
          ackSubscriptionId = response.result.subscriptionId
        }
        dispatchScreencastResponse(response, events, dialogPage)
      },
      onBinary: (bytes) => {
        if (ackSubscriptionId && events.isCurrent()) {
          const seq = readBrowserScreencastFrameSeq(bytes)
          if (seq !== null) {
            pendingAck = Math.max(pendingAck ?? 0, seq)
            sendAck()
          }
        }
        events.onFrame(bytes)
      },
      onError: (error) => {
        if (!events.isCurrent()) {
          return
        }
        if (isRemoteBrowserPageMissingCode(error.code)) {
          events.onPageMissing()
          return
        }
        events.onTransportError(error.message)
      },
      onClose: () => {
        ackLifetime.abort()
        events.pagePrompts?.closeAll()
        events.javaScriptDialog.close()
        events.onClosed()
      }
    }
  )
  return {
    unsubscribe: () => {
      ackLifetime.abort()
      events.javaScriptDialog.close()
      events.pagePrompts?.closeAll()
      subscription.unsubscribe()
    }
  }
}

function dispatchScreencastResponse(
  response: RuntimeRpcResponse<unknown>,
  events: RemoteBrowserScreencastEvents,
  dialogPage: RemoteBrowserDialogPage
): void {
  if (!events.isCurrent()) {
    return
  }
  if (response.ok === false) {
    if (isRemoteBrowserPageMissingCode(response.error.code)) {
      events.onPageMissing()
      return
    }
    events.onFailed(response.error.message)
    return
  }
  if (!response.result || typeof response.result !== 'object' || !('type' in response.result)) {
    return
  }
  const event = response.result as BrowserScreencastResult
  if (event.type === 'ready') {
    events.onReady(event)
    if (event.driver) {
      events.onDriver?.({
        type: 'driver',
        subscriptionId: event.subscriptionId,
        driver: event.driver
      })
    }
  } else if (event.type === 'end') {
    events.pagePrompts?.closeAll()
    events.onEnded()
  } else if (event.type === 'dialog') {
    events.javaScriptDialog.show(event, dialogPage, response._meta.runtimeId)
  } else if (event.type === 'dialogClosed') {
    events.javaScriptDialog.close()
  } else if (event.type === 'driver') {
    events.onDriver?.(event)
  } else if (event.type === 'pointer') {
    events.onPointer?.(event.pointer)
  } else if (event.type === 'agentCursor') {
    events.onAgentCursor?.(event.point)
  } else if (event.type === 'contextMenu') {
    events.onContextMenu?.(event)
  } else if (event.type === 'fileChooser') {
    events.pagePrompts?.chooseFiles(event.request, dialogPage, response._meta.runtimeId)
  } else if (event.type === 'fileChooserClosed') {
    events.pagePrompts?.close(event.requestId)
  } else if (event.type === 'pagePrompt') {
    events.pagePrompts?.show(event.request, dialogPage, response._meta.runtimeId)
  } else if (event.type === 'pagePromptClosed') {
    events.pagePrompts?.close(event.requestId)
  } else if (event.type === 'downloadRequested' || event.type === 'downloadFinished') {
    showRemoteBrowserDownloadNotice(
      event,
      dialogPage.target.kind === 'environment' ? dialogPage.target.environmentId : ''
    )
  } else if (event.type === 'error') {
    events.onFailed(event.message)
  }
}
