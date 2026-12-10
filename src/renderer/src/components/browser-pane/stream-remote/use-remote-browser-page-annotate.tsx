import { useCallback, useMemo, useState } from 'react'
import { isBlankBrowserUrl } from '@/lib/browser-palette-search'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser-workspace-types'
import { useMarkupMode, type MarkupCaptureContext } from '../annotate/useMarkupMode'
import { deliverMarkupToClipboard } from '../annotate/markup-clipboard-delivery'
import { useBrowserGuestAnnotateTools } from '../annotate/use-browser-guest-annotate-tools'
import { BrowserGuestAnnotateOverlays } from '../annotate/browser-guest-annotate-overlays'
import { BrowserGuestGrabBanner } from '../annotate/browser-guest-grab-banner'
import type {
  BrowserChromeElementTools,
  BrowserChromeMarkupTool,
  BrowserChromeNoteActions
} from '../assemble-chrome/browser-annotate-split-button'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import { createRemoteBrowserGuestToolsTransport } from './remote-browser-guest-tools-transport'
import { useRemoteBrowserGuestDocumentWatch } from './use-remote-browser-guest-document-watch'
import type { RemoteBrowserInputQueue } from './remote-browser-input-queue'

export type RemoteBrowserAnnotateTools = {
  tools: BrowserChromeElementTools
  markup: BrowserChromeMarkupTool
  notes: BrowserChromeNoteActions
}

/** Annotate, Grab and Draw for a streamed page: the shared picker, run on the host that renders it. */
export function useRemoteBrowserPageAnnotate({
  browserTab,
  workspaceId,
  worktreeId,
  isActive,
  chromeShortcutScope,
  busy,
  frameUrl,
  stagedPage,
  grabSupported,
  grabV2,
  imageRef,
  remoteViewportRef,
  runtimeEnvironmentId,
  remotePageId,
  runtimeWorktree,
  inputQueue
}: {
  browserTab: BrowserPageState
  workspaceId: string
  worktreeId: string
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  busy: boolean
  frameUrl: string | null
  stagedPage: boolean
  grabSupported: boolean
  grabV2: boolean
  imageRef: React.RefObject<HTMLImageElement | null>
  remoteViewportRef: React.MutableRefObject<HTMLDivElement | null>
  runtimeEnvironmentId: string
  remotePageId: string | null
  runtimeWorktree: string
  inputQueue: RemoteBrowserInputQueue
}) {
  const [drawControls, setDrawControls] = useState<HTMLDivElement | null>(null)
  const markup = useMarkupMode({
    getCaptureContext: useCallback((): MarkupCaptureContext | null => {
      const element = imageRef.current
      if (!element || !remoteViewportRef.current) {
        return null
      }
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        return null
      }
      return {
        source: { kind: 'image', element },
        cssWidth: rect.width,
        cssHeight: rect.height,
        outputScale: window.devicePixelRatio || 1
      }
    }, [imageRef, remoteViewportRef]),
    onDeliver: deliverMarkupToClipboard
  })

  // Hosts without the picker, and pages the host has not created yet, have nothing to pick on.
  const toolsAvailable = grabSupported && !stagedPage && remotePageId !== null
  const toolsDisabled =
    busy || frameUrl === null || browserTab.loadError !== null || isBlankBrowserUrl(browserTab.url)
  const transport = useMemo(
    () =>
      createRemoteBrowserGuestToolsTransport({
        target: { kind: 'environment', environmentId: runtimeEnvironmentId },
        worktree: runtimeWorktree,
        remotePage: remotePageId,
        scopedRequests: grabV2,
        inputQueue
      }),
    [grabV2, inputQueue, remotePageId, runtimeEnvironmentId, runtimeWorktree]
  )
  const annotate = useBrowserGuestAnnotateTools({
    browserPageId: browserTab.id,
    toolTargetId: toolsAvailable ? remotePageId : '',
    worktreeId,
    isActive,
    toolsDisabled,
    markupIsActive: markup.isActive,
    markup,
    containerRef: remoteViewportRef,
    guestSurfaceRef: imageRef,
    currentDocumentUrl: browserTab.url,
    transport,
    shortcuts: { workspaceId, chromeShortcutScope }
  })
  useRemoteBrowserGuestDocumentWatch({
    enabled: toolsAvailable && isActive,
    environmentId: runtimeEnvironmentId,
    worktree: runtimeWorktree,
    remotePageId,
    onEvent: annotate.viewportBridge.handleGuestDocumentEvent
  })

  const annotateTools: RemoteBrowserAnnotateTools = {
    tools: annotate.elementTools,
    markup: {
      active: markup.isActive,
      disabled: annotate.palette
        ? !isActive || toolsDisabled
        : !frameUrl || (!markup.isActive && annotate.grab.state !== 'idle'),
      onToggle: () =>
        annotate.palette
          ? annotate.palette.select('draw', true)
          : markup.isActive
            ? markup.cancel()
            : void markup.start(),
      canShowDiscoveryHint: isActive
    },
    notes: annotate.notes
  }

  return {
    markup,
    palette: annotate.palette,
    drawControls,
    pickerAvailable: toolsAvailable,
    annotateTools,
    annotateBanner: annotate.palette ? null : (
      <BrowserGuestGrabBanner tools={annotate} worktreeId={worktreeId} />
    ),
    annotateOverlays: (
      <BrowserGuestAnnotateOverlays
        markup={markup}
        onDrawControls={setDrawControls}
        palette={annotate.palette}
        toolTargetId={remotePageId ?? undefined}
        grab={annotate.grab}
        annotationSend={annotate.annotationSend}
        grabAnnotations={annotate.grabAnnotations}
        containerRef={remoteViewportRef}
        guestSurfaceRef={imageRef}
        browserOverlayViewport={annotate.browserOverlayViewport}
        worktreeId={worktreeId}
        currentUrl={browserTab.url}
      />
    ),
    // While the picker is armed it owns the pointer: hover and right presses go to the page.
    pagePointerOwned: annotate.grab.state === 'armed' || annotate.grab.state === 'awaiting'
  }
}
