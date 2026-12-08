import type { AppState } from '@/store/types'
import { getIndexedRepoMap, getIndexedWorktreeMap } from '@/store/worktree-repo-index'
import { isFolderRepo } from '../../../shared/repo-kind'

type ActiveView = AppState['activeView']

const RIGHT_SIDEBAR_SUPPRESSED_VIEWS = new Set<ActiveView>([
  'settings',
  'tasks',
  'automations',
  'space',
  'skills',
  'mobile'
])

export function canShowRightSidebarForView(activeView: ActiveView): boolean {
  return !RIGHT_SIDEBAR_SUPPRESSED_VIEWS.has(activeView)
}

/** The avatar's and Needs you's tabs are allowed beside every view but the phone one, including views that hide the sidebar. */
export function canShowAlwaysOnSidebarForView(activeView: ActiveView): boolean {
  return activeView !== 'mobile'
}

/** Whether the right sidebar shows beside this view: always where it is allowed, else only on an always-on tab (avatar, Needs you). */
export function canShowRightSidebar(
  activeView: ActiveView,
  alwaysOnTab: { selected: boolean; available: boolean }
): boolean {
  return (
    canShowRightSidebarForView(activeView) ||
    (alwaysOnTab.selected && alwaysOnTab.available && canShowAlwaysOnSidebarForView(activeView))
  )
}

export function rightSidebarShowsPullRequestData(
  state: Pick<
    AppState,
    | 'activeView'
    | 'activeWorktreeId'
    | 'repos'
    | 'rightSidebarOpen'
    | 'rightSidebarTab'
    | 'worktreesByRepo'
  >
): boolean {
  if (
    !canShowRightSidebarForView(state.activeView) ||
    !state.rightSidebarOpen ||
    (state.rightSidebarTab !== 'checks' && state.rightSidebarTab !== 'source-control')
  ) {
    return false
  }

  const activeWorktree = state.activeWorktreeId
    ? getIndexedWorktreeMap(state.worktreesByRepo).get(state.activeWorktreeId)
    : undefined
  const activeRepo = activeWorktree
    ? getIndexedRepoMap(state.repos).get(activeWorktree.repoId)
    : null
  if (!activeRepo || isFolderRepo(activeRepo)) {
    return false
  }

  return true
}
