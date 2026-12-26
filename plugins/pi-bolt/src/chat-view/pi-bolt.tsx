// Pi-Bolt's view: the chat view starter from the plugin SDK, plus the extension status strip.
import type { PluginChatViewProps } from '@quirky/plugin-sdk/chat-view'
import {
  ChatComposer,
  ChatHeader,
  ChatRequestCard,
  ChatSubagentList,
  ChatTimeline,
  useChatRequests
} from '@quirky/plugin-sdk/chat-view'
import { ExtensionStatusStrip } from './extension-status-strip'
import { TrajectoryInspector } from './trajectory-inspector'
import './pi-bolt.css'

export const chatViewKit = 1

export function ChatView(props: PluginChatViewProps) {
  const { requests } = useChatRequests()
  // The timeline answers approvals where they happened, but only records a question.
  const questions = requests.filter((request) => request.kind === 'question')
  return (
    <div className="pi-bolt-view">
      <ChatHeader />
      <ChatTimeline />
      <ChatSubagentList />
      <TrajectoryInspector key={props.sessionId} />
      <ExtensionStatusStrip />
      <ChatComposer
        above={
          questions.length > 0 ? (
            <div className="pi-bolt-view-questions">
              {questions.map((request) => (
                <ChatRequestCard key={request.id} request={request} />
              ))}
            </div>
          ) : undefined
        }
      />
    </div>
  )
}
