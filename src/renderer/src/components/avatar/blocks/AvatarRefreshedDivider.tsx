import { translate } from '@/i18n/i18n'

const timeOf = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** Where the avatar's context was cleared and it started again from Quirky's own state. */
export function AvatarRefreshedDivider({ at }: { at: number }): React.JSX.Element {
  return (
    <div
      role="separator"
      data-chat-row="avatar-refreshed"
      className="my-1 flex items-center gap-2 text-2xs uppercase tracking-wide text-chat-foreground-faint"
    >
      <span className="h-px flex-1 bg-border" />
      <span>
        {translate('components.avatar.blocks.refreshed', 'Avatar refreshed · {{time}}', {
          time: timeOf(at)
        })}
      </span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}
