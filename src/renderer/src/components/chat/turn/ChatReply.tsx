import { Reply, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { nativeChatReplyFor, type NativeChatReply } from '../../../../../shared/native-chat-reply'

export type ChatReplyTarget = NativeChatReply & { itemId: string }

export function ChatReplyAction({
  itemId,
  text,
  author,
  onReply
}: {
  itemId: string
  text: string
  author: string | null
  onReply: ((reply: ChatReplyTarget) => void) | undefined
}): React.JSX.Element | null {
  if (!onReply || !text.trim()) {
    return null
  }
  const label = translate('components.chat.reply.action', 'Reply to message')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          onClick={() => {
            const quote = nativeChatReplyFor(text, author)
            if (quote) {
              onReply({ ...quote, itemId })
            }
          }}
        >
          <Reply aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function ChatReplyStrip({
  target,
  onReveal,
  onDismiss
}: {
  target: ChatReplyTarget
  onReveal: (itemId: string) => void
  onDismiss: () => void
}): React.JSX.Element {
  const title = target.author
    ? translate('components.chat.reply.toAuthor', 'Replying to {{author}}', {
        author: target.author
      })
    : translate('components.chat.reply.toSelf', 'Replying to your message')
  const dismiss = translate('components.chat.reply.dismiss', 'Remove reply quote')
  return (
    <div className="mx-auto flex w-full max-w-(--chat-content-max-width) items-center gap-2 px-3 py-1 sm:px-4">
      <Reply className="size-3.5 shrink-0 text-chat-foreground-faint" aria-hidden="true" />
      <button
        type="button"
        className="min-w-0 flex-1 rounded-sm text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onReveal(target.itemId)}
      >
        <span className="block truncate text-chat-foreground-strong">{title}</span>
        <span className="block truncate text-chat-foreground-faint">{target.excerpt}</span>
      </button>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={dismiss} onClick={onDismiss}>
            <X aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {dismiss}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
