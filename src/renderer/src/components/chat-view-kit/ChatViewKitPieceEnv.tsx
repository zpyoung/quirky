import type { ReactNode } from 'react'
import { ChatSubagentDetailsContext } from '../chat/panels/chat-subagent-details-context'
import { ChatDeliveryNoticesContext } from '../chat/turn/chat-delivery-error'
import { ChatErrorActionsProvider } from '../chat/turn/chat-error-actions'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../chat/turn/chat-turn-env'
import type { ChatViewKitSession } from './use-chat-view-kit-session'

/** The contexts the built-in chat's rows and cards read, for a piece drawn in a plugin's view. */
export function ChatViewKitPieceEnv({
  session,
  turnEnv = session.turnEnv,
  children
}: {
  session: ChatViewKitSession
  turnEnv?: ChatTurnEnv
  children: ReactNode
}): React.JSX.Element {
  return (
    <ChatTurnEnvContext.Provider value={turnEnv}>
      <ChatDeliveryNoticesContext.Provider value={session.wiring.deliveryNotices}>
        <ChatErrorActionsProvider actions={session.wiring.errorActions}>
          <ChatSubagentDetailsContext.Provider value={session.sheet.context}>
            {children}
          </ChatSubagentDetailsContext.Provider>
        </ChatErrorActionsProvider>
      </ChatDeliveryNoticesContext.Provider>
    </ChatTurnEnvContext.Provider>
  )
}
