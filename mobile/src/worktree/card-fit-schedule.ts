import { AUTO_LAYOUT_SETTLE_MS } from '../../../src/shared/sidebar-list/auto-card-fit'

// Bounded, so two layouts whose measured heights disagree cannot trade places forever.
const SETTLE_PASSES = 3

export type CardFitSchedule = {
  /** Something that decides the fit changed: fit now, then again as the new heights settle. */
  begin: () => void
  /** A height arrived; it only matters to a fit still settling. */
  heightChanged: () => void
  setTouching: (touching: boolean) => void
  setDragging: (dragging: boolean) => void
  scrolled: () => void
  stop: () => void
}

/**
 * When the phone's cards are fitted: never under a finger or a moving list, so a card can't move
 * away from a tap. `fit` answers whether it changed any card.
 */
export function createCardFitSchedule(fit: () => boolean): CardFitSchedule {
  let passesLeft = 0
  let touching = false
  let dragging = false
  let lastScrollAt = Number.NEGATIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame: number | undefined

  const isHeld = () => touching || dragging
  const arm = () => {
    clearTimeout(timer)
    if (passesLeft > 0 && frame === undefined && !isHeld()) {
      timer = setTimeout(settle, AUTO_LAYOUT_SETTLE_MS)
    }
  }
  const cancelFrame = () => {
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
    }
  }
  // Heights arrive only once the cards are drawn, which a busy or hidden page does late.
  const armOnceDrawn = () => {
    clearTimeout(timer)
    cancelFrame()
    frame = requestAnimationFrame(() => {
      frame = undefined
      arm()
    })
  }
  const settle = () => {
    if (fit()) {
      passesLeft -= 1
      armOnceDrawn()
    } else {
      passesLeft = 0
    }
  }

  return {
    begin: () => {
      passesLeft = SETTLE_PASSES
      if (!isHeld() && Date.now() - lastScrollAt >= AUTO_LAYOUT_SETTLE_MS) {
        fit()
      }
      armOnceDrawn()
    },
    heightChanged: arm,
    setTouching: (next) => {
      touching = next
      arm()
    },
    setDragging: (next) => {
      dragging = next
      arm()
    },
    scrolled: () => {
      lastScrollAt = Date.now()
      arm()
    },
    stop: () => {
      passesLeft = 0
      clearTimeout(timer)
      cancelFrame()
    }
  }
}
