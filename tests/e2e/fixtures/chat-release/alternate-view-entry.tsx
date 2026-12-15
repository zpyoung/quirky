import { createElement } from 'react'

function AlternateChatView({ sessionId }: { sessionId: string }) {
  return createElement('div', { 'data-testid': 'alternate-chat-view' }, sessionId)
}

export const chatViewModule = { contract: 1, ChatView: AlternateChatView }
