import type { Store } from './persistence'
import { composeWorktreeHostIdentity } from '../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey, worktreeWorkspaceKey } from '../shared/workspace-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../shared/execution-host'
import type { RuntimeWorktreePsSummary } from '../shared/runtime-worktree-contracts'

export function summaryHostId(summary: RuntimeWorktreePsSummary): ExecutionHostId {
  return normalizeExecutionHostId(summary.hostId) ?? LOCAL_EXECUTION_HOST_ID
}

/** A same-id row on another host is a different checkout. */
export function summaryIdentity(summary: RuntimeWorktreePsSummary): string {
  return composeWorktreeHostIdentity(summaryHostId(summary), summary.worktreeId)
}

/** Each listed worktree's folder siblings by host identity: attached worktrees and their lineage children on any host. */
export function folderSiblingsByWorktree(
  store: Pick<Store, 'getAllWorkspaceLineage' | 'getAllWorktreeLineage'>,
  summaries: readonly RuntimeWorktreePsSummary[]
): (summary: RuntimeWorktreePsSummary) => string[] {
  const folderEdges = store.getAllWorkspaceLineage?.() ?? {}
  const parentEdges = store.getAllWorktreeLineage?.() ?? {}
  const rows = summaries.filter((summary) => summary.workspaceKind !== 'folder-workspace')
  const byIdentity = new Map(rows.map((row) => [summaryIdentity(row), row]))
  const folderOf = (hostId: ExecutionHostId | undefined, worktreeId: string): string | null => {
    const seen = new Set<string>()
    for (let id: string | null = worktreeId; id !== null && !seen.has(id);) {
      seen.add(id)
      const row = byIdentity.get(composeWorktreeHostIdentity(hostId, id))
      if (row?.isArchived) {
        return null
      }
      const folderKey = folderEdges[worktreeWorkspaceKey(id)]?.parentWorkspaceKey
      if (folderKey) {
        return folderKey
      }
      id = row ? row.parentWorktreeId : (parentEdges[id]?.parentWorktreeId ?? null)
    }
    return null
  }
  const folderByMember = new Map<RuntimeWorktreePsSummary, string>()
  const membersByFolder = new Map<string, string[]>()
  const join = (folderKey: string, identity: string): void => {
    const members = membersByFolder.get(folderKey) ?? []
    members.push(identity)
    membersByFolder.set(folderKey, members)
  }
  for (const row of rows) {
    // A row retired by removal is leaving; its children still list under the folder.
    const folderKey = row.removing === true ? null : folderOf(summaryHostId(row), row.worktreeId)
    if (folderKey) {
      folderByMember.set(row, folderKey)
      join(folderKey, summaryIdentity(row))
    }
  }
  // A recorded worktree no listed row stands for has no verdict here, so it holds its folder's group.
  const recorded = new Map<string, string | null | undefined>()
  for (const edge of Object.values(folderEdges)) {
    const child = parseWorkspaceKey(edge.childWorkspaceKey)
    if (child?.type === 'worktree') {
      recorded.set(child.worktreeId, edge.childInstanceId)
    }
  }
  for (const [worktreeId, lineage] of Object.entries(parentEdges)) {
    if (!recorded.has(worktreeId)) {
      recorded.set(worktreeId, lineage.worktreeInstanceId)
    }
  }
  const rowsById = new Map<string, RuntimeWorktreePsSummary[]>()
  for (const row of rows) {
    const list = rowsById.get(row.worktreeId) ?? []
    list.push(row)
    rowsById.set(row.worktreeId, list)
  }
  for (const [worktreeId, instanceId] of recorded) {
    const listed = rowsById
      .get(worktreeId)
      ?.some(
        (row) => !instanceId || !row.worktreeInstanceId || row.worktreeInstanceId === instanceId
      )
    const folderKey = listed ? null : folderOf(undefined, worktreeId)
    if (folderKey && membersByFolder.has(folderKey)) {
      join(folderKey, composeWorktreeHostIdentity(undefined, worktreeId))
    }
  }
  return (summary) => {
    const folderKey = folderByMember.get(summary)
    const self = summaryIdentity(summary)
    return folderKey ? membersByFolder.get(folderKey)!.filter((id) => id !== self) : []
  }
}

/** The target, then this host's workspaces in its folder now. */
export function folderGroupOf(
  owned: readonly RuntimeWorktreePsSummary[],
  worktreeId: string,
  folderSiblingsOf: (summary: RuntimeWorktreePsSummary) => string[]
): RuntimeWorktreePsSummary[] {
  const target = owned.find((summary) => summary.worktreeId === worktreeId)
  if (!target) {
    return []
  }
  const siblings = new Set(folderSiblingsOf(target))
  return [target, ...owned.filter((summary) => siblings.has(summaryIdentity(summary)))]
}
