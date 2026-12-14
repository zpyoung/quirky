import type React from 'react'

export const FLOW_CANVAS_ARROW_MARKER_ID = 'flow-canvas-arrow'
export const FLOW_CANVAS_ARROW_MARKER_END = `url(#${FLOW_CANVAS_ARROW_MARKER_ID})`

export function truncateLabel(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function pillWidth(label: string): number {
  return Math.max(32, label.length * 5.8 + 16)
}

/** Activates an SVG `role="button"` node on Enter or Space without letting the canvas pan handler see it. */
export function handleInteractiveKeyDown(event: React.KeyboardEvent, action: () => void): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    action()
  }
}
