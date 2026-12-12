import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode
} from 'react'
import { Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { useChatAppearanceScopeProps } from '../chat-appearance-style'

/** True inside the full-size view, where a block draws whole and offers no second expand. */
const ChatFullSizeContext = createContext(false)

/** Whether this block is the full-size copy: draw every line, and no expand button. */
export function useInChatFullSize(): boolean {
  return useContext(ChatFullSizeContext)
}

/** Inline styles a presented node wore before the dialog pinned it over the dialog. */
type PinnedStyle = {
  position: string
  left: string
  top: string
  width: string
  height: string
  zIndex: string
}

/**
 * One live session shared by the inline block and its full-size dialog. The owner renders
 * its content once, through a portal into the stable inline host: the portal target never
 * changes, so React never remounts the content (retargeting a portal would). Presenting
 * in the dialog moves the already-mounted nodes: by moveBefore where the platform offers
 * it (state-preserving, so a frame document and its interaction survive; a plain
 * appendChild detaches an iframe and reloads it), else the nodes stay in place, pinned
 * fixed over the dialog host (no reparenting at all). Either way there is exactly one
 * mounted browsing context, and closing returns the same nodes inline. The dialog reports
 * its host through the stable setter, and reports null as soon as it closes, so the nodes
 * move back while the dialog is still mounted for its exit.
 */
export function useChatFullSizeLiveSlot(): {
  inlineHostRef: (host: HTMLElement | null) => void
  inlineHost: HTMLElement | null
  onDialogHostChange: (host: HTMLElement | null) => void
} {
  const [inlineHost, setInlineHost] = useState<HTMLElement | null>(null)
  const [dialogHost, setDialogHost] = useState<HTMLElement | null>(null)
  useEffect(
    function () {
      if (!inlineHost || !dialogHost || dialogHost === inlineHost) {
        return
      }
      const inlineHostEl = inlineHost
      const dialogHostEl = dialogHost
      const presented = new Set<Node>()
      const moved: Node[] = []
      const pinned = new Map<HTMLElement, PinnedStyle>()
      // SAFETY: feature-detected at runtime; older lib.dom types may not declare moveBefore.
      function moveBeforeNode(target: Node, node: Node): boolean {
        const host = target as Node & { moveBefore?: (child: Node, sibling?: Node | null) => void }
        if (typeof host.moveBefore !== 'function') {
          return false
        }
        try {
          host.moveBefore(node, null)
          return true
        } catch {
          return false
        }
      }
      function pinToDialog(node: Node): void {
        if (!(node instanceof HTMLElement) || pinned.has(node)) {
          return
        }
        pinned.set(node, {
          position: node.style.position,
          left: node.style.left,
          top: node.style.top,
          width: node.style.width,
          height: node.style.height,
          zIndex: node.style.zIndex
        })
        node.style.position = 'fixed'
        node.style.zIndex = '60'
        placePinned(node)
      }
      function placePinned(node: HTMLElement): void {
        const rect = dialogHostEl.getBoundingClientRect()
        node.style.left = `${rect.left}px`
        node.style.top = `${rect.top}px`
        node.style.width = `${rect.width}px`
        node.style.height = `${rect.height}px`
      }
      function present(): void {
        for (const node of Array.from(inlineHostEl.childNodes)) {
          if (presented.has(node)) {
            continue
          }
          presented.add(node)
          if (moveBeforeNode(dialogHostEl, node)) {
            moved.push(node)
          } else {
            pinToDialog(node)
          }
        }
      }
      present()
      const observer = new MutationObserver(present)
      observer.observe(inlineHostEl, { childList: true })
      function repin(): void {
        for (const node of pinned.keys()) {
          placePinned(node)
        }
      }
      window.addEventListener('resize', repin)
      return function () {
        observer.disconnect()
        window.removeEventListener('resize', repin)
        for (const node of moved) {
          if (node.parentNode === dialogHostEl && inlineHostEl.isConnected) {
            if (!moveBeforeNode(inlineHostEl, node)) {
              inlineHostEl.appendChild(node)
            }
          }
        }
        for (const entry of pinned) {
          const node = entry[0]
          const style = entry[1]
          node.style.position = style.position
          node.style.left = style.left
          node.style.top = style.top
          node.style.width = style.width
          node.style.height = style.height
          node.style.zIndex = style.zIndex
        }
      }
    },
    [dialogHost, inlineHost]
  )

  return {
    inlineHostRef: setInlineHost,
    inlineHost,
    onDialogHostChange: setDialogHost
  }
}

/**
 * A wide block's labelled expand button, and the dialog it opens: the same renderer and source at
 * full size, in the chat's appearance, scrolling on its own. The inline block stays mounted — in
 * live mode it is the very content shown, moved rather than redrawn. Escape closes it and focus
 * returns to the button. Renders nothing inside the full-size view itself.
 */
export function ChatFullSizeButton({
  title,
  className,
  onDialogHostChange,
  children
}: {
  /** What the block is, for the dialog's title. */
  title: string
  className?: string
  /** Live mode: the dialog's host element for the owner's already-mounted content (see the hook). */
  onDialogHostChange?: (host: HTMLElement | null) => void
  /** The block again, drawn when the dialog opens. Omit in live mode. */
  children?: () => ReactNode
}): React.JSX.Element | null {
  const inside = useInChatFullSize()
  const [open, setOpen] = useState(false)
  const live = onDialogHostChange !== undefined
  const dialogHostElementRef = useRef<HTMLElement | null>(null)
  const liveHostRef = useCallback(
    function (host: HTMLElement | null) {
      dialogHostElementRef.current = host
      onDialogHostChange?.(host)
    },
    [onDialogHostChange]
  )
  // Report null the moment the dialog closes (and the host again on a reopen during the
  // exit), so the slot moves its nodes back while the dialog is still mounted rather than
  // after the dialog subtree takes them with it.
  useEffect(
    function () {
      if (live) {
        onDialogHostChange?.(open ? dialogHostElementRef.current : null)
      }
    },
    [live, onDialogHostChange, open]
  )
  const scope = useChatAppearanceScopeProps(
    'flex max-h-[calc(100vh-3rem)] w-[min(64rem,calc(100vw-3rem))] flex-col gap-3 p-4 sm:max-w-none'
  )
  // Focus the dialog itself, not the frame portaled in: Escape must reach the dialog, and the
  // frame takes focus when the reader clicks into it.
  const onOpenAutoFocus: ComponentProps<typeof DialogContent>['onOpenAutoFocus'] = (event) => {
    const target = event.currentTarget
    if (target instanceof HTMLElement) {
      event.preventDefault()
      target.focus()
    }
  }
  if (inside) {
    return null
  }
  const label = translate('components.chat.fullSize.open', 'Open full size')
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          title={label}
          data-qmd-button=""
          data-chat-full-size-trigger=""
          className={className}
        >
          <Maximize2 aria-hidden="true" />
        </Button>
      </DialogTrigger>
      {open ? (
        <DialogContent data-chat-full-size="" {...scope} {...(live ? { onOpenAutoFocus } : {})}>
          <DialogHeader className="pr-8">
            <DialogTitle className="truncate text-sm">{title}</DialogTitle>
            <DialogDescription className="sr-only">
              {translate('components.chat.fullSize.description', 'Shown at full size')}
            </DialogDescription>
          </DialogHeader>
          <div
            ref={live ? liveHostRef : undefined}
            data-chat-full-size-host={live ? '' : undefined}
            className="qmd min-h-0 flex-1 overflow-auto rounded-md bg-chat-canvas text-chat-foreground scrollbar-sleek"
          >
            <ChatFullSizeContext.Provider value={true}>
              {live ? null : children?.()}
            </ChatFullSizeContext.Provider>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
