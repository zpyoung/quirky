import { useCallback, useState, type RefObject } from 'react'
import type { ComposerHandle } from '../composer/composer-types'
import type { ChatReplyTarget } from '../turn/ChatReply'

/** The message a chat's composer is replying to, and how the transcript starts and finds it. */
export function useChatReply(
  paneKey: string,
  composerRef: RefObject<ComposerHandle | null>,
  rootRef: RefObject<HTMLElement | null>
) {
  const [replyDraft, setReplyDraft] = useState<{
    paneKey: string
    target: ChatReplyTarget
  } | null>(null)
  const reply = replyDraft?.paneKey === paneKey ? replyDraft.target : null
  const startReply = useCallback(
    (target: ChatReplyTarget) => {
      if (composerRef.current) {
        setReplyDraft({ paneKey, target })
        composerRef.current.focus()
      }
    },
    [composerRef, paneKey]
  )
  const dismissReply = useCallback((target: ChatReplyTarget) => {
    setReplyDraft((current) => (current?.target === target ? null : current))
  }, [])
  const revealReply = useCallback(
    (itemId: string) => {
      rootRef.current
        ?.querySelector(`[data-chat-reply-item="${CSS.escape(itemId)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    },
    [rootRef]
  )
  return { reply, startReply, dismissReply, revealReply }
}
