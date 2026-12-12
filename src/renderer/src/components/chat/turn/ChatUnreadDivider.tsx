import { memo, useLayoutEffect, useRef } from 'react'
import { translate } from '@/i18n/i18n'

// one wave every 5 units; stretched to the width it is given, its stroke kept at 1px
const WAVE = `M0 3 Q2.5 0 5 3 ${Array.from({ length: 39 }, (_, at) => `T${(at + 2) * 5} 3`).join(' ')}`

function Wave(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 200 6"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
      className="h-1.5 min-w-0 flex-1"
    >
      <path
        d={WAVE}
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

/**
 * The wavy "New" line above the first reply the owner has not seen, as the owning host recorded
 * it when the chat opened. When it arrives above what the reader is looking at (an older page
 * brought the reply in), it moves the list by its own height so the reader's place holds.
 */
export const ChatUnreadDivider = memo(function ChatUnreadDivider(): React.JSX.Element {
  const line = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const element = line.current
    const scroller = element?.closest<HTMLElement>('[data-native-chat-scroll]')
    if (!element || !scroller) {
      return
    }
    if (element.getBoundingClientRect().bottom <= scroller.getBoundingClientRect().top) {
      const gap = Number.parseFloat(getComputedStyle(element.parentElement ?? element).rowGap)
      scroller.scrollTop += element.offsetHeight + (Number.isFinite(gap) ? gap : 0)
    }
  }, [])
  const label = translate('components.chat.unread.label', 'New')
  return (
    <div
      ref={line}
      role="separator"
      aria-label={label}
      data-chat-row="unread"
      className="flex items-center gap-2.5 pt-3 pb-1 text-xs text-chat-unread"
    >
      <Wave />
      <span aria-hidden="true">{label}</span>
      <Wave />
    </div>
  )
})
