import { BellOff } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

/** Title-row bell-off mark for a workspace whose notifications the user muted; renders nothing otherwise. */
export function WorktreeCardNotificationsMutedBadge({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  const muted = useAppStore((s) => s.notificationsMutedByWorktree?.[worktreeId] === true)
  if (!muted) {
    return null
  }
  const label = translate(
    'auto.components.sidebar.WorktreeCard.notificationsMuted',
    'Desktop alerts and phone pushes muted'
  )
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground/70"
    >
      <BellOff className="size-3" aria-hidden="true" />
    </span>
  )
}
