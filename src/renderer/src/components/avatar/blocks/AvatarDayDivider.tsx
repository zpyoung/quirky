import { getIntlLocale, translate } from '@/i18n/i18n'
import type { AvatarDayRecap } from '../../../../../shared/avatar/avatar-timeline'

function counted(count: number, one: [string, string], other: [string, string]): string | null {
  if (count === 0) {
    return null
  }
  const [key, fallback] = count === 1 ? one : other
  return translate(key, fallback, { count })
}

/** The recap line, from log counts only: what the avatar did, passed, settled and was refused. */
export function avatarDayRecapText(recap: AvatarDayRecap): string {
  const parts = [
    counted(
      recap.actions,
      ['components.avatar.blocks.day.actions_one', '{{count}} action'],
      ['components.avatar.blocks.day.actions_other', '{{count}} actions']
    ),
    counted(
      recap.passed,
      ['components.avatar.blocks.day.passed_one', '{{count}} item passed to you'],
      ['components.avatar.blocks.day.passed_other', '{{count}} items passed to you']
    ),
    counted(
      recap.settled,
      ['components.avatar.blocks.day.settled_one', '{{count}} item settled for you'],
      ['components.avatar.blocks.day.settled_other', '{{count}} items settled for you']
    ),
    counted(
      recap.refused,
      ['components.avatar.blocks.day.refused_one', '{{count}} action refused by Quirky'],
      ['components.avatar.blocks.day.refused_other', '{{count}} actions refused by Quirky']
    ),
    counted(
      recap.youActed,
      ['components.avatar.blocks.day.youActed_one', '{{count}} change by you'],
      ['components.avatar.blocks.day.youActed_other', '{{count}} changes by you']
    )
  ].filter((part): part is string => part !== null)
  if (parts.length === 0) {
    return translate('components.avatar.blocks.day.quiet', 'Nothing new in the log')
  }
  const locale = getIntlLocale()
  const counts = new Intl.ListFormat(locale).format(parts)
  return recap.since === null
    ? translate('components.avatar.blocks.day.summary', 'The log records {{counts}}.', { counts })
    : translate(
        'components.avatar.blocks.day.since',
        'Since {{time}}, the log records {{counts}}.',
        {
          time: new Date(recap.since).toLocaleString(locale, {
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit'
          }),
          counts
        }
      )
}

/** The first turn of a local day: the date, and a recap counted from the avatar's log. */
export function AvatarDayDivider({
  dayStart,
  recap
}: {
  dayStart: number
  recap: AvatarDayRecap
}): React.JSX.Element {
  return (
    <div data-chat-row="avatar-day" className="mt-2 flex flex-col gap-1">
      <div
        role="separator"
        className="flex items-center gap-2 text-xs font-medium text-chat-foreground-faint"
      >
        <span className="h-px flex-1 bg-border" />
        <span>
          {new Date(dayStart).toLocaleDateString(getIntlLocale(), {
            weekday: 'short',
            month: 'short',
            day: 'numeric'
          })}
        </span>
        <span className="h-px flex-1 bg-border" />
      </div>
      <p data-testid="avatar-day-recap" className="text-center text-xs text-chat-foreground-faint">
        {avatarDayRecapText(recap)}
      </p>
    </div>
  )
}
