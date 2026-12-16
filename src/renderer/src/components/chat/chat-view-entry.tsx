import type { ChatViewModule } from '@/components/chat-plugin/chat-view-contract'
import { ChatSession } from './session/ChatSession'

export const chatViewModule: ChatViewModule = { contract: 1, ChatView: ChatSession }
