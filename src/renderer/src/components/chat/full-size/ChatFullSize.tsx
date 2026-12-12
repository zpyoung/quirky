import {
  createContext,
  useCallback,
  useContext,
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

/**
 * One live session shared by the inline block and its full-size dialog: the owner renders its
 * content once, through a portal into `liveHost` — the inline placeholder, or the dialog's host
 * while it is open — so moving to full size relocates the same DOM (and any frame's document)
 * instead of starting a second interactive session. `onDialogHostChange` is stable (a state
 * setter), so the dialog reports its host without remounting the content.
 */
export function useChatFullSizeLiveSlot(): {
  inlineHostRef: (host: HTMLElement | null) => void
  liveHost: HTMLElement | null
  onDialogHostChange: (host: HTMLElement | null) => void
} {
  const [inlineHost, setInlineHost] = useState<HTMLElement | null>(null)
  const [dialogHost, setDialogHost] = useState<HTMLElement | null>(null)
  return {
    inlineHostRef: setInlineHost,
    liveHost: dialogHost ?? inlineHost,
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
  const liveHostRef = useCallback(
    (host: HTMLElement | null) => {
      onDialogHostChange?.(host)
    },
    [onDialogHostChange]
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
