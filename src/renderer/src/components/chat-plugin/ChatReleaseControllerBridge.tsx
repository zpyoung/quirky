import { useEffect } from 'react'
import { startChatReleaseController } from './chat-release-controller'

/** Renders nothing; runs the Chat release sequence for the lifetime of the app window. */
export function ChatReleaseControllerBridge(): null {
  useEffect(() => startChatReleaseController(), [])
  return null
}
