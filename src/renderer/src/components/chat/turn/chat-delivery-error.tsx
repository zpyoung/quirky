import { createContext, useContext } from 'react'
import type { NativeChatDeliveryNotice } from '../../native-chat/structured-agent-session-delivery-notices'

const NO_NOTICES: ReadonlyMap<string, NativeChatDeliveryNotice> = new Map()

/** The chat's delivery notices, by the item id each message renders under. */
export const ChatDeliveryNoticesContext = createContext(NO_NOTICES)

/** Why the message under `itemId` did not go through; undefined when it did, or still may. */
export function useChatDeliveryError(itemId: string | undefined): string | undefined {
  const notices = useContext(ChatDeliveryNoticesContext)
  return itemId === undefined ? undefined : notices.get(itemId)?.text
}

export function ChatDeliveryError({ itemId }: { itemId: string }): React.JSX.Element | null {
  const text = useChatDeliveryError(itemId)
  return text === undefined ? null : (
    <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
      {text}
    </p>
  )
}
