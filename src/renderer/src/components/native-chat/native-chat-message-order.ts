import type { NativeChatMessage } from '../../../../shared/native-chat-types'
import { NATIVE_CHAT_STREAMING_ID } from '../../../../shared/native-chat-streaming'
import { compareNativeChatTranscriptMessages } from '../../../../shared/native-chat-transcript-projection'
import { isLaunchPromptMessageId, isPendingMessageId } from './native-chat-pending'

// Why: the tail bubbles form fixed tiers that timestamps alone can't express.
// The streaming preview (null timestamp) must follow real content but sit ahead
// of the optimistic composer echoes and queued sends, which carry finite timestamps
// that would otherwise sort past it. Rank first, then timestamp within a tier.
function messageSortRank(message: NativeChatMessage): number {
  if (message.id === NATIVE_CHAT_STREAMING_ID) {
    return 1
  }
  if (message.queued || isPendingMessageId(message.id) || isLaunchPromptMessageId(message.id)) {
    return 2
  }
  return 0
}

// Rank first; within a tier the transcript's shared order.
export function compareMessages(a: NativeChatMessage, b: NativeChatMessage): number {
  const ar = messageSortRank(a)
  const br = messageSortRank(b)
  if (ar !== br) {
    return ar - br
  }
  return compareNativeChatTranscriptMessages(a, b)
}
