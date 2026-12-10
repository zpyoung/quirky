import type { AiVaultSession } from '../../shared/ai-vault-types'
import { TEXT_TASK_PROMPT_OPENINGS } from '../../shared/text-generation/text-task-prompt-openings'

// A text task is one prompt and its short reply; a longer transcript is someone's chat.
const MAX_TEXT_TASK_REQUEST_MESSAGES = 6

/**
 * Whether a transcript is one of Quirky's own one-shot text tasks (chat naming, dictation cleanup)
 * rather than a conversation. The agent CLI saves that run beside the user's chats in the same
 * project folder, so Session History listed it, and opening it resumed the task instead of the
 * chat. A transcript someone kept typing into is theirs, so it needs the task prompt as its only
 * user turn.
 */
export function isTextTaskRequestSession(session: AiVaultSession): boolean {
  if (session.previewMessagesTruncated || session.messageCount > MAX_TEXT_TASK_REQUEST_MESSAGES) {
    return false
  }
  const [request, ...followUps] = session.previewMessages.filter(
    (message) => message.role === 'user'
  )
  const text = request?.text.trimStart()
  return (
    followUps.length === 0 &&
    text !== undefined &&
    TEXT_TASK_PROMPT_OPENINGS.some((opening) => text.startsWith(opening))
  )
}
