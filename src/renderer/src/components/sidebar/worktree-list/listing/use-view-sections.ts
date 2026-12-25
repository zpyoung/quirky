import { useEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../../shared/execution-host'
import { workspaceActivityWindowDays } from '../../../../../../shared/fork-workspace-activity-window/workspace-activity-recency'
import type { WorkspaceViewActivityFilters } from '../../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project-group-types'
import type { Repo } from '../../../../../../shared/repo-types'
import type { SidebarViewSection } from '../../../../../../shared/sidebar-list/view-section-rows'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '../../../../../../shared/workspace-creator-visibility'
import {
  resolveWorkspaceViewSections,
  type ResolvedViewSection
} from '../../../../../../shared/workspace-view/workspace-view-sections'
import type {
  SavedWorkspaceView,
  WorkspaceViewSection
} from '../../../../../../shared/workspace-view/workspace-view-ui'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useWorkspaceActivityFilter } from '../../fork-workspace-activity-window/use-workspace-activity-filter'
import { useWorkspaceReviewFilter } from '../../fork-workspace-review-filters/use-workspace-review-filter'
import { computeViewSections } from '../../view-section-membership'
import { useInheritedTagIndex } from '../../worktree-tags/use-inherited-tag-index'
import { useMergedTagCatalog, useTagCatalogLoaded } from '../../worktree-tags/tag-catalog-store'
import { useSleepingSweepInputs } from './use-sleeping-sweep-inputs'

const NO_SECTIONS: readonly WorkspaceViewSection[] = []
const NO_SAVED_VIEWS: readonly SavedWorkspaceView[] = []
const NO_RESOLVED_SECTIONS: readonly ResolvedViewSection[] = []
const NO_VIEW_SECTIONS: readonly SidebarViewSection[] = []

function isTimeBased({
  activityWindow,
  activityCustomDays
}: WorkspaceViewActivityFilters): boolean {
  return workspaceActivityWindowDays(activityWindow, activityCustomDays) !== null
}

function sameMembers(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((identity) => right.has(identity))
}

/** Keeps the previous array while no section changed, so an activity tick never re-plans the list. */
export function reuseViewSections(
  previous: readonly SidebarViewSection[],
  next: readonly SidebarViewSection[]
): readonly SidebarViewSection[] {
  const unchanged =
    previous.length === next.length &&
    next.every((section, index) => {
      const before = previous[index]
      return (
        before.viewId === section.viewId &&
        before.label === section.label &&
        before.problem === section.problem &&
        sameMembers(before.memberIdentities, section.memberIdentities)
      )
    })
  return unchanged ? previous : next
}

/**
 * The saved views All lists as sections, with the workspaces their filters match now. Every input
 * is live store state, so a tag edit or a host coming back changes membership on its own.
 */
export function useSidebarViewSections(args: {
  /** False off All: a saved view and Needs you show their own list with no sections. */
  enabled: boolean
  worktrees: readonly Worktree[]
  repoMap: Map<string, Repo>
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  defaultHostId: ExecutionHostId
}): readonly SidebarViewSection[] {
  const { enabled, worktrees, repoMap, folderWorkspaces, projectGroups, defaultHostId } = args
  const sections = useAppStore((s) => s.workspaceViewSections ?? NO_SECTIONS)
  const savedViews = useAppStore((s) => s.savedWorkspaceViews ?? NO_SAVED_VIEWS)
  const catalog = useMergedTagCatalog()
  const tagCatalogLoaded = useTagCatalogLoaded()
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const runtimeStatusByEnvironmentId = useAppStore((s) => s.runtimeStatusByEnvironmentId)
  // Why: the catalog drops a paired host that is away, and its tags are not deleted.
  const everyHostAnswers = runtimeEnvironments.every(
    ({ id }) => runtimeStatusByEnvironmentId.get(id)?.status != null
  )
  const resolved = useMemo(
    () =>
      enabled && sections.length > 0
        ? resolveWorkspaceViewSections({
            sections,
            savedViews,
            knownTagKeys: new Set(catalog.map((tag) => tag.key)),
            tagCatalogLoaded: tagCatalogLoaded && everyHostAnswers
          })
        : NO_RESOLVED_SECTIONS,
    [catalog, enabled, everyHostAnswers, savedViews, sections, tagCatalogLoaded]
  )

  const workspaceTags = useInheritedTagIndex()
  const activityFilters = resolved.flatMap((section) => section.activityFilters ?? [])
  const timeBased = activityFilters.find(isTimeBased)
  const activityInputs = useWorkspaceActivityFilter({
    workspaceActivityWindow: timeBased?.activityWindow ?? 'all',
    workspaceActivityCustomDays: timeBased?.activityCustomDays
  })
  // Why dropped when unused: opening a workspace stamps these inputs, and nothing here reads them.
  const workspaceActivity = timeBased ? activityInputs : undefined
  const workspaceReview = useWorkspaceReviewFilter({
    hideCompletedReviewWorkspaces: activityFilters.some((f) => f.hideCompletedReviewWorkspaces),
    hidePassingCheckWorkspaces: activityFilters.some((f) => f.hidePassingCheckWorkspaces)
  })
  const sleepingSweepInputs = useSleepingSweepInputs({
    enabled: resolved.some((section) => section.filters?.hideSleepingWorkspaces === true)
  })
  const hidesOtherDevices = resolved.some(
    (section) => section.filters?.hideWorkspacesFromOtherDevices === true
  )
  const pairedDeviceIdsByEnvironment = useMemo(
    () =>
      hidesOtherDevices
        ? getPairedDeviceIdsByEnvironment(runtimeEnvironments, runtimeStatusByEnvironmentId)
        : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    [hidesOtherDevices, runtimeEnvironments, runtimeStatusByEnvironmentId]
  )

  const next = useMemo(
    () =>
      resolved.length === 0
        ? NO_VIEW_SECTIONS
        : computeViewSections(resolved, {
            ...sleepingSweepInputs,
            repoMap,
            defaultHostId,
            pairedDeviceIdsByEnvironment,
            workspaceTags,
            worktrees,
            folderWorkspaces,
            projectGroups,
            workspaceActivity,
            workspaceReview
          }),
    [
      defaultHostId,
      folderWorkspaces,
      pairedDeviceIdsByEnvironment,
      projectGroups,
      repoMap,
      resolved,
      sleepingSweepInputs,
      workspaceActivity,
      workspaceReview,
      workspaceTags,
      worktrees
    ]
  )
  const previousRef = useRef(next)
  const viewSections = reuseViewSections(previousRef.current, next)
  // Why effect: React can replay or discard a render, so a render-time write could leak one.
  useEffect(() => {
    previousRef.current = viewSections
  }, [viewSections])
  return viewSections
}
