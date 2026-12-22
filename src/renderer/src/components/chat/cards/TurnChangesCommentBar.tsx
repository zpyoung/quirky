import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useChatTurnEnv } from '../turn/chat-turn-env'
import { commentCountLabel } from './turn-changes-card-labels'
import { clearTurnComments, composeCommentsMessage, useTurnComments } from './turn-comment-store'

/** A turn's unsent line comments, to send to the agent in one message or discard. */
export function TurnChangesCommentBar({
  commentKey
}: {
  commentKey: string
}): React.JSX.Element | null {
  const { onSendComments } = useChatTurnEnv()
  const comments = useTurnComments(commentKey)
  if (comments.length === 0) {
    return null
  }
  const send = (): void => {
    if (onSendComments?.(composeCommentsMessage(comments))) {
      clearTurnComments(commentKey)
    }
  }
  return (
    <div className="mt-2 flex items-center justify-end gap-2 border-t border-border pt-2">
      <Button type="button" variant="ghost" size="xs" onClick={() => clearTurnComments(commentKey)}>
        {translate('components.chat.cards.discard', 'Discard')}
      </Button>
      <Button type="button" size="xs" disabled={onSendComments === undefined} onClick={send}>
        {translate('components.chat.cards.sendCommentsToAgent', 'Send {{comments}} to agent', {
          comments: commentCountLabel(comments.length)
        })}
      </Button>
    </div>
  )
}
