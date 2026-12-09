import { useRef } from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { DockHandle } from './dock-geometry'
import type { DockDimension } from './dock-layout'

function handleLabel(dimension: DockDimension): string {
  switch (dimension) {
    case 'leftWidth':
      return translate('appRail.resize.leftWidth', 'Resize left column')
    case 'rightWidth':
      return translate('appRail.resize.rightWidth', 'Resize right column')
    case 'leftSplit':
      return translate('appRail.resize.leftSplit', 'Resize left column split')
    case 'rightSplit':
      return translate('appRail.resize.rightSplit', 'Resize right column split')
    case 'bottomHeight':
      return translate('appRail.resize.bottomHeight', 'Resize bottom row')
    case 'bottomSplit':
      return translate('appRail.resize.bottomSplit', 'Resize bottom row split')
  }
}

export function DockResizeHandle({
  handle,
  onDraft,
  onCommit
}: {
  handle: DockHandle
  onDraft: (dimension: DockDimension, value: number | null) => void
  onCommit: (dimension: DockDimension, value: number) => void
}) {
  const drag = useRef<{ pointerId: number; start: number; handle: DockHandle } | null>(null)
  const { dimension, axis, rect, value } = handle
  const clamp = (size: number, bounds: DockHandle): number =>
    Math.round(Math.max(bounds.min, Math.min(bounds.max, size)))
  function dragValue(position: number, session: NonNullable<typeof drag.current>): number {
    const startHandle = session.handle
    return clamp(
      startHandle.value +
        (position - session.start) * startHandle.direction * startHandle.unitsPerPixel,
      startHandle
    )
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={handleLabel(dimension)}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuemin={handle.min}
      aria-valuemax={handle.max}
      aria-valuenow={value}
      className={cn(
        'absolute z-10 touch-none hover:bg-ring/50 focus-visible:bg-ring active:bg-ring',
        axis === 'x' ? 'cursor-col-resize' : 'cursor-row-resize'
      )}
      style={rect}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) {
          return
        }
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {
          pointerId: event.pointerId,
          start: axis === 'x' ? event.clientX : event.clientY,
          handle
        }
      }}
      onPointerMove={(event) => {
        const session = drag.current
        if (session?.pointerId === event.pointerId) {
          onDraft(dimension, dragValue(axis === 'x' ? event.clientX : event.clientY, session))
        }
      }}
      onPointerUp={(event) => {
        const session = drag.current
        if (session?.pointerId === event.pointerId) {
          drag.current = null
          const position = axis === 'x' ? event.clientX : event.clientY
          if (position !== session.start) {
            onCommit(dimension, dragValue(position, session))
          }
          onDraft(dimension, null)
        }
      }}
      onLostPointerCapture={() => {
        if (drag.current) {
          drag.current = null
          onDraft(dimension, null)
        }
      }}
      onKeyDown={(event) => {
        const backward = axis === 'x' ? 'ArrowLeft' : 'ArrowUp'
        const forward = axis === 'x' ? 'ArrowRight' : 'ArrowDown'
        const step = (handle.unitsPerPixel === 1 ? 12 : 4) * handle.direction
        let next: number
        switch (event.key) {
          case backward:
            next = value - step
            break
          case forward:
            next = value + step
            break
          case 'Home':
            next = handle.min
            break
          case 'End':
            next = handle.max
            break
          default:
            return
        }
        event.preventDefault()
        onCommit(dimension, clamp(next, handle))
      }}
    />
  )
}
