import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { ForkFilterChromeState } from '../fork-workspace-activity-window/workspace-filter-chrome'
import type { WorkspaceReviewFilterContext } from './workspace-review-filter'
import { getWorkspaceReviewFilterContext } from './workspace-review-filter-context'

export { getWorkspaceReviewFilterContext } from './workspace-review-filter-context'

type ReviewFlagSource = Pick<
  ForkFilterChromeState,
  'hideCompletedReviewWorkspaces' | 'hidePassingCheckWorkspaces'
>

function reviewContextWithFlags(
  state: AppState,
  source: ReviewFlagSource
): WorkspaceReviewFilterContext {
  const hideCompletedReviewWorkspaces = source.hideCompletedReviewWorkspaces === true
  const hidePassingCheckWorkspaces = source.hidePassingCheckWorkspaces === true
  const active = hideCompletedReviewWorkspaces || hidePassingCheckWorkspaces
  return {
    hideCompletedReviewWorkspaces,
    hidePassingCheckWorkspaces,
    prCache: active ? state.prCache : null,
    hostedReviewCache: active ? state.hostedReviewCache : null
  }
}

/** The review flags come from `source` when given (a view's), otherwise from the store; caches always do. */
export function useWorkspaceReviewFilter(source?: ReviewFlagSource): WorkspaceReviewFilterContext {
  return useAppStore(
    useShallow((state) =>
      source ? reviewContextWithFlags(state, source) : getWorkspaceReviewFilterContext(state)
    )
  )
}
