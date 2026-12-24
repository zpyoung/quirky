import type { AgentJournalSubmission } from '../../../src/shared/agent-session-journal-types'
import {
  AVATAR_HOST_NOTE_COPY,
  avatarHostNoteIn,
  avatarHostNoteLines,
  hostSentItemIds
} from '../../../src/shared/avatar/avatar-host-note'
import { AVATAR_SEED_OPENING } from '../../../src/shared/avatar/avatar-types'
import { nativeChatNoticeBlock } from '../../../src/shared/native-chat-notice'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { Translate } from '../i18n/mobile-i18n'

export const AVATAR_REFRESHED_PRESENTATION = 'avatar-refreshed'
export const AVATAR_REFRESHED_LABEL = 'Avatar refreshed'
/** On each line of a note Quirky sent the avatar itself, which never draws as your message. */
export const AVATAR_HOST_NOTE_PRESENTATION = 'avatar-host-note'

function isAvatarSeed(message: NativeChatMessage): boolean {
  return (
    message.role === 'user' &&
    message.blocks.some(
      (block) => block.type === 'text' && block.text.startsWith(AVATAR_SEED_OPENING)
    )
  )
}

const shownNotes = new WeakMap<
  NativeChatMessage,
  { translate: Translate; shown: NativeChatMessage }
>()

/** Quirky's own note as its lines, still the row that opens its turn; null for anyone's words. */
function hostNoteMessage(
  message: NativeChatMessage,
  hostSent: ReadonlySet<string>,
  translate: Translate
): NativeChatMessage | null {
  // the same object while its row is unchanged, so a streamed reply redraws no note
  const held = hostSent.has(message.id) ? shownNotes.get(message) : undefined
  if (held?.translate === translate) {
    return held.shown
  }
  const note = avatarHostNoteIn(
    { itemId: message.id, from: message.from, blocks: message.blocks },
    hostSent
  )
  if (!note) {
    return null
  }
  const lines = avatarHostNoteLines(note, (id, values) =>
    translate(`session.chat.avatarNote.${id}`, AVATAR_HOST_NOTE_COPY[id], values)
  )
  const shown: NativeChatMessage = {
    ...message,
    blocks: lines.map((text) => ({
      type: 'text',
      text,
      presentation: AVATAR_HOST_NOTE_PRESENTATION
    }))
  }
  shownNotes.set(message, { translate, shown })
  return shown
}

/**
 * The avatar's thread as the person reads it across refreshes: Quirky's seed instructions never
 * show as their message, its notes to the avatar read as quiet lines, and each context clear reads
 * as one "Avatar refreshed" divider.
 */
export function avatarRefreshTranscript(
  messages: readonly NativeChatMessage[],
  submissions: readonly AgentJournalSubmission[],
  translate: Translate
): NativeChatMessage[] {
  const hostSent = hostSentItemIds(submissions)
  return messages.flatMap((message) => {
    if (isAvatarSeed(message)) {
      return []
    }
    const hostNote = hostNoteMessage(message, hostSent, translate)
    if (hostNote) {
      return [hostNote]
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
