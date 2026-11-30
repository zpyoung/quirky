import { cn } from '@/lib/utils'
import { ChatMarkdown } from '../markdown'
import { useChatTurnEnv } from './chat-turn-env'

/**
 * An agent's reply on the shared markdown renderer; links and file chips open through the chat.
 * `tone` is `rail` for interim narration, which reads fainter than the answer.
 */
export function Prose({
  text,
  streaming,
  tone = 'answer'
}: {
  text: string
  streaming: boolean
  tone?: 'answer' | 'rail'
}): React.JSX.Element {
  const { markdown } = useChatTurnEnv()
  return (
    <div
      className={cn(
        'min-w-0 text-sm transition-colors duration-150 [overflow-wrap:anywhere] motion-reduce:transition-none',
        tone === 'rail' ? 'text-chat-foreground-faint' : 'text-chat-foreground'
      )}
    >
      <ChatMarkdown
        text={text}
        streaming={streaming}
        onOpenLink={markdown.onOpenLink}
        {...(markdown.assets ? { assets: markdown.assets } : {})}
      />
    </div>
  )
}
