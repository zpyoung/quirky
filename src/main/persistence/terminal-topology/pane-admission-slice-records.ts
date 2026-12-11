import { workspaceKeys } from '../../../shared/workspace-layout/workspace-layout-load'
import { stableJson } from '../../../shared/workspace-layout/workspace-layout-load-report'
import { patchStoredSession } from '../../../shared/workspace-layout/workspace-layout-record-patch'
import { isStoredRecord as isRecord } from '../../../shared/workspace-layout/stored-record-fields'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'

type Scope =
  | 'workspace'
  | 'selection'
  | 'row'
  | 'pane'
  | 'closed-tab'
  | 'global'
  | 'partition-selection'
  | 'untouched'
const SCOPE = {
  activeRepoId: 'global',
  activeWorkspaceKey: 'global',
  activeWorkspaceExecutionHostId: 'global',
  activeWorktreeId: 'global',
  activeTabId: 'partition-selection',
  tabsByWorktree: 'workspace',
  terminalLayoutsByTabId: 'row',
  localOnlyScrollbackByTabId: 'untouched',
  activeWorktreeIdsOnShutdown: 'global',
  openFilesByWorktree: 'workspace',
  activeFileIdByWorktree: 'workspace',
  markdownFrontmatterVisible: 'global',
  browserTabsByWorktree: 'workspace',
  browserPagesByWorkspace: 'untouched',
  activeBrowserTabIdByWorktree: 'workspace',
  clientHostedBrowserPagesByWorktree: 'workspace',
  clientHostedBrowserCloseIntentsByEnvironment: 'untouched',
  pairedTerminalTabCloseIntentsByEnvironment: 'untouched',
  activeTabTypeByWorktree: 'workspace',
  browserUrlHistory: 'untouched',
  workspaceDocHistory: 'untouched',
  activeTabIdByWorktree: 'selection',
  unifiedTabs: 'workspace',
  tabGroups: 'workspace',
  tabGroupLayouts: 'workspace',
  activeGroupIdByWorktree: 'workspace',
  activeConnectionIdsAtShutdown: 'global',
  remoteSessionIdsByTabId: 'row',
  lastVisitedAtByWorktreeId: 'workspace',
  defaultTerminalTabsAppliedByWorktreeId: 'workspace',
  sleepingAgentSessionsByPaneKey: 'pane',
  terminalPtyIncarnationsByPaneKey: 'pane',
  terminalTopologyRevisionByRepoId: 'global',
  terminalSurfaceTombstonesByPaneKey: 'global',
  closedTerminalTabTombstonesByTabId: 'closed-tab'
} as const satisfies Record<keyof WorkspaceSessionState, Scope>

type Json = Record<string, unknown>

export function slicePaneAdmissionRecords(
  session: WorkspaceSessionState,
  scope: {
    keys: ReadonlySet<string>
    rows: ReadonlySet<string>
    panes: ReadonlySet<string>
    worktrees: ReadonlySet<string>
  }
): WorkspaceSessionState {
  const fields: Json = session
  const slice: Json = {}
  for (const [field, kind] of Object.entries(SCOPE)) {
    const source = fields[field]
    if (kind === 'untouched' || source === undefined) {
      continue
    }
    if (kind === 'global' || kind === 'partition-selection' || !isRecord(source)) {
      slice[field] = source
      continue
    }
    const map: Json = Object.create(null)
    if (kind === 'selection') {
      for (const [key, value] of Object.entries(source)) {
        if (scope.keys.has(key) || (typeof value === 'string' && scope.rows.has(value))) {
          map[key] = value
        }
      }
    } else if (kind === 'closed-tab') {
      for (const [key, record] of Object.entries(
        session.closedTerminalTabTombstonesByTabId ?? {}
      )) {
        if (scope.worktrees.has(record.worktreeId)) {
          map[key] = record
        }
      }
    } else {
      const keys = kind === 'workspace' ? scope.keys : kind === 'row' ? scope.rows : scope.panes
      for (const key of keys) {
        if (Object.hasOwn(source, key)) {
          map[key] = source[key]
        }
      }
    }
    slice[field] = map
  }
  // SAFETY: only optional fields and map entries were omitted; each retained value comes from the typed session.
  return slice as unknown as WorkspaceSessionState
}

export function patchPaneAdmissionSlice(
  session: WorkspaceSessionState,
  before: WorkspaceSessionState,
  after: WorkspaceSessionState
): WorkspaceSessionState {
  const left: Json = { ...before }
  const right: Json = { ...after }
  const removedMaps: string[] = []
  for (const [field, kind] of Object.entries(SCOPE)) {
    if (kind === 'global' || kind === 'partition-selection' || kind === 'untouched') {
      continue
    }
    if (left[field] === undefined && isRecord(right[field])) {
      left[field] = {}
    } else if (isRecord(left[field]) && right[field] === undefined) {
      right[field] = {}
      removedMaps.push(field)
    }
  }
  // SAFETY: absent scoped maps are replaced by empty maps; all other fields are the original typed copies.
  const patched = patchStoredSession(
    session,
    left as unknown as WorkspaceSessionState,
    right as unknown as WorkspaceSessionState,
    [...new Set([...workspaceKeys(before), ...workspaceKeys(after)])]
  )
  let next: Json | undefined
  const fields: Json = patched
  for (const field of removedMaps) {
    const map = fields[field]
    if (isRecord(map) && Object.keys(map).length === 0) {
      next ??= { ...fields }
      delete next[field]
    }
  }
  // SAFETY: removedMaps contains only optional maps the serializer omitted.
  return next ? (next as unknown as WorkspaceSessionState) : patched
}

/** Rewrites the window-owned slice, without claiming rows or pane records the Loader never read. */
export function rewritePaneAdmissionSlice(
  session: WorkspaceSessionState,
  slice: WorkspaceSessionState,
  after: WorkspaceSessionState
): WorkspaceSessionState {
  const keys = new Set([...workspaceKeys(slice), ...workspaceKeys(after)])
  const stored: Json = session
  const loaded: Json = slice
  const saved: Json = after
  let next: Json | undefined
  for (const [field, kind] of Object.entries(SCOPE)) {
    if (kind === 'untouched' || kind === 'global') {
      continue
    }
    if (kind === 'partition-selection') {
      const current = stored[field]
      if (
        typeof current === 'string' &&
        current !== saved[field] &&
        Object.values(slice.tabsByWorktree).some((rows) => rows.some((row) => row.id === current))
      ) {
        next ??= { ...stored }
        next[field] = saved[field]
      }
      continue
    }
    const storedMap = stored[field]
    const savedMap = saved[field]
    const loadedMap = loaded[field]
    const restore = isRecord(savedMap) ? savedMap : {}
    const previous = isRecord(storedMap) ? storedMap : {}
    const touched = new Set([
      ...(kind === 'workspace' || kind === 'selection' ? keys : []),
      ...Object.keys(isRecord(loadedMap) ? loadedMap : {}),
      ...Object.keys(restore)
    ])
    let map: Json | undefined
    for (const key of touched) {
      const value = Object.hasOwn(restore, key) ? restore[key] : undefined
      const current = Object.hasOwn(previous, key) ? previous[key] : undefined
      if (value === current || stableJson(value) === stableJson(current)) {
        continue
      }
      if (!map) {
        const copy: Json = Object.create(null)
        map = Object.assign(copy, previous)
      }
      if (value === undefined) {
        delete map[key]
      } else {
        map[key] = value
      }
    }
    if (map) {
      next ??= { ...stored }
      if (!isRecord(savedMap) && Object.keys(map).length === 0) {
        delete next[field]
      } else {
        next[field] = map
      }
    }
  }
  // SAFETY: each rewritten map entry belongs to this field's loaded subset or the serializer's result.
  return next ? (next as unknown as WorkspaceSessionState) : session
}
