import { agentJournalSubmissionKey } from '../../../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session-journal-types'
import {
  readAvatarHostNote,
  type AvatarHeldCallNote,
  type AvatarHostNote
} from '../../../../../shared/avatar/avatar-envelopes'
import { translate } from '@/i18n/i18n'

function heldCallLine(note: AvatarHeldCallNote): string {
  switch (note) {
    case 'ran':
      return translate(
        'components.chat.turn.avatarHeldCallRan',
        'An action you approved on a card ran'
      )
    case 'unanswered':
      return translate(
        'components.chat.turn.avatarHeldCallUnanswered',
        "A card got no answer, so its action didn't run"
      )
    case 'failed':
      return translate(
        'components.chat.turn.avatarHeldCallFailed',
        'An action you approved on a card failed'
      )
    case 'not-run':
      return translate(
        'components.chat.turn.avatarHeldCallNotRun',
        "An action from a card didn't run"
      )
  }
}

function avatarHostNoteLines(note: AvatarHostNote): string[] {
  return [
    ...note.reports.map((report) =>
      translate('components.chat.turn.avatarReport', 'Passed to the avatar: {{report}}', {
        report
      })
    ),
    ...note.answers.map((answer) =>
      answer === null
        ? translate('components.chat.turn.avatarActedOnCard', 'You acted on a card')
        : translate('components.chat.turn.avatarAnswered', 'You answered: {{answer}}', { answer })
    ),
    ...note.heldCalls.map(heldCallLine),
    ...(note.rulesChanged
      ? [
          translate(
            'components.chat.turn.avatarRulesSent',
            'The avatar was given your current rules'
          )
        ]
      : [])
  ]
}

/** Quirky's own note to the avatar, one quiet line per thing it said, never as the user's bubble. */
export function AvatarHostNoteRow({ note }: { note: AvatarHostNote }): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-col" data-chat-row="avatar-host-note">
      {avatarHostNoteLines(note).map((line, index) => (
        <p key={index} className="truncate text-xs text-chat-foreground-faint" title={line}>
          {line}
        </p>
      ))}
    </div>
  )
}

/** Quirky's own note in a message it sent itself; null for a person's or an agent's words. */
export function hostNoteOf(
  user: Pick<AgentJournalRenderItem, 'itemId' | 'body'>,
  hostSentItemIds: ReadonlySet<string> | undefined
): AvatarHostNote | null {
  const body = user.body
  if (body.kind !== 'message' || body.from !== undefined || !hostSentItemIds?.has(user.itemId)) {
    return null
  }
  return readAvatarHostNote(
    body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n\n')
  )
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
