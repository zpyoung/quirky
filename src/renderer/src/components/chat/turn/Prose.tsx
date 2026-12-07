import { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { withoutPendingNativeChatVisualDirectiveTail } from '../../../../../shared/native-chat-visual-directive'
import { ChatMarkdown } from '../markdown'
import { useDirectiveVisualExtension } from '../visuals/directive-visual-extension'
import { useChatTurnEnv } from './chat-turn-env'
import {
  mergeChatMarkdownExtensions,
  useClaimMarkerExtension
} from '../../avatar/blocks/claim-marker-extension'

/**
 * An agent's reply on the shared markdown renderer; links and file chips open through the chat,
 * and `::quirky-visual` lines draw as inline visuals (an unfinished one stays hidden while streaming).
 * `tone` is `rail` for interim narration, which reads fainter than the answer.
 */
export function Prose({
  text,
  streaming,
  tone = 'answer',
  turnId = null
}: {
  text: string
  streaming: boolean
  tone?: 'answer' | 'rail'
  /** The turn the reply belongs to, which a checked-claim chip must share. */
  turnId?: string | null
}): React.JSX.Element {
  const { markdown, sessionId, target, worktreeId } = useChatTurnEnv()
  const visualExtension = useDirectiveVisualExtension({
    sessionId,
    target,
    worktreeId: worktreeId ?? null
  })
  const claimExtension = useClaimMarkerExtension(turnId)
  const extension = useMemo(
    () => mergeChatMarkdownExtensions(visualExtension, claimExtension),
    [visualExtension, claimExtension]
  )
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
