import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AvatarHostNote } from '../../../../../shared/avatar/avatar-envelopes'
import {
  AVATAR_HOST_NOTE_COPY as COPY,
  avatarHostNoteIn,
  avatarHostNoteLines,
  type AvatarHostNoteSay
} from '../../../../../shared/avatar/avatar-host-note'
import { translate } from '@/i18n/i18n'

const say: AvatarHostNoteSay = (id, values) => {
  switch (id) {
    case 'report':
      return translate('components.chat.turn.avatarReport', COPY.report, values)
    case 'actedOnCard':
      return translate('components.chat.turn.avatarActedOnCard', COPY.actedOnCard)
    case 'answered':
      return translate('components.chat.turn.avatarAnswered', COPY.answered, values)
    case 'heldCallRan':
      return translate('components.chat.turn.avatarHeldCallRan', COPY.heldCallRan)
    case 'heldCallUnanswered':
      return translate('components.chat.turn.avatarHeldCallUnanswered', COPY.heldCallUnanswered)
    case 'heldCallFailed':
      return translate('components.chat.turn.avatarHeldCallFailed', COPY.heldCallFailed)
    case 'heldCallNotRun':
      return translate('components.chat.turn.avatarHeldCallNotRun', COPY.heldCallNotRun)
    case 'rulesSent':
      return translate('components.chat.turn.avatarRulesSent', COPY.rulesSent)
  }
}

/** Quirky's own note to the avatar, one quiet line per thing it said, never as the user's bubble. */
export function AvatarHostNoteRow({ note }: { note: AvatarHostNote }): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-col" data-chat-row="avatar-host-note">
      {avatarHostNoteLines(note, say).map((line, index) => (
        <p key={index} className="truncate text-xs text-chat-foreground-faint" title={line}>
          {line}
        </p>
      ))}
    </div>
  )
}

/** `avatarHostNoteIn` for a journal item. */
export function hostNoteOf(
  user: Pick<AgentJournalRenderItem, 'itemId' | 'body'>,
  hostSentItemIds: ReadonlySet<string> | undefined
): AvatarHostNote | null {
  const { itemId, body } = user
  return body.kind === 'message'
    ? avatarHostNoteIn({ itemId, from: body.from, blocks: body.blocks }, hostSentItemIds)
    : null
}
