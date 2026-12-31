import type React from 'react'
import { isRepoHeaderActionTarget } from '../../project-header-drag-contract'

export function stopRepoHeaderKeyboardToggle(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation()
  }
}

export function stopNestedWorktreeCardBubble(event: React.SyntheticEvent<HTMLElement>): void {
  event.stopPropagation()
}

export function handleRepoHeaderActionPointerDown(event: React.PointerEvent<HTMLElement>): void {
  event.stopPropagation()
}

export function handleRepoHeaderCollapseAffordancePointerDown(
  event: React.PointerEvent<HTMLElement>
): void {
  // Why: keep collapse-chevron clicks from arming the repo-header row drag.
  event.stopPropagation()
}

export function stopRepoHeaderMenuEvent(event: React.SyntheticEvent<HTMLElement>): void {
  event.stopPropagation()
}

export function preventRepoHeaderActionDrag(event: React.DragEvent<HTMLElement>): void {
  event.preventDefault()
  event.stopPropagation()
}

export function shouldIgnoreRepoHeaderToggle(event: React.SyntheticEvent<HTMLElement>): boolean {
  // Portalled controls still bubble through the React row but are not row clicks.
  return (
    !(event.target instanceof Node) ||
    !event.currentTarget.contains(event.target) ||
    isRepoHeaderActionTarget(event.target, event.currentTarget)
  )
}
