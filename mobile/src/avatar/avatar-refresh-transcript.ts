import { nativeChatNoticeBlock } from '../../../src/shared/native-chat-notice'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'

export const AVATAR_REFRESHED_PRESENTATION = 'avatar-refreshed'
export const AVATAR_REFRESHED_LABEL = 'Avatar refreshed'

const AVATAR_SEED_PREFIX = "You are the user's avatar:"

function isAvatarSeed(message: NativeChatMessage): boolean {
  return (
    message.role === 'user' &&
    message.blocks.some(
      (block) => block.type === 'text' && block.text.startsWith(AVATAR_SEED_PREFIX)
    )
  )
}

/**
 * The avatar's thread as the person reads it across refreshes: Quirky's seed instructions never
 * show as their message, and each context clear reads as one "Avatar refreshed" divider.
 */
export function avatarRefreshTranscript(
  messages: readonly NativeChatMessage[]
): NativeChatMessage[] {
  return messages.flatMap((message) => {
    if (isAvatarSeed(message)) {
      return []
    }
    if (
      message.role !== 'system' ||
      nativeChatNoticeBlock(message.blocks)?.presentation !== 'context-cleared'
    ) {
      return [message]
    }
    return [
      {
        ...message,
        blocks: message.blocks.map((block) =>
          block.type === 'text' && block.presentation === 'context-cleared'
            ? {
                ...block,
                text: AVATAR_REFRESHED_LABEL,
                presentation: AVATAR_REFRESHED_PRESENTATION
              }
            : block
        )
      }
    ]
  })
}
