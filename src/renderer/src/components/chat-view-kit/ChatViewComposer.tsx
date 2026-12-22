import { useLayoutEffect } from 'react'
import type { ChatComposerProps } from '../../../../packages/plugin-sdk/chat-view'
import { ChatEngineChoiceContext } from '../chat/session/chat-engine-choice-context'
import { ChatSessionComposerSlot } from '../chat/session/ChatSessionComposerSlot'
import { useChatViewKitSlice } from './chat-view-kit-store'
import { ChatViewKitPieceEnv } from './ChatViewKitPieceEnv'

export function ChatViewComposer({ above, placeholder }: ChatComposerProps): React.JSX.Element {
  const session = useChatViewKitSlice('session')
  const { wiring, avatar, countComposer } = session
  const { reply, dismissReply, revealReply } = session.reply
  useLayoutEffect(() => countComposer(), [countComposer])
  return (
    <ChatViewKitPieceEnv session={session}>
      {above ? (
        <div className="mx-auto flex w-full max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4">
          {above}
        </div>
      ) : null}
      <ChatEngineChoiceContext.Provider value={session.engine}>
        <ChatSessionComposerSlot
          session={wiring}
          composerRef={session.composerRef}
          sessionId={session.sessionId}
          target={session.target}
          tabId={session.tabId}
          isVisible={session.isVisible}
          isFocusedGroup={session.isFocusedGroup}
          {...(avatar ? { avatar } : {})}
          continuation={
            avatar || wiring.hostOutage ? null : wiring.controller.usageLimitContinuation
          }
          {...(placeholder === undefined ? {} : { placeholder })}
          {...(session.consult ? { consult: session.consult } : {})}
          {...(reply ? { reply, dismissReply, revealReply } : {})}
        />
      </ChatEngineChoiceContext.Provider>
    </ChatViewKitPieceEnv>
  )
}
