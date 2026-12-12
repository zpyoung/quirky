import React, { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { FLOW_CANVAS_ARROW_MARKER_ID } from './flow-canvas-geometry'

type FlowCanvasProps = {
  contentWidth: number
  contentHeight: number
  /** Feature controls shown after the zoom buttons; hidden when `readOnly`. */
  toolbar?: React.ReactNode
  readOnly?: boolean
  /** SVG content drawn in content coordinates inside the pan and zoom group. */
  children: React.ReactNode
  /** Overlay laid over the canvas, such as an inspector. */
  dock?: React.ReactNode
  ariaLabel: string
  slot?: string
  legend?: React.ReactNode
  hint?: React.ReactNode
}

type DragState = {
  pointerId: number
  startX: number
  startY: number
  originTx: number
  originTy: number
}

/**
 * Pannable, zoomable SVG viewport on a dotted background. Nodes that carry
 * `data-canvas-interactive` keep their clicks instead of starting a pan.
 */
export function FlowCanvas({
  contentWidth,
  contentHeight,
  toolbar,
  readOnly = false,
  children,
  dock,
  ariaLabel,
  slot = 'flow-canvas',
  legend,
  hint
}: FlowCanvasProps): React.JSX.Element {
  const [transform, setTransform] = useState({ k: 1, tx: 16, ty: 80 })
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<DragState | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)

  const fitToView = (): void => {
    const svgWidth = svgRef.current?.clientWidth || 900
    const svgHeight = svgRef.current?.clientHeight || 760
    const nextK = Math.max(0.45, Math.min(1.1, (svgWidth - 32) / Math.max(1, contentWidth)))
    const nextTx = contentWidth * nextK <= svgWidth ? (svgWidth - contentWidth * nextK) / 2 : 16
    const nextTy = (svgHeight - contentHeight * nextK) / 2
    setTransform({ k: nextK, tx: nextTx, ty: nextTy })
  }

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (event.target instanceof Element && event.target.closest('[data-canvas-interactive]')) {
      return
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originTx: transform.tx,
      originTy: transform.ty
    }
    setDragging(true)
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>): void => {
    const drag = dragRef.current
    if (!drag) {
      return
    }
    setTransform((current) => ({
      ...current,
      tx: drag.originTx + (event.clientX - drag.startX),
      ty: drag.originTy + (event.clientY - drag.startY)
    }))
  }

  const handlePointerUp = (): void => {
    dragRef.current = null
    setDragging(false)
  }

  return (
    <div
      data-slot={slot}
      data-read-only={readOnly ? 'true' : undefined}
      className="relative flex min-h-[760px] flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background"
      style={{
        backgroundImage:
          'radial-gradient(color-mix(in srgb, var(--muted-foreground) 22%, transparent) 1px, transparent 1px)',
        backgroundSize: '16px 16px'
      }}
    >
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={translate('settings.pipelines.canvas.zoomIn', 'Zoom in')}
          onClick={() => setTransform((c) => ({ ...c, k: Math.min(2, c.k * 1.2) }))}
        >
          +
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={translate('settings.pipelines.canvas.zoomOut', 'Zoom out')}
          onClick={() => setTransform((c) => ({ ...c, k: Math.max(0.35, c.k / 1.2) }))}
        >
          −
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={fitToView}>
          {translate('settings.pipelines.canvas.fit', 'Fit')}
        </Button>
        {readOnly ? null : toolbar}
      </div>

      {legend ? (
        <div className="pointer-events-none absolute top-3 right-3 z-10 hidden items-center gap-3 rounded-md border border-border/60 bg-card/85 px-2.5 py-1 text-2xs text-muted-foreground sm:flex">
          {legend}
        </div>
      ) : null}

      <svg
        ref={svgRef}
        role="img"
        aria-label={ariaLabel}
        className={cn(
          'min-h-[760px] w-full flex-1 select-none touch-none',
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        )}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <defs>
          <marker
            id={FLOW_CANVAS_ARROW_MARKER_ID}
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L8,4 L0,8 z" fill="var(--muted-foreground)" />
          </marker>
        </defs>

        <g transform={`translate(${transform.tx}, ${transform.ty}) scale(${transform.k})`}>
          {children}
        </g>
      </svg>

      {hint ? (
        <div className="pointer-events-none absolute bottom-2.5 left-3 z-10 text-2xs text-muted-foreground">
          {hint}
        </div>
      ) : null}

      {dock}
    </div>
  )
}
