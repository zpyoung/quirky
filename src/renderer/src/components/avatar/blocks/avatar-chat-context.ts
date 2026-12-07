import { createContext, useContext } from 'react'
import type { AvatarFeed } from './avatar-block-feed'

/** The avatar's data for its own chat; null in every other chat. */
export const AvatarChatContext = createContext<AvatarFeed | null>(null)

export function useAvatarChat(): AvatarFeed | null {
  return useContext(AvatarChatContext)
}
