import { useMemo } from 'react'
import type { ChatSubagentListProps } from '../../../../packages/plugin-sdk/chat-view'
import { AgentDock } from '../chat/panels/AgentDock'
import { ChatSubagentDetailsContext } from '../chat/panels/chat-subagent-details-context'
import { useChatViewKitSlice } from './chat-view-kit-store'
import { ChatViewKitPieceEnv } from './ChatViewKitPieceEnv'
import { chatViewSubagentRoster } from './chat-view-subagents'

export function ChatViewSubagentList({
  subagents,
  onOpen
}: ChatSubagentListProps): React.JSX.Element {
  const session = useChatViewKitSlice('session')
  const held = useChatViewKitSlice('subagents')
  const liveRoster = session.wiring.controller.subagentRoster
  const roster = useMemo(
    () => chatViewSubagentRoster(subagents ?? held, liveRoster),
    [subagents, held, liveRoster]
  )
  const { context } = session.sheet
  const opening = useMemo(
    () => (onOpen ? { details: context.details, open: (id: string) => onOpen(id) } : context),
    [context, onOpen]
  )
  return (
    <ChatViewKitPieceEnv session={session}>
      <ChatSubagentDetailsContext.Provider value={opening}>
        <AgentDock
          key={session.childScope}
          roster={roster}
          agentIdsOnScreen={subagents ? undefined : session.agentIdsOnScreen}
        />
      </ChatSubagentDetailsContext.Provider>
    </ChatViewKitPieceEnv>
  )
}
