/** What a plugin's view imports as the kit: exactly the values `chat-view.d.ts` declares. */

export const CHAT_VIEW_KIT_MAJOR = 1

export {
  useAgentData,
  useChatItems,
  useChatOptions,
  useChatRequests,
  useChatSend,
  useChatSubagents,
  useChatTurn
} from './chat-view-hooks'
export { ChatViewComposer as ChatComposer } from './ChatViewComposer'
export { ChatViewHeader as ChatHeader } from './ChatViewHeader'
export { ChatViewRequestCard as ChatRequestCard } from './ChatViewRequestCard'
export { ChatViewSubagentList as ChatSubagentList } from './ChatViewSubagentList'
export { ChatViewTimeline as ChatTimeline } from './ChatViewTimeline'
export { ChatViewTimelineItem as ChatTimelineItem } from './ChatViewTimelineItem'
