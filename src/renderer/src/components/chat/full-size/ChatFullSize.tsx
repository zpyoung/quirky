import { createContext, useContext, useState, type ReactNode } from 'react'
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
 * A wide block's labelled expand button, and the dialog it opens: the same renderer and source at
 * full size, in the chat's appearance, scrolling on its own. The inline block stays mounted. Escape
 * closes it and focus returns to the button. Renders nothing inside the full-size view itself.
 */
export function ChatFullSizeButton({
  title,
  className,
  children
}: {
  /** What the block is, for the dialog's title. */
  title: string
  className?: string
  /** The block again, drawn when the dialog opens. */
  children: () => ReactNode
}): React.JSX.Element | null {
  const inside = useInChatFullSize()
  const [open, setOpen] = useState(false)
  const scope = useChatAppearanceScopeProps(
    'flex max-h-[calc(100vh-3rem)] w-[min(64rem,calc(100vw-3rem))] flex-col gap-3 p-4 sm:max-w-none'
  )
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
        <DialogContent data-chat-full-size="" {...scope}>
          <DialogHeader className="pr-8">
            <DialogTitle className="truncate text-sm">{title}</DialogTitle>
            <DialogDescription className="sr-only">
              {translate('components.chat.fullSize.description', 'Shown at full size')}
            </DialogDescription>
          </DialogHeader>
          <div className="qmd min-h-0 flex-1 overflow-auto rounded-md bg-chat-canvas text-chat-foreground scrollbar-sleek">
            <ChatFullSizeContext.Provider value={true}>{children()}</ChatFullSizeContext.Provider>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
