import { skipClaudePastedContentTag } from '../quirky-dispatch-status-prompt'

/** First line of every message the avatar sends an agent, so the agent knows who is speaking. */
export const AVATAR_MESSAGE_HEADER = 'From your avatar:'

/** How every bot's header line starts, so a reader can tell a bot's message from the avatar's. */
export const BOT_MESSAGE_HEADER_PREFIX = 'From your bot '

/**
 * True when an agent's prompt is a note the avatar or a bot typed into it, read from the raw hook
 * prompt or its folded status preview, bare or inside Claude's `<pasted_content>` wrapper.
 */
export function isQuirkyAgentNotePrompt(prompt: string): boolean {
  const start = skipClaudePastedContentTag(prompt, prompt.length - prompt.trimStart().length)
  return (
    start !== -1 &&
    (prompt.startsWith(AVATAR_MESSAGE_HEADER, start) ||
      prompt.startsWith(BOT_MESSAGE_HEADER_PREFIX, start))
  )
}
