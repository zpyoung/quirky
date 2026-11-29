import { withoutPendingNativeChatVisualDirectiveTail } from '../../../../../shared/native-chat-visual-directive'
import { ChatMarkdown } from '../markdown'
import { useDirectiveVisualExtension } from '../visuals/directive-visual-extension'
import { useChatTurnEnv } from './chat-turn-env'

/**
 * An agent's reply on the shared markdown renderer; links and file chips open through the chat,
 * and `::quirky-visual` lines draw as inline visuals (an unfinished one stays hidden while streaming).
 */
export function Prose({
  text,
  streaming
}: {
  text: string
  streaming: boolean
}): React.JSX.Element {
  const { markdown, sessionId, target, worktreeId } = useChatTurnEnv()
  const extension = useDirectiveVisualExtension({
    sessionId,
    target,
    worktreeId: worktreeId ?? null
  })
  return (
    <div className="min-w-0 text-sm text-chat-foreground [overflow-wrap:anywhere]">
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
