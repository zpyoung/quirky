import { createContext } from 'react'
import type { useChatEngineChoice } from '../composer/use-chat-engine-choice'

/** Set by a mount that has already made this chat's engine choice, which its composer then
 *  shares: the choice switches a draft off an engine that can't run, and must do that once. */
export const ChatEngineChoiceContext = createContext<ReturnType<typeof useChatEngineChoice> | null>(
  null
)
