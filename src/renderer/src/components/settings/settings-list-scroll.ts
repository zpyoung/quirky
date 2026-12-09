import { motionSafeScrollBehavior } from '@/hooks/usePrefersReducedMotion'

const SETTINGS_REVEAL_EDGE_PADDING = 24

export function settingsRevealDelta(
  targetTop: number,
  targetHeight: number,
  viewHeight: number,
  sectionTop?: number
): number {
  if (targetHeight > viewHeight) {
    return targetTop - Math.min(SETTINGS_REVEAL_EDGE_PADDING, viewHeight / 2)
  }
  const padding = Math.min(SETTINGS_REVEAL_EDGE_PADDING, (viewHeight - targetHeight) / 2)
  if (targetTop < padding) {
    return targetTop - padding
  }
  const targetBottom = targetTop + targetHeight
  const delta = targetBottom - (viewHeight - padding)
  if (delta <= 0) {
    return 0
  }
  // Give up padding before scrolling a visible heading offscreen.
  if (sectionTop !== undefined && sectionTop >= 0 && targetBottom - sectionTop <= viewHeight) {
    return Math.min(delta, sectionTop)
  }
  return delta
}

export function revealInSettingsList(
  scroller: HTMLElement,
  target: HTMLElement,
  section: Element | null
): void {
  const viewTop = scroller.getBoundingClientRect().top + scroller.clientTop
  const rect = target.getBoundingClientRect()
  const delta = settingsRevealDelta(
    rect.top - viewTop,
    rect.height,
    scroller.clientHeight,
    section ? section.getBoundingClientRect().top - viewTop : undefined
  )
  if (delta !== 0) {
    scroller.scrollBy({ top: delta, behavior: motionSafeScrollBehavior() })
  }
}
