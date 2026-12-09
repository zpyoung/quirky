import { createPortal } from 'react-dom'
import { useCallback, useState, type RefObject } from 'react'
import { Copy, Image, MessageSquareText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { BrowserGrabLabelAvoidArea } from '../../../../../shared/browser-grab-types'
import { BrowserAnnotatePalette } from './BrowserAnnotatePalette'
import {
  BrowserAnnotateSelectionBar,
  BrowserAnnotateSelectionOutlines
} from './browser-annotate-selection'
import { browserElementSelectionKey } from './browser-element-selection'
import type { BrowserAnnotatePaletteController } from './use-browser-annotate-palette'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { MarkupOverlay } from './MarkupOverlay'
import type { MarkupModeController } from './useMarkupMode'
import type { GrabModeHook } from './useGrabMode'
import {
  getBrowserOverlayAnchor,
  mapGuestRectToContainer,
  type BrowserOverlayViewport,
  type OverlayRectSource
} from '../describe-page/browser-annotation-geometry'
import { BrowserPageAnnotationTray } from './browser-page-annotation-tray'
import { BrowserPageGrabToast } from './browser-page-grab-toast'
import { PendingBrowserAnnotationCard } from './pending-browser-annotation-card'
import type { BrowserPageAnnotationSend } from './use-browser-page-annotation-send'
import type { BrowserPageGrabAnnotations } from './use-browser-page-grab-annotations'

/**
 * Everything the annotate and markup tools paint over a guest: the draw surface, the pending
 * comment card, the annotation tray, the right-click grab menu and the inline confirmation toast.
 *
 * Shared because these overlays are the other half of the toolbar's tool cluster — a surface that
 * offers the tools but not these would arm a picker whose result the reader could never see.
 */
export function BrowserGuestAnnotateOverlays({
  markup,
  palette,
  findOpen,
  toolTargetId,
  onDrawControls,
  grab,
  annotationSend,
  grabAnnotations,
  containerRef,
  markupPortalContainer,
  markupControlsContainer,
  guestSurfaceRef,
  browserOverlayViewport,
  worktreeId,
  currentUrl
}: {
  /** Omitted where the surface draws its own markup over a hidden guest. */
  markup?: MarkupModeController
  palette?: BrowserAnnotatePaletteController
  findOpen?: boolean
  toolTargetId?: string
  onDrawControls?: (element: HTMLDivElement | null) => void
  grab: GrabModeHook
  annotationSend: BrowserPageAnnotationSend
  grabAnnotations: BrowserPageGrabAnnotations
  containerRef: RefObject<HTMLDivElement | null>
  markupPortalContainer?: HTMLDivElement | null
  markupControlsContainer?: HTMLDivElement | null
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  browserOverlayViewport: BrowserOverlayViewport
  worktreeId: string
  currentUrl?: string
}): React.JSX.Element {
  const {
    pendingAnnotationPayload,
    handleAddBrowserAnnotation,
    handleCancelPendingBrowserAnnotation,
    grabIntent,
    grabMenuActionTakenRef,
    handleGrabCopy,
    handleGrabCopyScreenshot,
    grabToast,
    grabToastTimerRef,
    dismissGrabToast,
    setGrabToast
  } = grabAnnotations
  const [drawControls, setDrawControls] = useState<HTMLDivElement | null>(null)
  const [showNotes, setShowNotes] = useState(false)
  const setAvoidArea = grab.transport.setGrabLabelAvoidArea
  const reportAvoidArea = useCallback(
    (area: BrowserGrabLabelAvoidArea | null) => {
      if (toolTargetId) {
        void setAvoidArea?.({ browserPageId: toolTargetId, area }).catch(() => {})
      }
    },
    [setAvoidArea, toolTargetId]
  )
  const draftKey = pendingAnnotationPayload
    ? browserElementSelectionKey(pendingAnnotationPayload)
    : null
  const markupTarget = markupPortalContainer ?? containerRef.current
  const {
    browserAnnotations,
    annotationTraySendOpen,
    handleAnnotationTraySendOpenChange,
    activeGroupId,
    browserAnnotationsPrompt,
    includePageDetails,
    handleIncludePageDetailsChange,
    handleBrowserAnnotationsSentToAgent,
    handleBrowserAnnotationsHandedOff,
    handleCopyBrowserAnnotations,
    browserAnnotationsCopied,
    handleClearBrowserAnnotations,
    handleDeleteBrowserAnnotation,
    handleUpdateBrowserAnnotation
  } = annotationSend

  return (
    <>
      {palette?.activeTool ? (
        <>
          <BrowserAnnotateSelectionOutlines
            selected={grab.selectedPayloads}
            containerRef={containerRef}
            guestSurfaceRef={guestSurfaceRef}
            viewport={browserOverlayViewport}
          />
          <BrowserAnnotatePalette
            palette={palette}
            findOpen={findOpen}
            guestSurfaceRef={guestSurfaceRef}
            onAvoidArea={reportAvoidArea}
            onCopy={() => grabAnnotations.handleGrabActionShortcut('c')}
            onScreenshot={() => grabAnnotations.handleGrabActionShortcut('s')}
            status={
              grab.error ??
              (markup?.state === 'capturing'
                ? translate('browser.annotatePalette.capturing', 'Capturing page…')
                : palette.activeTool !== 'draw'
                  ? translate(
                      'browser.annotatePalette.pickHint',
                      'Shift-click to select more. Hold Option to see through the palette.'
                    )
                  : null)
            }
            actions={
              <>
                <BrowserAnnotateSelectionBar
                  selected={grab.selectedPayloads}
                  actions={grabAnnotations}
                />
                {palette.activeTool === 'draw' && markup?.baseImage && !markupControlsContainer ? (
                  <div ref={onDrawControls ?? setDrawControls} />
                ) : null}
                {browserAnnotations.length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-expanded={showNotes}
                    onClick={() => setShowNotes((shown) => !shown)}
                  >
                    <MessageSquareText />
                    {translate('browser.annotatePalette.notes', 'Notes ({{count}})', {
                      count: browserAnnotations.length
                    })}
                  </Button>
                ) : null}
              </>
            }
          />
        </>
      ) : null}
      {!onDrawControls && markup?.isActive && markup.baseImage && markupTarget
        ? createPortal(
            <MarkupOverlay
              baseImage={markup.baseImage}
              busy={markup.state === 'composing'}
              onComplete={(input) => void markup.complete(input)}
              onCancel={palette?.close ?? markup.cancel}
              initialDocument={markup.initialDocument}
              onDocumentChange={markup.updateDocument}
              ownsKeys={palette?.ownsKeys}
              controlsContainer={markupControlsContainer ?? drawControls}
              paletteControls={!markupControlsContainer && drawControls !== null}
            />,
            markupTarget
          )
        : null}
      {pendingAnnotationPayload ? (
        <PendingBrowserAnnotationCard
          payload={pendingAnnotationPayload}
          draftComment={draftKey ? grabAnnotations.drafts.get(draftKey) : undefined}
          onCommentChange={
            draftKey
              ? (comment) => {
                  if (comment.length > 0) {
                    grabAnnotations.drafts.set(draftKey, comment)
                  } else {
                    grabAnnotations.drafts.delete(draftKey)
                  }
                }
              : undefined
          }
          worktreeId={worktreeId}
          resolveAnchor={(cardHeight) =>
            getBrowserOverlayAnchor(
              pendingAnnotationPayload,
              containerRef.current,
              guestSurfaceRef.current,
              browserOverlayViewport,
              cardHeight
            )
          }
          portalContainer={containerRef.current}
          onAdd={handleAddBrowserAnnotation}
          onCancel={handleCancelPendingBrowserAnnotation}
        />
      ) : null}
      {browserAnnotations.length > 0 && (!palette?.activeTool || showNotes) ? (
        <BrowserPageAnnotationTray
          browserAnnotations={browserAnnotations}
          dockAtTop={Boolean(palette?.activeTool)}
          currentUrl={currentUrl}
          annotationTraySendOpen={annotationTraySendOpen}
          handleAnnotationTraySendOpenChange={handleAnnotationTraySendOpenChange}
          worktreeId={worktreeId}
          activeGroupId={activeGroupId}
          browserAnnotationsPrompt={browserAnnotationsPrompt}
          includePageDetails={includePageDetails}
          handleIncludePageDetailsChange={handleIncludePageDetailsChange}
          handleBrowserAnnotationsSentToAgent={handleBrowserAnnotationsSentToAgent}
          handleBrowserAnnotationsHandedOff={handleBrowserAnnotationsHandedOff}
          handleCopyBrowserAnnotations={handleCopyBrowserAnnotations}
          browserAnnotationsCopied={browserAnnotationsCopied}
          handleClearBrowserAnnotations={handleClearBrowserAnnotations}
          handleDeleteBrowserAnnotation={handleDeleteBrowserAnnotation}
          handleUpdateBrowserAnnotation={handleUpdateBrowserAnnotation}
        />
      ) : null}
      {/* Right-click context dropdown, positioned at the grabbed element's center. */}
      <DropdownMenu
        open={grab.state === 'confirming' && grab.contextMenu && grabIntent === 'copy'}
        onOpenChange={(open) => {
          if (!open && grab.state === 'confirming') {
            // Why: skip rearm if a menu action already handled it — see grabMenuActionTakenRef.
            if (grabMenuActionTakenRef.current) {
              grabMenuActionTakenRef.current = false
              return
            }
            grab.rearm()
          }
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none absolute size-px opacity-0"
            style={(() => {
              if (!grab.payload) {
                return { left: 0, top: 0 }
              }
              const rect = mapGuestRectToContainer(
                grab.payload.target.rectViewport,
                containerRef.current?.getBoundingClientRect(),
                guestSurfaceRef.current?.getBoundingClientRect(),
                grab.payload.page.viewportWidth
              )
              return { left: rect.x + rect.width / 2, top: rect.y + rect.height / 2 }
            })()}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={4}>
          <DropdownMenuItem onSelect={handleGrabCopy}>
            <Copy className="size-3.5" />
            {translate('auto.components.browser.pane.BrowserPane.c2ef0359b9', 'Copy Contents')}
            <DropdownMenuShortcut>C</DropdownMenuShortcut>
          </DropdownMenuItem>
          {grab.payload?.page.selectionId ||
          grab.payload?.screenshot?.dataUrl?.startsWith('data:image/png;base64,') ? (
            <DropdownMenuItem onSelect={handleGrabCopyScreenshot}>
              <Image className="size-3.5" />
              {translate('auto.components.browser.pane.BrowserPane.1ded0d3168', 'Copy Screenshot')}
              <DropdownMenuShortcut>S</DropdownMenuShortcut>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              grabMenuActionTakenRef.current = true
              grab.cancel()
            }}
          >
            {translate('auto.components.browser.pane.BrowserPane.fa6ea61de3', 'Cancel')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Inline toast bubble; flips above the element when near the viewport bottom so it doesn't occlude it. */}
      {grabToast ? (
        <BrowserPageGrabToast
          grabToast={grabToast}
          grabToastTimerRef={grabToastTimerRef}
          dismissGrabToast={dismissGrabToast}
          setGrabToast={setGrabToast}
        />
      ) : null}
    </>
  )
}
