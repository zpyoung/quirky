import type { ExecutionHostId } from '../../../shared/execution-host'
import type { TabGroupLayoutNode } from '../../../shared/tab-types'
import type { TerminalPaneLayoutNode } from '../../../shared/terminal-tab-types'
import { leafIdsOf } from '../../../shared/workspace-layout/workspace-layout-command-steps'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../shared/workspace-layout/workspace-layout-load'
import type { LoadedWorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-load-types'
import { resolveWorktreeId } from '../../../shared/workspace-layout/workspace-layout-load-records'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/workspace-layout-minted-ids'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import { slicePaneAdmissionRecords } from './pane-admission-slice-records'

const MAX_LINKED_WORKSPACES = 64

type PaneAdmissionIds = {
  workspace: string
  tabId: string
  leaves: readonly string[]
  groups?: readonly string[]
}

function groupRefs(node: TabGroupLayoutNode | undefined, refs: Set<string>): void {
  if (!node) {
    return
  }
  if (node.type === 'leaf') {
    refs.add(`group:${node.groupId}`)
  } else {
    groupRefs(node.first, refs)
    groupRefs(node.second, refs)
  }
}

function paneRefs(
  node: TerminalPaneLayoutNode,
  refs: Set<string>,
  keys: Set<string>,
  tabId: string
): void {
  if (node.type === 'leaf') {
    refs.add(`leaf:${node.leafId}`)
    keys.add(`${tabId}:${node.leafId}`)
  } else {
    paneRefs(node.first, refs, keys, tabId)
    paneRefs(node.second, refs, keys, tabId)
  }
}

function workspaceRefs(session: WorkspaceSessionState, key: string) {
  const worktree = resolveWorktreeId({ session, key })
  const refs = new Set([`worktree:${worktree}`])
  const rows = new Set<string>()
  const panes = new Set<string>()
  for (const row of session.tabsByWorktree?.[key] ?? []) {
    const layout = session.terminalLayoutsByTabId?.[row.id]
    if (!layout?.root) {
      // Legacy rows can mint identities from records outside this workspace.
      return null
    }
    rows.add(row.id)
    refs.add(`tab:${row.id}`)
    if (row.ptyId) {
      refs.add(`pty:${row.ptyId}`)
    }
    paneRefs(layout.root, refs, panes, row.id)
    for (const ptyId of Object.values(layout.ptyIdsByLeafId ?? {})) {
      if (ptyId) {
        refs.add(`pty:${ptyId}`)
      }
    }
  }
  for (const tab of session.unifiedTabs?.[key] ?? []) {
    refs.add(`tab:${tab.id}`)
    refs.add(`tab:${tab.entityId}`)
  }
  for (const tab of session.browserTabsByWorktree?.[key] ?? []) {
    refs.add(`tab:${tab.id}`)
  }
  for (const group of session.tabGroups?.[key] ?? []) {
    refs.add(`group:${group.id}`)
  }
  groupRefs(session.tabGroupLayouts?.[key], refs)
  return { refs, rows, panes, worktree }
}

/** Falls back to a whole load when legacy state cannot prove the borrowed records are disjoint. */
export function loadPaneAdmissionSlice(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  ids: PaneAdmissionIds
): { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null {
  if (Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length !== 0) {
    return null
  }
  const order = workspaceKeys(session)
  const records = new Map<string, NonNullable<ReturnType<typeof workspaceRefs>>>()
  const byRef = new Map<string, string[]>()
  for (const key of order) {
    const record = workspaceRefs(session, key)
    if (!record) {
      return null
    }
    records.set(key, record)
    for (const ref of record.refs) {
      const linked = byRef.get(ref)
      if (linked) {
        linked.push(key)
      } else {
        byRef.set(ref, [key])
      }
    }
  }
  const keys = new Set([ids.workspace])
  const queue = [
    `tab:${ids.tabId}`,
    `worktree:${ids.workspace}`,
    ...ids.leaves.map((leaf) => `leaf:${leaf}`),
    ...(ids.groups?.map((group) => `group:${group}`) ?? []),
    ...(records.get(ids.workspace)?.refs ?? [])
  ]
  const closed = session.closedTerminalTabTombstonesByTabId?.[ids.tabId]
  if (closed) {
    queue.push(`worktree:${closed.worktreeId}`)
  }
  const seen = new Set<string>()
  for (let ref = queue.pop(); ref !== undefined; ref = queue.pop()) {
    if (seen.has(ref)) {
      continue
    }
    seen.add(ref)
    for (const key of byRef.get(ref) ?? []) {
      if (!keys.has(key)) {
        if (keys.size >= MAX_LINKED_WORKSPACES) {
          return null
        }
        keys.add(key)
        const linked = records.get(key)
        if (linked) {
          queue.push(...linked.refs)
        }
      }
    }
  }
  const scope = {
    keys: new Set(order.filter((key) => keys.has(key))),
    rows: new Set<string>(),
    panes: new Set<string>(),
    worktrees: new Set([ids.workspace])
  }
  if (closed) {
    scope.worktrees.add(closed.worktreeId)
  }
  for (const key of scope.keys) {
    const record = records.get(key)
    if (record) {
      record.rows.forEach((id) => scope.rows.add(id))
      record.panes.forEach((id) => scope.panes.add(id))
      scope.worktrees.add(record.worktree)
    }
  }
  if (session.terminalLayoutsByTabId?.[ids.tabId] && !scope.rows.has(ids.tabId)) {
    // Preserve the Loader's handling of a carried layout colliding with the requested tab id.
    return null
  }
  const slice = slicePaneAdmissionRecords(session, scope)
  const loaded = loadWorkspaceLayoutWithoutReport(hostId, slice, nameBasedLoadContext())
  for (const [key, workspace] of Object.entries(loaded.layout.workspaces)) {
    const collidesOutside = (ref: string): boolean =>
      byRef.get(ref)?.some((other) => !keys.has(other)) ?? false
    if (
      !scope.keys.has(key) ||
      collidesOutside(`worktree:${workspace.worktreeId}`) ||
      workspace.groups.some((group) => collidesOutside(`group:${group.id}`)) ||
      workspace.tabs.some(
        (tab) =>
          collidesOutside(`tab:${tab.id}`) ||
          (tab.kind === 'terminal' &&
            leafIdsOf(tab).some((leaf) => collidesOutside(`leaf:${leaf}`)))
      )
    ) {
      return null
    }
  }
  return { loaded, slice }
}
