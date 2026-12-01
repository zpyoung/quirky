import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'

const DEFAULT_PANE_WIDTH = 680
const MIN_PANE_WIDTH = 520
const MIN_LIST_WIDTH = 280

/** Drag-to-resize for the side pane, measured against the container that holds list and pane. */
export function useIssuesPaneResize(): {
  containerRef: React.RefObject<HTMLDivElement | null>
  paneWidth: number
  isResizing: boolean
  onResizeStart: React.MouseEventHandler<HTMLDivElement>
} {
  const containerRef = useRef<HTMLDivElement>(null)
  const [paneWidth, setPaneWidth] = useState(DEFAULT_PANE_WIDTH)
  const [isResizing, setIsResizing] = useState(false)

  useEffect(() => {
    if (!isResizing) {
      return
    }
    const handleMove = (event: MouseEvent): void => {
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect) {
        return
      }
      const max = Math.max(MIN_PANE_WIDTH, rect.width - MIN_LIST_WIDTH)
      setPaneWidth(Math.min(max, Math.max(MIN_PANE_WIDTH, rect.right - event.clientX)))
    }
    const handleUp = (): void => setIsResizing(false)
    document.addEventListener('mousemove', handleMove)
    document.addEventListener('mouseup', handleUp)
    return () => {
      document.removeEventListener('mousemove', handleMove)
      document.removeEventListener('mouseup', handleUp)
    }
  }, [isResizing])

  const onResizeStart = useCallback<React.MouseEventHandler<HTMLDivElement>>((event) => {
    event.preventDefault()
    setIsResizing(true)
  }, [])

  return { containerRef, paneWidth, isResizing, onResizeStart }
}
