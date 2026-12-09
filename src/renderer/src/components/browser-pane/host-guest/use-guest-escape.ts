import { useEffect, useEffectEvent } from 'react'

/** Escape typed in the focused page never reaches the renderer; main hands it back per page. */
export function useGuestEscape(
  browserPageId: string,
  enabled: boolean,
  onEscape: () => void
): void {
  const handleEscape = useEffectEvent(onEscape)
  useEffect(() => {
    const subscribe = window.api?.browser?.onGuestEscape
    if (!enabled || !subscribe) {
      return
    }
    return subscribe((event) => {
      if (event.browserPageId === browserPageId) {
        handleEscape()
      }
    })
  }, [browserPageId, enabled])
}
