import { useMemo } from 'react'
import { Inbox } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { ActivityBarItem } from '../right-sidebar/activity-bar-buttons'
import { useNeedsYouCount } from './use-needs-you-view'

const NO_ITEMS: ActivityBarItem[] = []

/** Whether this window knows any host's list, which is when the tab has something to show. */
export function useNeedsYouAvailable(): boolean {
  return useAppStore((state) => Object.keys(state.needsYouHosts).length > 0)
}

/**
 * The Needs you activity item, badged with what is waiting on you. Present once any host's list is
 * known; an array so an absent item leaves no hole in the rail.
 */
export function useNeedsYouActivityItems(): ActivityBarItem[] {
  const available = useNeedsYouAvailable()
  const count = useNeedsYouCount()
  return useMemo(
    () =>
      available
        ? [
            {
              id: 'needs-you' as const,
              icon: Inbox,
              title: translate('components.needsYou.title', 'Needs you'),
              shortcut: '',
              badgeCount: count
            }
          ]
        : NO_ITEMS,
    [available, count]
  )
}
