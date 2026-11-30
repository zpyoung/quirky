import { cn } from '@/lib/utils'
import { withoutPendingNativeChatVisualDirectiveTail } from '../../../../../shared/native-chat-visual-directive'
import { ChatMarkdown } from '../markdown'
import { useDirectiveVisualExtension } from '../visuals/directive-visual-extension'
import { useChatTurnEnv } from './chat-turn-env'

/**
 * An agent's reply on the shared markdown renderer; links and file chips open through the chat,
 * and `::quirky-visual` lines draw as inline visuals (an unfinished one stays hidden while streaming).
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
  const { markdown, sessionId, target, worktreeId } = useChatTurnEnv()
  const extension = useDirectiveVisualExtension({
    sessionId,
    target,
    worktreeId: worktreeId ?? null
  })
  return (
    <div
      className={cn(
        'min-w-0 text-sm transition-colors duration-150 [overflow-wrap:anywhere] motion-reduce:transition-none',
        tone === 'rail' ? 'text-chat-foreground-faint' : 'text-chat-foreground'
      )}
    >
      <ChatMarkdown
        text={streaming ? withoutPendingNativeChatVisualDirectiveTail(text) : text}
        streaming={streaming}
        extension={extension}
        onOpenLink={markdown.onOpenLink}
        {...(markdown.assets ? { assets: markdown.assets } : {})}
      />
    </div>
  )
}
