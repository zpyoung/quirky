import { BellMinus, BellRing } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

/** Context-menu toggle for the per-workspace notification mute. */
export function WorktreeNotificationMuteMenuItem({
  worktreeId,
  disabled
}: {
  worktreeId: string
  disabled: boolean
}): React.JSX.Element {
  const muted = useAppStore((s) => s.notificationsMutedByWorktree?.[worktreeId] === true)
  const setNotificationsMutedForWorktree = useAppStore((s) => s.setNotificationsMutedForWorktree)
  return (
    <DropdownMenuItem
      onSelect={() => setNotificationsMutedForWorktree(worktreeId, !muted)}
      disabled={disabled}
    >
      {muted ? <BellRing className="size-3.5" /> : <BellMinus className="size-3.5" />}
      {muted
        ? translate(
            'auto.components.sidebar.WorktreeContextMenu.unmuteNotifications',
            'Unmute Desktop Alerts and Phone Pushes'
          )
        : translate(
            'auto.components.sidebar.WorktreeContextMenu.muteNotifications',
            'Mute Desktop Alerts and Phone Pushes'
          )}
    </DropdownMenuItem>
  )
}
