import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { selectHeadAsk } from '@/store/slices/fork-ask-question-tool/asks'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import { nativeChatAskPaneKey } from '../../../../shared/fork-ask-question-tool/native-chat-ask-pane'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { AskPromptCard } from '../fork-ask-question-tool/AskPromptCard'
import { ChatSession } from '../chat/session/ChatSession'
import type { NativeChatViewProps } from './native-chat-view-types'
import { NativeChatPaneFileDropSurface } from './NativeChatPaneFileDropSurface'
import { useRemoteChatAsk } from './use-remote-chat-ask'

export type { NativeChatViewProps } from './native-chat-view-types'

function NativeChatAskDock({
  paneKey,
  target
}: {
  paneKey: string
  target: RuntimeClientTarget
}): React.JSX.Element | null {
  const localAsk = useAppStore((state) =>
    target.kind === 'local' ? selectHeadAsk(state, paneKey) : null
  )
  const remoteAsk = useRemoteChatAsk(runtimeTargetEnvironmentId(target), paneKey)
  const ask = localAsk ?? remoteAsk
  return ask?.spec ? <AskPromptCard model={{ ...ask, spec: ask.spec }} target={target} /> : null
}

/** A structured chat tab: the chat view inside the pane's file drop surface. */
export default function NativeChatView(props: NativeChatViewProps): React.JSX.Element {
  const paneKey = useMemo(() => nativeChatAskPaneKey(props.sessionId), [props.sessionId])
  const askDockKey = `${runtimeTargetEnvironmentId(props.target) ?? 'local'}:${paneKey}`
  return (
    <NativeChatPaneFileDropSurface className="relative flex h-full min-h-0 min-w-0 w-full">
      <ChatSession
        key={props.sessionId}
        tabId={props.tabId}
        groupId={props.groupId}
        sessionId={props.sessionId}
        target={props.target}
        agent={props.agent}
        isVisible={props.isVisible}
        isFocusedGroup={props.isFocusedGroup}
        askDock={
          props.isVisible ? (
            <NativeChatAskDock key={askDockKey} paneKey={paneKey} target={props.target} />
          ) : undefined
        }
      />
    </NativeChatPaneFileDropSurface>
  )
}
