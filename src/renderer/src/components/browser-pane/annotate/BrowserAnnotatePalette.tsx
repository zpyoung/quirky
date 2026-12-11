import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Copy, Crosshair, Grip, Image, MessageSquarePlus, PenTool, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { BrowserGrabLabelAvoidArea } from '../../../../../shared/browser-grab-types'
import type { OverlayRectSource } from '../describe-page/browser-annotation-geometry'
import {
  DEFAULT_PALETTE_POSITION,
  movePalette,
  readPalettePosition,
  savePalettePosition,
  type PalettePosition
} from './annotate-palette-position'
import type {
  BrowserAnnotatePaletteController,
  BrowserAnnotateTool
} from './use-browser-annotate-palette'

const TOOLS = [
  { tool: 'copy', Icon: Crosshair, key: 'G' },
  { tool: 'annotate', Icon: MessageSquarePlus, key: 'A' },
  { tool: 'draw', Icon: PenTool, key: 'D' }
] as const

function toolLabel(tool: BrowserAnnotateTool): string {
  switch (tool) {
    case 'copy':
      return translate('browser.toolbar.grab', 'Grab')
    case 'annotate':
      return translate('browser.toolbar.annotate', 'Annotate')
    case 'draw':
      return translate('browser.toolbar.draw', 'Draw')
  }
}

type Drag = {
  id: number
  x: number
  y: number
  travelX: number
  travelY: number
  origin: PalettePosition
}

export function BrowserAnnotatePalette({
  palette,
  guestSurfaceRef,
  findOpen,
  status,
  actions,
  onAvoidArea,
  onCopy,
  onScreenshot
}: {
  palette: BrowserAnnotatePaletteController
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  findOpen?: boolean
  status?: string | null
  actions?: ReactNode
  onAvoidArea?: (area: BrowserGrabLabelAvoidArea | null) => void
  onCopy: () => void
  onScreenshot: () => void
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [position, setPosition] = useState(readPalettePosition)
  const [preview, setPreview] = useState<PalettePosition | null>(null)
  const shown = preview ?? position
  const { activeTool, seeThrough } = palette
  const dragging = preview !== null
  useLayoutEffect(() => {
    const panel = panelRef.current
    const track = trackRef.current
    if (!panel || !track || !onAvoidArea || seeThrough || dragging || activeTool === 'draw') {
      return undefined
    }
    const update = (): void => {
      const panelRect = panel.getBoundingClientRect()
      const frame = guestSurfaceRef.current?.getBoundingClientRect()
      if (frame && frame.width > 0 && frame.height > 0) {
        onAvoidArea({
          x: panelRect.left - frame.left,
          y: panelRect.top - frame.top,
          width: panelRect.width,
          height: panelRect.height,
          frameWidth: frame.width,
          frameHeight: frame.height
        })
      }
    }
    update()
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(update)
      observer.observe(panel)
      observer.observe(track)
      return () => observer.disconnect()
    }
    return undefined
  }, [activeTool, dragging, findOpen, guestSurfaceRef, onAvoidArea, position, seeThrough])
  useLayoutEffect(() => () => onAvoidArea?.(null), [onAvoidArea])
  useLayoutEffect(() => {
    if (seeThrough || activeTool === 'draw') {
      onAvoidArea?.(null)
    }
  }, [activeTool, onAvoidArea, seeThrough])

  const measureTravel = () => ({
    travelX: (trackRef.current?.clientWidth ?? 0) - (panelRef.current?.offsetWidth ?? 0),
    travelY: (trackRef.current?.clientHeight ?? 0) - (panelRef.current?.offsetHeight ?? 0)
  })
  const commit = (next: PalettePosition): void => {
    if (next.x !== position.x || next.y !== position.y) {
      setPosition(next)
      savePalettePosition(next)
    }
  }

  return (
    <div
      ref={trackRef}
      className={cn(
        'pointer-events-none absolute inset-x-3 bottom-3 z-35',
        findOpen ? 'top-12' : 'top-3'
      )}
    >
      <div
        ref={panelRef}
        aria-label={translate('browser.annotatePalette.label', 'Browser annotation tools')}
        role="toolbar"
        data-browser-annotate-palette=""
        className={cn(
          'absolute flex max-h-full w-max max-w-full flex-col gap-1 overflow-auto scrollbar-sleek rounded-xl border border-border bg-popover/90 p-1 text-popover-foreground shadow-floating backdrop-blur-md',
          seeThrough ? 'pointer-events-none opacity-20' : 'pointer-events-auto'
        )}
        style={{
          left: `${shown.x * 100}%`,
          top: `${shown.y * 100}%`,
          translate: `${-shown.x * 100}% ${-shown.y * 100}%`
        }}
      >
        <div className="flex flex-wrap items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                data-browser-palette-grip=""
                size="icon-xs"
                className="touch-none cursor-grab active:cursor-grabbing"
                aria-label={translate('browser.annotatePalette.move', 'Move annotation tools')}
                onDoubleClick={() => commit(DEFAULT_PALETTE_POSITION)}
                onPointerDown={(event) => {
                  if (event.button !== 0 || drag.current) {
                    return
                  }
                  drag.current = {
                    id: event.pointerId,
                    x: event.clientX,
                    y: event.clientY,
                    origin: position,
                    ...measureTravel()
                  }
                  event.currentTarget.setPointerCapture(event.pointerId)
                }}
                onPointerMove={(event) => {
                  const start = drag.current
                  if (start?.id === event.pointerId) {
                    setPreview(
                      movePalette(
                        start.origin,
                        event.clientX - start.x,
                        event.clientY - start.y,
                        start.travelX,
                        start.travelY
                      )
                    )
                  }
                }}
                onPointerUp={(event) => {
                  const start = drag.current
                  if (start?.id !== event.pointerId) {
                    return
                  }
                  drag.current = null
                  setPreview(null)
                  const { travelX, travelY } = measureTravel()
                  if (travelX === start.travelX && travelY === start.travelY) {
                    commit(
                      movePalette(
                        start.origin,
                        event.clientX - start.x,
                        event.clientY - start.y,
                        travelX,
                        travelY
                      )
                    )
                  }
                }}
                onLostPointerCapture={() => {
                  drag.current = null
                  setPreview(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    if (drag.current) {
                      drag.current = null
                      setPreview(null)
                    } else {
                      palette.close()
                    }
                    return
                  }
                  const dx = event.key === 'ArrowLeft' ? -24 : event.key === 'ArrowRight' ? 24 : 0
                  const dy = event.key === 'ArrowUp' ? -24 : event.key === 'ArrowDown' ? 24 : 0
                  if (!dx && !dy) {
                    return
                  }
                  event.preventDefault()
                  event.stopPropagation()
                  if (!drag.current) {
                    const { travelX, travelY } = measureTravel()
                    commit(movePalette(position, dx, dy, travelX, travelY))
                  }
                }}
              >
                <Grip />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {translate(
                'browser.annotatePalette.moveHint',
                'Drag or use the arrow keys to move; double-click to reset'
              )}
            </TooltipContent>
          </Tooltip>
          {TOOLS.map(({ tool, Icon, key }) => (
            <Button
              key={tool}
              type="button"
              size="xs"
              variant={activeTool === tool ? 'secondary' : 'ghost'}
              aria-pressed={activeTool === tool}
              onClick={() => palette.select(tool)}
            >
              <Icon />
              {toolLabel(tool)}
              <span aria-hidden className="hidden text-3xs text-muted-foreground sm:inline">
                {key}
              </span>
            </Button>
          ))}
          {activeTool === 'copy' ? (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={translate(
                      'auto.components.browser.pane.BrowserPane.c2ef0359b9',
                      'Copy Contents'
                    )}
                    onClick={onCopy}
                  >
                    <Copy />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {translate(
                    'auto.components.browser.pane.BrowserPane.c2ef0359b9',
                    'Copy Contents'
                  )}{' '}
                  {translate(
                    'auto.components.browser.pane.annotate.BrowserAnnotatePalette.532e9202b8',
                    '(C)'
                  )}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={translate(
                      'auto.components.browser.pane.BrowserPane.1ded0d3168',
                      'Copy Screenshot'
                    )}
                    onClick={onScreenshot}
                  >
                    <Image />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {translate(
                    'auto.components.browser.pane.BrowserPane.1ded0d3168',
                    'Copy Screenshot'
                  )}{' '}
                  {translate(
                    'auto.components.browser.pane.annotate.BrowserAnnotatePalette.7ca5a742ab',
                    '(S)'
                  )}
                </TooltipContent>
              </Tooltip>
            </>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={palette.close}
                aria-label={translate('browser.annotatePalette.close', 'Close annotation tools')}
              >
                <X />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {translate('browser.annotatePalette.close', 'Close annotation tools')}
            </TooltipContent>
          </Tooltip>
        </div>
        {actions}
        {status ? (
          <div role="status" className="max-w-sm px-2 pb-1 text-xs text-muted-foreground">
            {status}
          </div>
        ) : null}
      </div>
    </div>
  )
}
