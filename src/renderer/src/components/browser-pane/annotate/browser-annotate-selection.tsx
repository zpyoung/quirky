import { Copy, MessageSquarePlus, Scissors, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import type { RefObject } from 'react'
import type { BrowserGrabPayload } from '../../../../../shared/browser-grab-types'
import {
  forgetBrowserOverlayTarget,
  getLiveBrowserAnnotationRect,
  mapGuestRectToContainer,
  type BrowserOverlayViewport,
  type OverlayRectSource
} from '../describe-page/browser-annotation-geometry'
import { browserElementSelectionKey } from './browser-element-selection'
import type { BrowserPageGrabAnnotations } from './use-browser-page-grab-annotations'

export function BrowserAnnotateSelectionBar({
  selected,
  actions
}: {
  selected: readonly BrowserGrabPayload[]
  actions: BrowserPageGrabAnnotations
}) {
  if (selected.length === 0) {
    return null
  }
  const {
    removeSelectedElement,
    clearSelectedElements,
    handleSelectionKey,
    openSelectionAnnotation,
    grabIntent
  } = actions
  const buttons = [
    {
      Icon: Copy,
      label: translate('browser.annotateSelection.copy', 'Copy selected elements'),
      onClick: () => handleSelectionKey('copy')
    },
    {
      Icon: Scissors,
      label: translate('browser.annotateSelection.cut', 'Cut selected elements'),
      onClick: () => handleSelectionKey('cut')
    },
    {
      Icon: X,
      label: translate('browser.annotateSelection.clear', 'Clear selection'),
      onClick: clearSelectedElements
    }
  ]
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-1 border-t border-border pt-1"
      role="group"
      aria-label={translate('browser.annotateSelection.label', 'Selected elements')}
    >
      <div className="flex max-w-72 min-w-0 gap-1 overflow-x-auto">
        {selected.map((item, index) => (
          <Button
            key={browserElementSelectionKey(item)}
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            aria-label={translate('browser.annotateSelection.remove', 'Remove element {{index}}', {
              index: index + 1
            })}
            onClick={() => removeSelectedElement(index)}
          >
            <span className="font-mono text-2xs">{index + 1}</span>
            <span className="max-w-20 truncate">
              {item.target.accessibility.accessibleName ||
                item.target.textSnippet ||
                item.target.tagName}
            </span>
            <X />
          </Button>
        ))}
      </div>
      {grabIntent === 'annotate' ? (
        <Button type="button" size="xs" onClick={openSelectionAnnotation}>
          <MessageSquarePlus />
          {translate('browser.toolbar.annotate', 'Annotate')}
        </Button>
      ) : null}
      {buttons.map(({ Icon, label, onClick }) => (
        <Tooltip key={label}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={label}
              onClick={onClick}
            >
              <Icon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}

export function BrowserAnnotateSelectionOutlines({
  selected,
  containerRef,
  guestSurfaceRef,
  viewport
}: {
  selected: readonly BrowserGrabPayload[]
  containerRef: RefObject<HTMLDivElement | null>
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  viewport: BrowserOverlayViewport
}) {
  if (selected.length === 0) {
    return null
  }
  const container = containerRef.current?.getBoundingClientRect()
  const surface = guestSurfaceRef.current?.getBoundingClientRect()
  const sharedViewport = forgetBrowserOverlayTarget(viewport)
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {selected.map((payload, index) => {
        const rect = mapGuestRectToContainer(
          getLiveBrowserAnnotationRect(payload, sharedViewport),
          container,
          surface,
          viewport.guest?.viewportWidth ?? payload.page.viewportWidth
        )
        return (
          <div
            key={browserElementSelectionKey(payload)}
            className="absolute border border-primary bg-primary/10"
            style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
          >
            <span className="absolute top-0 left-0 rounded-br-sm bg-primary px-1 text-3xs text-primary-foreground">
              {index + 1}
            </span>
          </div>
        )
      })}
    </div>
  )
}
