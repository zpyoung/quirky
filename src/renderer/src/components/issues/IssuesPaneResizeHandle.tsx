import type React from 'react'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'

/** Separator on the list column's right edge, dragged to resize the side pane. */
export function IssuesPaneResizeHandle({
  isResizing,
  onResizeStart
}: {
  isResizing: boolean
  onResizeStart: React.MouseEventHandler<HTMLDivElement>
}): React.JSX.Element {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={translate('issues.pane.resize', 'Resize issue pane')}
      title={translate('issues.pane.dragToResize', 'Drag to resize')}
      className={cn(
        'group absolute -right-1.5 top-0 z-20 flex h-full w-3 cursor-col-resize items-stretch justify-center',
        isResizing && 'bg-ring/10'
      )}
      onMouseDown={onResizeStart}
    >
      <div
        className={cn(
          'h-full w-px bg-border transition-colors group-hover:bg-ring/50',
          isResizing && 'bg-ring'
        )}
      />
    </div>
  )
}
