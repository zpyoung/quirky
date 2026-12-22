import { useEffect } from 'react'

/**
 * Radix can leave `pointer-events: none` on <body> when a surface opens right after another
 * overlay closes, which kills its header buttons; clears it over the first few frames.
 */
export function useClearStuckBodyPointerEvents(openKey: unknown): void {
  useEffect(() => {
    if (!openKey) {
      return
    }
    let count = 0
    let frameId = 0
    const tick = (): void => {
      if (document.body.style.pointerEvents === 'none') {
        document.body.style.pointerEvents = ''
      }
      if (count++ < 5) {
        frameId = requestAnimationFrame(tick)
      }
    }
    tick()
    return () => cancelAnimationFrame(frameId)
  }, [openKey])
}
