import { createContext, useContext, type ReactNode } from 'react'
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

export function ChatDeliveryError({ itemId }: { itemId: string }): React.JSX.Element | null {
  const text = useChatDeliveryError(itemId)
  const drawnAround = useContext(DrawnAroundContext) === itemId
  return text === undefined || drawnAround ? null : (
    <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
      {text}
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
