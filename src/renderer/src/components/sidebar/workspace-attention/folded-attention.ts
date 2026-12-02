import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getAllWorktreesFromState } from '@/store/selectors'
import { getDivertedWorktreeProjectGroupId } from '../../../../../shared/fork-worktree-groups/worktree-loose-group-membership'
import type { NeedsYouEntry } from '../../../../../shared/workspace-view/needs-you'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspace-worktree'
import type { Worktree } from '../../../../../shared/worktree/types'
import { getWorkspaceDeleteLineage } from '../workspace-delete-lineage'
import type { AttentionTone } from './attention-tone'
import { needsYouKeyOf, selectNeedsYouSet } from './needs-you'

export type FoldedAttention = { count: number; tone: AttentionTone | null }

const NO_ATTENTION: FoldedAttention = { count: 0, tone: null }

/** Amber while a hidden worktree needs you, red once one of them has a failed agent. */
export function summarizeFoldedAttention(
  hiddenKeys: Iterable<string>,
  needsYou: ReadonlyMap<string, NeedsYouEntry>
): FoldedAttention {
  let count = 0
  let errored = false
  for (const key of hiddenKeys) {
    const entry = needsYou.get(key)
    if (entry) {
      count += 1
      errored ||= entry.errored
    }
  }
  return count === 0 ? NO_ATTENTION : { count, tone: errored ? 'red' : 'amber' }
}

// The selectors return a string so a store subscription compares by value, not by object identity.
function encode(attention: FoldedAttention): string {
  return attention.tone ? `${attention.tone}:${attention.count}` : ''
}

function decode(encoded: string): FoldedAttention {
  if (!encoded) {
    return NO_ATTENTION
  }
  const [tone, count] = encoded.split(':')
  return { count: Number(count), tone: tone === 'red' ? 'red' : 'amber' }
}

function selectChildrenAttention(state: AppState, parent: Worktree): string {
  const descendants = getWorkspaceDeleteLineage(
    parent,
    getAllWorktreesFromState(state),
    state.worktreeLineageById
  ).descendants
  return encode(summarizeFoldedAttention(descendants.map(needsYouKeyOf), selectNeedsYouSet(state)))
}

/** The attention hidden behind a collapsed "N children" chip; none while the children show. */
export function useFoldedChildrenAttention(parent: Worktree, collapsed: boolean): FoldedAttention {
  const encoded = useAppStore((state) => (collapsed ? selectChildrenAttention(state, parent) : ''))
  return useMemo(() => decode(encoded), [encoded])
}

function projectGroupSubtreeIds(state: AppState, groupId: string): Set<string> {
  const ids = new Set([groupId])
  let grew = true
  while (grew) {
    grew = false
    for (const group of state.projectGroups) {
      if (group.parentGroupId && ids.has(group.parentGroupId) && !ids.has(group.id)) {
        ids.add(group.id)
        grew = true
      }
    }
  }
  return ids
}

function selectProjectGroupAttention(state: AppState, groupId: string): string {
  const groupIds = projectGroupSubtreeIds(state, groupId)
  const groupsById = new Map(state.projectGroups.map((group) => [group.id, group]))
  const repoGroupById = new Map(state.repos.map((repo) => [repo.id, repo.projectGroupId ?? null]))
  const hidden: string[] = []
  for (const worktree of getAllWorktreesFromState(state)) {
    const memberOf =
      getDivertedWorktreeProjectGroupId(worktree, groupsById) ??
      repoGroupById.get(worktree.repoId) ??
      null
    if (memberOf && groupIds.has(memberOf)) {
      hidden.push(needsYouKeyOf(worktree))
    }
  }
  for (const folder of state.folderWorkspaces ?? []) {
    if (groupIds.has(folder.projectGroupId)) {
      hidden.push(needsYouKeyOf(folderWorkspaceToWorktree(folder)))
    }
  }
  return encode(summarizeFoldedAttention(hidden, selectNeedsYouSet(state)))
}

/** The attention inside a collapsed project group header; none while the group is open. */
export function useCollapsedProjectGroupAttention(
  groupId: string | undefined,
  collapsed: boolean
): FoldedAttention {
  const encoded = useAppStore((state) =>
    collapsed && groupId ? selectProjectGroupAttention(state, groupId) : ''
  )
  return useMemo(() => decode(encoded), [encoded])
}
