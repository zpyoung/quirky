import { createContext, useContext, type ReactNode } from 'react'
import { translate } from '@/i18n/i18n'
import type { NativeChatDeliveryNotice } from '../../native-chat/structured-agent-session-delivery-notices'

const NO_NOTICES: ReadonlyMap<string, NativeChatDeliveryNotice> = new Map()

/** The chat's delivery notices, by the item id each message renders under. */
export const ChatDeliveryNoticesContext = createContext(NO_NOTICES)

/** Why the message under `itemId` did not go through; undefined when it did, or still may. */
export function useChatDeliveryError(itemId: string | undefined): string | undefined {
  const notices = useContext(ChatDeliveryNoticesContext)
  return itemId === undefined ? undefined : notices.get(itemId)?.text
}

/** The message whose reason is already drawn around this subtree. */
const DrawnAroundContext = createContext<string | null>(null)

/** A message's pending acknowledgement or rejection, drawn once even inside a custom chat view. */
export function ChatDeliveryError({ itemId }: { itemId: string }): React.JSX.Element | null {
  const notice = useContext(ChatDeliveryNoticesContext).get(itemId)
  const drawnAround = useContext(DrawnAroundContext) === itemId
  if (notice === undefined || drawnAround) {
    return null
  }
  if (notice.waiting) {
    return (
      <p role="status" className="text-xs text-chat-foreground-faint [overflow-wrap:anywhere]">
        {translate(
          'components.chat.turn.waitingForAcknowledgement',
          'Waiting for the agent to acknowledge this message. It may wait for the current command to finish. Use Stop to interrupt.'
        )}
      </p>
    )
  }
  return notice.text === undefined ? null : (
    <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
      {notice.text}
    </p>
  )
}

/** A view's own row with the reason under it, said once even where the row holds the kit's item. */
export function WithChatDeliveryError({
  itemId,
  children
}: {
  itemId: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <>
      <DrawnAroundContext.Provider value={itemId}>{children}</DrawnAroundContext.Provider>
      <ChatDeliveryError itemId={itemId} />
    </>
  )
}
