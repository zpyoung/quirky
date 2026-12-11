import type { RuntimeRpcResponse } from '../../../../../shared/runtime-rpc-envelope'
import type { BrowserScreencastViewportUpdate } from '../../../../../shared/browser-screencast-protocol'
import { matchesBrowserDialogStream } from '../../../../../shared/browser-javascript-dialog'
import {
  createRemoteBrowserScreencastControl,
  type ScreencastBinarySender
} from './remote-browser-screencast-control'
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
import { supportsRemoteBrowserDownloadCopies } from './remote-browser-download-copy'
import { saveRemoteBrowserPagePrint } from './remote-browser-page-print'
import type {
  BrowserScreencastContextMenuResult,
  BrowserScreencastDriverResult,
  BrowserScreencastPointer,
  BrowserScreencastViewportUpdatedResult,
  BrowserScreencastViewportUpdateFailedResult
} from '../../../../../shared/runtime-browser-contracts'
import type { BrowserAgentPointerPoint } from '../../../../../shared/browser-agent-activity-contract'
import type { RemoteBrowserPagePrompts } from './remote-browser-page-prompts'
import { supportsLocalStreamedBrowserFiles } from './remote-browser-viewer-files'
import { isWebClientLocation } from '@/lib/web-client-location'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/runtime-environment-revision'

export type RemoteBrowserScreencastSubscribe = (
  args: { selector: string; method: string; params?: unknown; timeoutMs?: number },
  callbacks: {
    onResponse: (response: RuntimeRpcResponse<unknown>) => void
    onBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void
    onError?: (error: { code: string; message: string }) => void
    onClose?: () => void
  }
) => Promise<{ unsubscribe: () => void } & ScreencastBinarySender>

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
  onViewportUpdated?: (event: BrowserScreencastViewportUpdatedResult) => void
  onViewportUpdateFailed?: (event: BrowserScreencastViewportUpdateFailedResult) => void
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
): Promise<{
  unsubscribe: () => void
  updateViewport: (viewport: BrowserScreencastViewportUpdate) => Promise<boolean> | null
}> {
  recordE2eScreencastSubscribe()
  const pairingRevision = captureRuntimeEnvironmentRequestRevision(request.environmentId)
  const dialogPage: RemoteBrowserDialogPage = {
    target: { kind: 'environment', environmentId: request.environmentId },
    worktree: request.worktree,
    pageId: request.pageId
  }
  const control = createRemoteBrowserScreencastControl(dialogPage.target, events.isCurrent)
  let ready: BrowserScreencastReadyResult | null = null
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
        ...(supportsRemoteBrowserDownloadCopies() ? { downloadCopyStreams: 1 } : {}),
        ...(isWebClientLocation() ? {} : { prints: 1 }),
        driverEvents: 1,
        pointerEvents: 1,
        frameAck: 1,
        binaryControl: 1,
        scopedDialogs: 1,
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
      onResponse: (response) =>
        dispatchScreencastResponse(
          response,
          events,
          dialogPage,
          pairingRevision,
          ready,
          (event) => {
            ready = event
            control.onReady(event)
          }
        ),
      onBinary: (bytes) => {
        control.noteFrame(bytes)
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
        control.dispose()
        events.pagePrompts?.closeAll()
        events.javaScriptDialog.close()
        events.onClosed()
      }
    }
  )
  control.attach(subscription)
  return {
    updateViewport: control.updateViewport,
    unsubscribe: () => {
      control.dispose()
      events.javaScriptDialog.close()
      events.pagePrompts?.closeAll()
      subscription.unsubscribe()
    }
  }
}

function dispatchScreencastResponse(
  response: RuntimeRpcResponse<unknown>,
  events: RemoteBrowserScreencastEvents,
  dialogPage: RemoteBrowserDialogPage,
  pairingRevision: number | undefined,
  ready: BrowserScreencastReadyResult | null,
  onReady: (event: BrowserScreencastReadyResult) => void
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
    onReady(event)
    events.onReady(event)
    if (event.driver) {
      events.onDriver?.({
        type: 'driver',
        subscriptionId: event.subscriptionId,
        driver: event.driver
      })
    }
  } else if (event.type === 'viewportUpdated') {
    events.onViewportUpdated?.(event)
  } else if (event.type === 'viewportUpdateFailed') {
    events.onViewportUpdateFailed?.(event)
  } else if (event.type === 'end') {
    events.pagePrompts?.closeAll()
    events.javaScriptDialog.close()
    events.onEnded()
  } else if (event.type === 'dialog') {
    if (matchesBrowserDialogStream(ready, event.receipt)) {
      events.javaScriptDialog.show(event, dialogPage, response._meta.runtimeId)
    }
  } else if (event.type === 'dialogClosed') {
    if (matchesBrowserDialogStream(ready, event.receipt)) {
      events.javaScriptDialog.close(event.receipt)
    }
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
  } else if (
    (event.type === 'downloadRequested' || event.type === 'downloadFinished') &&
    dialogPage.target.kind === 'environment'
  ) {
    showRemoteBrowserDownloadNotice(
      event,
      dialogPage.target.environmentId,
      pairingRevision,
      response._meta.runtimeId
    )
  } else if (event.type === 'print' && !isWebClientLocation()) {
    void saveRemoteBrowserPagePrint(
      dialogPage.target,
      event,
      pairingRevision,
      response._meta.runtimeId
    )
  } else if (event.type === 'error') {
    events.onFailed(event.message)
  }
}
