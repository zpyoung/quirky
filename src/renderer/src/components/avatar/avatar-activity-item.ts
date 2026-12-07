import { useMemo } from 'react'
import { Bot } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { ActivityBarItem } from '../right-sidebar/activity-bar-buttons'
import { useAvatarState } from './use-avatar-state'

const NO_ITEMS: ActivityBarItem[] = []

/**
 * The Avatar activity item, first in the rail and badged with what needs you. Present only while
 * this machine's host runs an avatar; an array so an absent item leaves no hole in the rail.
 */
export function useAvatarActivityItems(): ActivityBarItem[] {
  const { available, state } = useAvatarState()
  const needsYou = state?.needsYou ?? 0
  return useMemo(
    () =>
      available
        ? [
            {
              id: 'avatar' as const,
              icon: Bot,
              title: translate('components.avatar.header.name', 'Avatar'),
              shortcut: '',
              badgeCount: needsYou
            }
          ]
        : NO_ITEMS,
    [available, needsYou]
  )
}
