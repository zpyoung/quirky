import React, { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { NeedsYouReason } from '../../../../../shared/workspace-view/needs-you'
import { BUILTIN_NEEDS_YOU_VIEW_ID } from '../../../../../shared/workspace-view/workspace-view-ui'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useWorkspaceViewWindowStore } from '../workspace-views/workspace-view-window-store'
import { NeedsYouReasonBadges } from './NeedsYouReasonBadges'
import { needsYouKeyOf, selectNeedsYouSet } from './needs-you'

/** The `reasonBadges` a card gets: set only in the Needs you view, undefined everywhere else. */
export function useNeedsYouReasonBadges(
  worktree: Pick<Worktree, 'id' | 'hostId'>
): React.ReactNode {
  const inNeedsYouView = useWorkspaceViewWindowStore(
    (state) => state.activeViewId === BUILTIN_NEEDS_YOU_VIEW_ID
  )
  const key = needsYouKeyOf(worktree)
  const reasonList = useAppStore((state) =>
    inNeedsYouView ? (selectNeedsYouSet(state).get(key)?.reasons.join(',') ?? '') : ''
  )
  return useMemo(
    () =>
      reasonList ? (
        <NeedsYouReasonBadges reasons={reasonList.split(',').filter(isNeedsYouReason)} />
      ) : undefined,
    [reasonList]
  )
}

function isNeedsYouReason(value: string): value is NeedsYouReason {
  return value === 'waiting' || value === 'unread' || value === 'checks-failing'
}
