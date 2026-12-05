import { CircleAlert, Play } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { AVATAR_VERBS } from '../../../../../shared/avatar/avatar-verbs'
import type { AvatarLogEntry } from '../../../../../shared/avatar/avatar-types'
import { useAvatarHostName } from './avatar-item-labels'

const timeOf = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function stringField(entry: AvatarLogEntry, key: string): string | null {
  const value = entry.body[key]
  return typeof value === 'string' ? value : null
}

/** What the avatar did, in the catalog's words for the verb it ran. */
function actionText(verb: string | null): string {
  const known = AVATAR_VERBS.find((candidate) => candidate.name === verb)
  return known?.summary || verb || translate('components.avatar.blocks.action.unknown', 'Acted')
}

/** A quiet line in the avatar's chat for something it started, steered or stopped. */
export function AvatarActionRow({ entry }: { entry: AvatarLogEntry }): React.JSX.Element {
  const failed = stringField(entry, 'failed')
  const host = useAvatarHostName(stringField(entry, 'host') ?? entry.target?.hostId ?? 'local')
  const target = entry.target
    ? `${entry.target.kind} ${entry.target.id}${host === null ? '' : ` · ${host}`}`
    : null
  const Glyph = failed === null ? Play : CircleAlert
  return (
    <div
      role="status"
      data-chat-row="avatar-action"
      data-failed={failed === null ? 'false' : 'true'}
      className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint"
    >
      <Glyph
        aria-hidden="true"
        className={
          failed === null ? 'size-3.5 shrink-0 text-primary' : 'size-3.5 shrink-0 text-destructive'
        }
      />
      <span className="min-w-0 truncate">
        <b className="font-semibold text-chat-foreground">
          {actionText(stringField(entry, 'verb'))}
        </b>
        {target === null ? null : <span>{` · ${target}`}</span>}
        {failed === null ? null : (
          <span className="text-destructive">
            {` · ${translate('components.avatar.blocks.action.failed', 'failed: {{code}}', { code: failed })}`}
          </span>
        )}
        <span>{` · ${timeOf(entry.at)}`}</span>
      </span>
    </div>
  )
}
