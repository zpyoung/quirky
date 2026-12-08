import { useEffect, useRef, type ReactNode } from 'react'
import {
  NOTIFICATION_CARD_STACK_BOTTOM,
  NOTIFICATION_CARD_STACK_HEIGHT_VAR
} from '@/lib/notification-card-stack-height'
import { setNotificationCardLayoutVar } from '@/lib/notification-card-layout-vars'

const STACK_STYLE: React.CSSProperties = {
  bottom: NOTIFICATION_CARD_STACK_BOTTOM,
  maxHeight: `calc(100vh - 2.5rem - ${NOTIFICATION_CARD_STACK_BOTTOM})`
}

export function NotificationCardStack({ children }: { children: ReactNode }): React.JSX.Element {
  const stackRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const stack = stackRef.current
    if (!stack) {
      return
    }
    // toasts share this corner and would otherwise render behind the cards
    const publish = (): void => {
      const height = stack.offsetHeight
      setNotificationCardLayoutVar(
        NOTIFICATION_CARD_STACK_HEIGHT_VAR,
        height > 0 ? `calc(${height}px + 0.5rem)` : null
      )
    }
    publish()
    // each card too: once the box hits max-height, a growing card no longer resizes the box
    const observer = new ResizeObserver(publish)
    observer.observe(stack)
    for (const card of stack.children) {
      observer.observe(card)
    }
    const cardList = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element) {
            observer.observe(node)
          }
        }
        for (const node of record.removedNodes) {
          if (node instanceof Element) {
            observer.unobserve(node)
          }
        }
      }
      publish()
    })
    cardList.observe(stack, { childList: true })
    window.addEventListener('resize', publish)
    return () => {
      cardList.disconnect()
      observer.disconnect()
      window.removeEventListener('resize', publish)
      setNotificationCardLayoutVar(NOTIFICATION_CARD_STACK_HEIGHT_VAR, null)
    }
  }, [])

  return (
    <div
      ref={stackRef}
      style={STACK_STYLE}
      className="pointer-events-none fixed right-4 z-50 flex w-[360px] max-w-[calc(100vw-32px)] flex-col-reverse gap-2 overflow-y-auto scrollbar-sleek [&>*]:pointer-events-auto [&>*]:shrink-0 max-[480px]:left-4 max-[480px]:right-4 max-[480px]:w-auto"
    >
      {children}
    </div>
  )
}
