import { agentJournalSubmissionKey } from '../agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../agent-session-journal-types'
import type { NativeChatBlock } from '../native-chat-types'
import {
  readAvatarHostNote,
  type AvatarHeldCallNote,
  type AvatarHostNote
} from './avatar-envelopes'

/** Every line a note is drawn as, in English; each client translates them under its own keys. */
export const AVATAR_HOST_NOTE_COPY = {
  report: 'Passed to the avatar: {{report}}',
  actedOnCard: 'You acted on a card',
  answered: 'You answered: {{answer}}',
  heldCallRan: 'An action you approved on a card ran',
  heldCallUnanswered: "A card got no answer, so its action didn't run",
  heldCallFailed: 'An action you approved on a card failed',
  heldCallNotRun: "An action from a card didn't run",
  rulesSent: 'The avatar was given your current rules'
}
export type AvatarHostNoteCopyId = keyof typeof AVATAR_HOST_NOTE_COPY
export type AvatarHostNoteSay = (
  id: AvatarHostNoteCopyId,
  values?: Record<string, string>
) => string

const HELD_CALL_COPY: Record<AvatarHeldCallNote, AvatarHostNoteCopyId> = {
  ran: 'heldCallRan',
  unanswered: 'heldCallUnanswered',
  failed: 'heldCallFailed',
  'not-run': 'heldCallNotRun'
}

/** One line per thing Quirky told the avatar, in the client's own language. */
export function avatarHostNoteLines(note: AvatarHostNote, say: AvatarHostNoteSay): string[] {
  return [
    ...note.reports.map((report) => say('report', { report })),
    ...note.answers.map((answer) =>
      answer === null ? say('actedOnCard') : say('answered', { answer })
    ),
    ...note.heldCalls.map((held) => say(HELD_CALL_COPY[held])),
    ...(note.rulesChanged ? [say('rulesSent')] : [])
  ]
}

/** Ids of user items Quirky sent itself; a person's send or card, or no origin, is left out. */
export function hostSentItemIds(submissions: readonly AgentJournalSubmission[]): Set<string> {
  return new Set(
    submissions.flatMap((row) =>
      row.origin === 'host' && row.queuedMessageId === undefined && row.source === undefined
        ? [
            agentJournalSubmissionKey(row.clientMessageId),
            ...(row.providerItemId === null ? [] : [row.providerItemId])
          ]
        : []
    )
  )
}

/** Quirky's own note in a message it sent itself; null for a person's or an agent's words. */
export function avatarHostNoteIn(
  message: { itemId: string; from?: unknown; blocks: readonly NativeChatBlock[] },
  hostSent: ReadonlySet<string> | undefined
): AvatarHostNote | null {
  if (message.from !== undefined || !hostSent?.has(message.itemId)) {
    return null
  }
  return readAvatarHostNote(
    message.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n\n')
  )
}
