import {
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode
} from 'react'
import type { ChatViewProps } from '@/components/chat-plugin/chat-view-contract'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import {
  pluginAgentPresentation,
  usePluginAgentDirectoryVersion
} from '@/lib/plugin-agent-directory'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import type { ChatViewAgent, PluginChatViewProps } from '../../../../packages/plugin-sdk/chat-view'
import { ChatSubagentSheet } from '../chat/panels/ChatSubagentSheet'
import { ChatViewKitContext, createChatViewKitStore } from './chat-view-kit-store'
import { ChatViewKitPieceEnv } from './ChatViewKitPieceEnv'
import { useChatViewKitSession } from './use-chat-view-kit-session'
import { useChatViewKitState } from './use-chat-view-kit-state'

type ChatViewKitProviderProps = ChatViewProps & {
  View: ComponentType<PluginChatViewProps>
  /** Drawn in the view's place while it waits outside a `Suspense` of its own. */
  waiting?: ReactNode
}

function useChatViewAgent(agent: string, executionHostId: string): ChatViewAgent {
  // A plugin agent's name and icon can arrive after the view is drawn.
  usePluginAgentDirectoryVersion()
  const fromPlugin = isPluginAgentId(agent)
  const name = structuredAgentLabel(agent, executionHostId)
  const iconUrl = fromPlugin ? pluginAgentPresentation(agent, executionHostId).iconUrl : undefined
  return useMemo(
    () => ({ id: agent, name, fromPlugin, ...(iconUrl ? { iconUrl } : {}) }),
    [agent, name, fromPlugin, iconUrl]
  )
}

function ChatViewKitChat({ View, waiting, ...chat }: ChatViewKitProviderProps): React.JSX.Element {
  const session = useChatViewKitSession(chat)
  const state = useChatViewKitState(session)
  const [store] = useState(() => createChatViewKitStore(state))
  useLayoutEffect(() => store.set(state))
  const { sessionId, isVisible } = chat
  const agent = useChatViewAgent(session.wiring.agent, session.hostId)
  // The same element while its props hold, so the view redraws only for what its hooks read.
  const view = useMemo(
    () => <View sessionId={sessionId} agent={agent} isVisible={isVisible} />,
    [View, sessionId, agent, isVisible]
  )
  const { sheet, rootRef, wiring } = session
  const { setPane } = sheet
  const setRoot = useCallback(
    (element: HTMLDivElement | null) => {
      rootRef.current = element
      setPane(element)
    },
    [rootRef, setPane]
  )
  return (
    <ChatViewKitContext.Provider value={store}>
      <div
        ref={setRoot}
        tabIndex={-1}
        className="relative isolate flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden focus:outline-none"
      >
        <div className="contents" inert={sheet.entry !== undefined}>
          <Suspense fallback={waiting}>{view}</Suspense>
        </div>
        {sheet.pane && (
          <ChatViewKitPieceEnv session={session}>
            <ChatSubagentSheet
              container={sheet.pane}
              entry={sheet.entry}
              entries={sheet.entries}
              details={sheet.entry ? sheet.context.details.get(sheet.entry.id) : undefined}
              onSelect={sheet.select}
              onClose={sheet.close}
              onRestoreFocus={sheet.restoreFocus}
              markdown={session.markdown}
              waiting={wiring.controller.prompts.length > 0}
              hasOlder={wiring.controller.hasOlder}
              loadingOlder={wiring.controller.loadingOlder}
              onLoadOlder={() => void state.items.loadOlder()}
            />
          </ChatViewKitPieceEnv>
        )}
      </div>
    </ChatViewKitContext.Provider>
  )
}

/**
 * Where a plugin's chat view runs: one chat's session, offered to the view's hooks and pieces. The
 * slot that mounts it supplies the chat root's markers.
 */
export function ChatViewKitProvider(props: ChatViewKitProviderProps): React.JSX.Element {
  return <ChatViewKitChat key={props.sessionId} {...props} />
}
