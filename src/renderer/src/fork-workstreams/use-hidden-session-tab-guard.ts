import { useEffect } from 'react'
import type { Tab, TabGroup } from '../../../shared/tab-types'
import { useAppStore } from '@/store'
import {
  resolveHiddenActiveTabReplacementId,
  selectWorkstreamSessionIds
} from './workstream-session-tabs'

const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_TABS: readonly Tab[] = []

/**
 * Keeps a tab group from resting on a workstream orchestrator or liaison chat, which the dashboard
 * owns. When the group's active tab is one of them, the group's nearest visible tab takes over;
 * with none left the group stays as it is and shows its empty state.
 */
export function useHiddenSessionTabGuard({
  groupId,
  worktreeId
}: {
  groupId: string
  worktreeId: string
}): void {
  const replacementTabId = useAppStore((state) => {
    const group = (state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS).find(
      (candidate) => candidate.id === groupId
    )
    if (!group?.activeTabId) {
      return null
    }
    const workstreamSessionIds = selectWorkstreamSessionIds(state)
    if (workstreamSessionIds.size === 0) {
      return null
    }
    const groupTabs = (state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_TABS).filter(
      (tab) => tab.groupId === groupId
    )
    return resolveHiddenActiveTabReplacementId({
      tabOrder: group.tabOrder,
      tabById: new Map(groupTabs.map((tab) => [tab.id, tab] as const)),
      activeTabId: group.activeTabId,
      workstreamSessionIds
    })
  })

  useEffect(() => {
    if (replacementTabId === null) {
      return
    }
    const state = useAppStore.getState()
    const focusedGroupId = state.activeGroupIdByWorktree[worktreeId]
    state.activateTab(replacementTabId, { worktreeId, recordFocus: false })
    // activating a tab also focuses its group, which a background group must not take
    if (focusedGroupId && focusedGroupId !== groupId) {
      useAppStore.getState().focusGroup(worktreeId, focusedGroupId)
    }
  }, [groupId, replacementTabId, worktreeId])
}
