import { useCallback, useRef, type RefObject } from 'react'
import type { ReviewBehavior } from './use-review-behavior'

/** Opens and closes the list, and gives focus back to the button that opened it. */
export function useBehaviorDisclosure(behavior: ReviewBehavior | null): {
  toggle: {
    ref: RefObject<HTMLButtonElement | null>
    open: boolean
    onOpenChange: (open: boolean) => void
  }
  close: () => void
} {
  const ref = useRef<HTMLButtonElement>(null)
  const setOpen = behavior?.setOpen
  const onOpenChange = useCallback((open: boolean) => setOpen?.(open), [setOpen])
  const close = useCallback(() => {
    onOpenChange(false)
    ref.current?.focus()
  }, [onOpenChange])
  return { toggle: { ref, open: behavior?.open === true, onOpenChange }, close }
}
