import type { ExecutionHostId } from '../execution-host'
import type { HostSectionRow } from './host-section-rows'
import type { Row } from './row-types'
import { PINNED_GROUP_KEY, isViewSectionKey } from './group-keys'

export function isHostLaneSectionKey(key: string): boolean {
  return (
    key === PINNED_GROUP_KEY ||
    isViewSectionKey(key) ||
    key === 'all' ||
    key.startsWith('pr:') ||
    key.startsWith('workspace-status:')
  )
}

export function getHostSectionCollapseKey(key: string, hostId: ExecutionHostId): string {
  return hostId === 'local' || !isHostLaneSectionKey(key) ? key : `${key}:host:${hostId}`
}

function isProjectGroupHeaderKey(key: string): boolean {
  return key.startsWith('project-group:')
}

export function deferHostSectionCollapse(
  collapsedGroups: Set<string>,
  deferProjectGroups: boolean
): Set<string> {
  const isDeferred = (key: string): boolean =>
    isHostLaneSectionKey(key) || (deferProjectGroups && isProjectGroupHeaderKey(key))
  let kept: Set<string> | undefined
  for (const key of collapsedGroups) {
    if (isDeferred(key)) {
      kept ??= new Set(collapsedGroups)
      kept.delete(key)
    }
  }
  return kept ?? collapsedGroups
}

function findGroupsUnderCollapsedAncestor(
  plannedRows: readonly Row[],
  collapsedGroups: ReadonlySet<string>
): ReadonlySet<string> | undefined {
  if (![...collapsedGroups].some(isProjectGroupHeaderKey)) {
    return undefined
  }
  const hidden = new Set<string>()
  const collapsedParents = new Set<string>()
  for (const row of plannedRows) {
    if (row.type !== 'header' || !row.projectGroup || !('parentGroupId' in row.projectGroup)) {
      continue
    }
    const { id, parentGroupId } = row.projectGroup
    const underCollapsed = parentGroupId !== null && collapsedParents.has(parentGroupId)
    if (underCollapsed) {
      hidden.add(row.key)
    }
    if (underCollapsed || collapsedGroups.has(row.key)) {
      collapsedParents.add(id)
    }
  }
  return hidden
}

export function scopeHostSectionCollapse(args: {
  rows: readonly HostSectionRow[]
  plannedRows: readonly Row[]
  collapsedGroups: ReadonlySet<string>
}): HostSectionRow[] {
  const hiddenGroupKeys = findGroupsUnderCollapsedAncestor(args.plannedRows, args.collapsedGroups)
  let collapsedGroupDepth: number | null = null
  let sectionCollapsed = false
  return args.rows.flatMap((row): HostSectionRow[] => {
    if (row.type === 'host-header') {
      sectionCollapsed = false
      collapsedGroupDepth = null
    }
    if (row.type === 'header') {
      const depth = row.projectGroupDepth ?? 0
      if (isProjectGroupHeaderKey(row.key)) {
        if (hiddenGroupKeys?.has(row.key)) {
          return []
        }
        sectionCollapsed = false
        collapsedGroupDepth = args.collapsedGroups.has(row.key) ? depth : null
        return [row]
      }
      if (collapsedGroupDepth !== null && depth > collapsedGroupDepth) {
        return []
      }
      collapsedGroupDepth = null
      sectionCollapsed = false
      if (!isHostLaneSectionKey(row.key)) {
        return [row]
      }
      const hostId =
        row.hostId ??
        (row.hostWorktreeCounts?.size === 1
          ? row.hostWorktreeCounts.keys().next().value
          : undefined)
      const collapseKey = hostId ? getHostSectionCollapseKey(row.key, hostId) : row.key
      sectionCollapsed = args.collapsedGroups.has(collapseKey)
      return [{ ...row, collapseKey }]
    }
    return sectionCollapsed || collapsedGroupDepth !== null ? [] : [row]
  })
}
