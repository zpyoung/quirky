import { useEffect, useRef, type RefObject } from 'react'

/** Calls `onNear` when the element comes on screen. */
export function useNearViewport(onNear: () => void): RefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    if (typeof IntersectionObserver === 'undefined') {
      onNear()
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect()
        onNear()
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [onNear])
  return ref
}
