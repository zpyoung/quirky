// The core conversation, built from the chat view kit. Quirky supplies React and the kit, so a view
// imports them and never bundles its own.
import {
  ChatComposer,
  ChatHeader,
  ChatRequestCard,
  ChatSubagentList,
  ChatTimeline,
  useChatRequests
} from '@quirky/plugin-sdk/chat-view'
import './starter.css'

export const chatViewKit = 1

export function ChatView() {
  const { requests } = useChatRequests()
  // The timeline answers approvals where they happened, but only records a question.
  const questions = requests.filter((request) => request.kind === 'question')
  return (
    <div className="starter-view">
      <ChatHeader />
      <ChatTimeline />
      <ChatSubagentList />
      <ChatComposer
        above={
          questions.length > 0 ? (
            <div className="starter-view-questions">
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
