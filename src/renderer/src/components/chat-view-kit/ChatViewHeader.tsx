import type { ChatHeaderProps } from '../../../../packages/plugin-sdk/chat-view'
import { ChatContextAction } from '../chat/context/ChatContextAction'
import { ChatHeader } from '../chat/header/ChatHeader'
import { useChatCacheTtlMs } from '../chat/header/ChatSessionHeader'
import { useChatViewKitSlice } from './chat-view-kit-store'

export function ChatViewHeader({ title, trailing }: ChatHeaderProps): React.JSX.Element {
  const { wiring, header } = useChatViewKitSlice('session')
  const { target, sessionId } = useChatViewKitSlice('chat')
  const { controller, agent } = wiring
  const cacheTtlMs = useChatCacheTtlMs()
  return (
    <ChatHeader
      title={title ?? header.title}
      agentLabel={header.agentName}
      modelLabel={header.modelLabel}
      status={header.status}
      contextUsage={controller.contextUsage}
      journalItems={controller.journalItems}
      sessionAgent={agent}
      onRename={title === undefined ? header.onRename : undefined}
      cacheTtlMs={cacheTtlMs}
      context={
        <ChatContextAction
          target={target}
          sessionId={sessionId}
          agent={agent}
          turn={header.status.kind}
        />
      }
      trailing={trailing}
    />
  )
}
