import React from 'react'
import { ChevronDown } from 'lucide-react'
import { ProjectHeaderHostLabel, ProjectHeaderHostTooltip } from './ProjectHeaderHostLabel'
import { getProjectRepositoryHomepages, ProjectRepositoryButton } from './ProjectRepositoryButton'
import type { ProjectHeaderHostContext } from './project-header-host-context'
import type { VirtualItem } from '@tanstack/react-virtual'
import { cn } from '@/lib/utils'
import type { RepoSshGateResolver } from '@/hooks/use-repo-ssh-gate-resolver'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { RepoForkIndicator } from '@/components/repo/repo-fork-indicator'
import type { FolderWorkspacePathStatus } from '../../../../../../shared/folder-workspace-path-status'
import { isConfirmedStaleFolderPathStatus } from '../../../../../../shared/folder-workspace-path-status'
import type { ProjectGroup } from '../../../../../../shared/project-group-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host'
import { getProjectGroupHostId } from '@/store/slices/project-group-owner-routing'
import { refreshFolderProjectGroup } from './project-group-folder-refresh'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition
} from '../../../../../../shared/worktree/types'
import type {
  GroupHeaderRow,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/group-keys'
import { getWorkspaceStatusFromGroupKey } from '../../workspace-status'
import { getVirtualRowTransform } from '../viewport/virtual-rows'
import { getSidebarHeaderVisual } from './header-visuals'
import { resolveProjectGroupHeaderColor } from '../../project-header-color'
import { getRepoHeaderCreateState } from '../../repo-header-create-state'
import { ProjectHeaderActions } from '../../ProjectHeaderActions'
import {
  getProjectGroupHeaderPaddingLeft,
  WORKTREE_SECTION_HEADER_PADDING_LEFT
} from './indentation'
import { ViewSectionHeaderMenu, ViewSectionNote } from './ViewSectionHeader'
import { FolderPathStatusIndicator } from './FolderPathStatusIndicator'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'
import {
  ProjectGroupCreateWorkspaceButton,
  ProjectGroupHeaderMenu
} from './project-group-header-actions'
import {
  RepoHeaderCreateWorkspaceButton,
  RepoHeaderProjectActionsMenu,
  type RepoHeaderProjectActions
} from './repo-header-project-actions'
import {
  handleRepoHeaderCollapseAffordancePointerDown,
  shouldIgnoreRepoHeaderToggle
} from './header-event-guards'
import { ProjectHeaderTagChips } from '../../worktree-tags/HeaderTagChips'
import { WorktreeCardTagChips } from '../../worktree-tags/WorktreeCardTagChips'
import type { WorktreeGroupMembershipDragPreview } from '../../fork-worktree-groups/worktree-group-membership-drag-preview'
import type { WorktreeSidebarHeaderDrag } from '../drag/use-header-drag'
import { getWorktreeOptionId } from './option-dom'
import { CollapsedProjectGroupAttention } from '../../workspace-attention/FoldedAttentionCount'

export type SectionHeaderRowContext = {
  groupBy: WorktreeGroupBy
  activeWorktreeId?: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
  projectHeaderHostContexts?: ReadonlyMap<string, ProjectHeaderHostContext>
  collapsedGroups: Set<string>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  projectGroups: readonly ProjectGroup[]
  getRepoSshGate: RepoSshGateResolver
  highlightedRevealRowKey: string | null
  dragOverStatus: WorkspaceStatus | null
  pinDragOver: boolean
  worktreeGroupMembershipDragPreview: WorktreeGroupMembershipDragPreview
  headerDrag: WorktreeSidebarHeaderDrag
  getCachedFolderWorkspacePathStatus: (request: {
    scope: 'project-group'
    projectGroupId: string
  }) => FolderWorkspacePathStatus | null
  toggleGroupWithScrollAnchor: (groupKey: string) => void
  projectActions: RepoHeaderProjectActions
  onRenameProjectGroup: (groupId: string, currentName: string, hostId?: ExecutionHostId) => void
  onDeleteProjectGroup: (groupId: string, groupName: string, hostId?: ExecutionHostId) => void
  onCreateFolderWorkspace: (projectGroup: ProjectGroup) => void
  onWorkspaceStatusDragOver: (event: React.DragEvent, status: WorkspaceStatus) => void
  onWorkspaceStatusDragLeave: (event: React.DragEvent) => void
  onWorkspacePinDragOver: (event: React.DragEvent) => void
  onWorkspacePinDragLeave: (event: React.DragEvent) => void
  onWorkspaceStatusDrop: (event: React.DragEvent, status: WorkspaceStatus) => void
}

// The folder-scan project group whose parent path is gone can't create new workspaces.
function isFolderWorkspaceCreateDisabled(status: FolderWorkspacePathStatus | null): boolean {
  return (
    status?.exists === false &&
    (isConfirmedStaleFolderPathStatus(status) || status.reason === 'ambiguous-connection')
  )
}

export function renderWorktreeSectionHeaderRow(args: {
  ctx: SectionHeaderRowContext
  row: GroupHeaderRow
  vItem: VirtualItem
  isActiveStickyHeader: boolean
  hasStickyHost: boolean
  hasHeaderTopSpacing: boolean
  sectionSeparatorClass?: string | false
  measureVirtualRowElement: (element: HTMLDivElement | null) => void
}): React.JSX.Element {
  const { ctx, row, vItem, isActiveStickyHeader } = args
  const { headerDrag } = ctx
  const isRepoHeader = ctx.groupBy === 'repo' && row.repo !== undefined
  const isProjectGroupHeader = ctx.groupBy === 'repo' && row.projectGroup !== undefined
  const headerRepo = isRepoHeader ? row.repo : undefined
  const shortcutHomepages = headerRepo && getProjectRepositoryHomepages(headerRepo)
  const projectIdForHeader = headerRepo?.id
  const isCurrentProject = Boolean(
    headerRepo &&
    ctx.activeWorktreeId &&
    row.worktreeIds?.includes(ctx.activeWorktreeId) &&
    (ctx.activeWorkspaceExecutionHostId == null ||
      (row.hostId ?? getRepoExecutionHostId(headerRepo)) === ctx.activeWorkspaceExecutionHostId)
  )
  const projectGroupIdForHeader =
    isProjectGroupHeader && !row.repo && typeof row.projectGroup?.id === 'string'
      ? row.projectGroup.id
      : undefined
  // Why: rename/delete must route to the host that owns this row, not to whichever host has focus.
  const projectGroupHostIdForHeader =
    row.projectGroup && 'createdFrom' in row.projectGroup
      ? getProjectGroupHostId(row.projectGroup)
      : undefined
  const projectGroupForHeader =
    row.projectGroup && 'createdFrom' in row.projectGroup ? row.projectGroup : undefined
  const repoHeaderIndex =
    projectIdForHeader !== undefined
      ? headerDrag.repoHeaderIndexByRepoId.get(projectIdForHeader)
      : undefined
  const repoHeaderBucketKey =
    projectIdForHeader !== undefined
      ? headerDrag.repoHeaderBucketByRepoId.get(projectIdForHeader)
      : undefined
  const projectGroupHeaderIndex =
    projectGroupIdForHeader !== undefined
      ? headerDrag.projectGroupHeaderIndexByGroupId.get(projectGroupIdForHeader)
      : undefined
  const projectGroupHeaderBucketKey =
    projectGroupIdForHeader !== undefined
      ? headerDrag.projectGroupHeaderBucketByGroupId.get(projectGroupIdForHeader)
      : undefined
  const isDraggableRepoHeader = Boolean(
    headerDrag.canReorderRepoHeaders &&
    isRepoHeader &&
    projectIdForHeader &&
    repoHeaderBucketKey &&
    (headerDrag.sidebarRepoHeaderIdsByBucket.get(repoHeaderBucketKey)?.length ?? 0) > 1
  )
  const isDraggableProjectGroupHeader = Boolean(
    headerDrag.canReorderProjectGroupHeaders &&
    projectGroupIdForHeader &&
    projectGroupHeaderBucketKey &&
    (headerDrag.sidebarProjectGroupHeaderIdsByBucket.get(projectGroupHeaderBucketKey)?.length ??
      0) > 1
  )
  const isDraggingThis =
    headerDrag.canReorderRepoHeaders &&
    headerDrag.repoDrag.state.draggingRepoId !== null &&
    headerDrag.repoDrag.state.draggingRepoId === projectIdForHeader
  const isDraggingThisProjectGroup =
    headerDrag.canReorderProjectGroupHeaders &&
    headerDrag.projectGroupDrag.state.draggingGroupId !== null &&
    headerDrag.projectGroupDrag.state.draggingGroupId === projectGroupIdForHeader
  const headerWorkspaceStatus =
    ctx.groupBy === 'workspace-status'
      ? getWorkspaceStatusFromGroupKey(row.key, ctx.workspaceStatuses)
      : null
  const isPinnedHeader = row.key === PINNED_GROUP_KEY
  const headerVisual = getSidebarHeaderVisual(row.icon, ctx.workspaceStatuses)
  const label = row.label ?? headerVisual.label ?? ''
  const hostContext =
    ctx.groupBy === 'repo' ? ctx.projectHeaderHostContexts?.get(row.key) : undefined
  const repoHeaderColor = resolveProjectGroupHeaderColor({
    groupBy: ctx.groupBy,
    headerKey: row.key,
    badgeColor: row.repo?.badgeColor
  })
  const createState = row.repo
    ? getRepoHeaderCreateState({
        repo: row.repo,
        label,
        sshGate: ctx.getRepoSshGate(row.repo)
      })
    : null
  const folderBackedProjectGroup =
    isProjectGroupHeader &&
    !row.repo &&
    row.projectGroup &&
    'parentPath' in row.projectGroup &&
    row.projectGroup.parentPath
      ? row.projectGroup
      : null
  const projectGroupPathStatus = folderBackedProjectGroup
    ? ctx.getCachedFolderWorkspacePathStatus({
        scope: 'project-group',
        projectGroupId: folderBackedProjectGroup.id
      })
    : null
  const collapseKey = row.collapseKey ?? row.key
  const isHeaderCollapsed = ctx.collapsedGroups.has(collapseKey)
  // Why: repo/project/status/pinned share compact section chrome; flat "All" stays a simple label.
  const showHeaderCollapseAffordance =
    row.count > 0 &&
    (isRepoHeader ||
      isProjectGroupHeader ||
      headerWorkspaceStatus !== null ||
      isPinnedHeader ||
      row.viewSection !== undefined)
  const expanded = showHeaderCollapseAffordance ? !isHeaderCollapsed : undefined
  const headerLabel = hostContext ? `${label} — ${hostContext.label}` : undefined
  const headerIcon = (
    <span
      aria-hidden
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[4px]',
        repoHeaderColor ? 'text-muted-foreground' : headerVisual.tone
      )}
    >
      {row.repo ? (
        <RepoIconGlyph
          repoIcon={row.repo.repoIcon}
          color={repoHeaderColor}
          className="size-4"
          iconClassName="size-3.5"
        />
      ) : (
        <headerVisual.icon className="size-3" />
      )}
    </span>
  )
  const headerName = (
    <span className="min-w-0 truncate text-[13px] font-semibold leading-4">{label}</span>
  )
  return (
    <div
      key={vItem.key}
      role="presentation"
      data-worktree-virtual-row
      data-worktree-virtual-row-key={String(vItem.key)}
      data-worktree-virtual-row-start={vItem.start}
      data-worktree-sticky-header=""
      data-worktree-sticky-header-active={isActiveStickyHeader ? '' : undefined}
      data-index={vItem.index}
      ref={args.measureVirtualRowElement}
      className={cn(
        'left-0 right-0',
        // Why: drop the inter-group spacer once the header pins so it sits flush at top (see getActiveStickyHeaderIndexForScroll).
        args.hasHeaderTopSpacing && !isActiveStickyHeader && 'pt-1',
        args.sectionSeparatorClass,
        isActiveStickyHeader
          ? cn(
              'sticky z-20 bg-worktree-sidebar',
              // Why: when a host card is pinned, the group tier pins flush beneath it, not at the viewport top.
              args.hasStickyHost ? 'top-[35px]' : '-top-px'
            )
          : 'absolute top-0'
      )}
      style={isActiveStickyHeader ? undefined : { transform: getVirtualRowTransform(vItem.start) }}
    >
      <ProjectHeaderHostTooltip label={label} context={shortcutHomepages ? undefined : hostContext}>
        <div
          id={getWorktreeOptionId(row.key)}
          role={shortcutHomepages ? 'presentation' : 'button'}
          tabIndex={shortcutHomepages ? undefined : 0}
          aria-label={shortcutHomepages ? undefined : headerLabel}
          aria-expanded={shortcutHomepages ? undefined : expanded}
          aria-current={shortcutHomepages ? undefined : isCurrentProject || undefined}
          data-current={isCurrentProject || undefined}
          data-repo-header-id={projectIdForHeader}
          data-repo-header-index={repoHeaderIndex}
          data-repo-header-bucket={repoHeaderBucketKey}
          data-repo-header-section-end={
            projectIdForHeader
              ? headerDrag.repoHeaderSectionEndByRepoId.get(projectIdForHeader)
              : undefined
          }
          // Why: row keeps handle attrs so indent/padding still arms drag; grab
          // cursor lives only on the title surface so … / + never inherit it.
          data-repo-header-drag-handle={isDraggableRepoHeader ? '' : undefined}
          data-project-group-header-id={projectGroupIdForHeader}
          data-project-group-header-index={projectGroupHeaderIndex}
          data-project-group-header-bucket={projectGroupHeaderBucketKey}
          data-project-group-header-section-end={
            projectGroupIdForHeader
              ? headerDrag.projectGroupHeaderSectionEndByGroupId.get(projectGroupIdForHeader)
              : undefined
          }
          data-project-group-header-drag-handle={isDraggableProjectGroupHeader ? '' : undefined}
          data-workspace-status-drop-target={headerWorkspaceStatus ? '' : undefined}
          data-workspace-status={headerWorkspaceStatus ?? undefined}
          data-workspace-pin-drop-target={isPinnedHeader ? '' : undefined}
          className={cn(
            // Why: no row-level grab — only the title surface below shows the hand;
            // actions use cursor-pointer so … / + never look reorderable.
            'group relative flex h-6 w-full items-center gap-1.5 pr-2 text-left transition-all',
            !(isDraggableRepoHeader || isDraggableProjectGroupHeader) && 'cursor-pointer',
            isCurrentProject &&
              'rounded-md bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground',
            ctx.highlightedRevealRowKey === row.key &&
              'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/50',
            (isDraggingThis || isDraggingThisProjectGroup) &&
              'bg-accent/80 ring-1 ring-ring/40 shadow-md rounded-md scale-[1.01]',
            headerWorkspaceStatus &&
              ctx.dragOverStatus === headerWorkspaceStatus &&
              'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40',
            isPinnedHeader &&
              ctx.pinDragOver &&
              'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40',
            projectGroupIdForHeader !== undefined &&
              ctx.worktreeGroupMembershipDragPreview.target.kind === 'join' &&
              ctx.worktreeGroupMembershipDragPreview.target.groupId === projectGroupIdForHeader &&
              'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40',
            projectIdForHeader !== undefined &&
              ctx.worktreeGroupMembershipDragPreview.target.kind === 'leave' &&
              ctx.worktreeGroupMembershipDragPreview.repoId === projectIdForHeader &&
              'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40',
            row.repo && 'overflow-hidden'
          )}
          style={{
            // Why: non-project headers like "All" are flat-list labels; don't reserve project hierarchy indent.
            paddingLeft:
              isRepoHeader || isProjectGroupHeader
                ? getProjectGroupHeaderPaddingLeft(row.projectGroupDepth ?? 0)
                : WORKTREE_SECTION_HEADER_PADDING_LEFT
          }}
          onDragOver={
            isPinnedHeader
              ? ctx.onWorkspacePinDragOver
              : headerWorkspaceStatus
                ? (event) => ctx.onWorkspaceStatusDragOver(event, headerWorkspaceStatus)
                : undefined
          }
          onDragLeave={
            isPinnedHeader
              ? ctx.onWorkspacePinDragLeave
              : headerWorkspaceStatus
                ? ctx.onWorkspaceStatusDragLeave
                : undefined
          }
          onDrop={
            headerWorkspaceStatus
              ? (event) => ctx.onWorkspaceStatusDrop(event, headerWorkspaceStatus)
              : undefined
          }
          onPointerDown={
            isDraggableRepoHeader && headerRepo
              ? (event) => headerDrag.repoDrag.onHandlePointerDown(event, headerRepo)
              : isDraggableProjectGroupHeader && projectGroupIdForHeader
                ? (event) =>
                    headerDrag.projectGroupDrag.onHandlePointerDown(event, projectGroupIdForHeader)
                : undefined
          }
          onClick={(event) => {
            if (shouldIgnoreRepoHeaderToggle(event)) {
              return
            }
            ctx.toggleGroupWithScrollAnchor(collapseKey)
          }}
          onKeyDown={(e) => {
            if (shortcutHomepages || shouldIgnoreRepoHeaderToggle(e)) {
              return
            }
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              ctx.toggleGroupWithScrollAnchor(collapseKey)
            }
          }}
        >
          {/* Why: grab cursor on icon+title only. Row still has handle attrs so
            indent/padding can arm drag; actions are excluded via data-repo-header-actions.
            self-stretch fills h-7 so grab matches the full title column height. */}
          <div
            data-repo-header-drag-handle={isDraggableRepoHeader ? '' : undefined}
            data-project-group-header-drag-handle={isDraggableProjectGroupHeader ? '' : undefined}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 self-stretch',
              !shortcutHomepages && hostContext && 'can-hover:pr-18',
              (isDraggableRepoHeader || isDraggableProjectGroupHeader) &&
                'cursor-grab active:cursor-grabbing'
            )}
          >
            {!shortcutHomepages && headerIcon}
            <div className="min-w-0 flex-1">
              <div className={cn('flex min-w-0 items-center', !shortcutHomepages && 'gap-1.5')}>
                <div
                  className={shortcutHomepages ? 'flex min-w-0 items-center gap-1.5' : 'contents'}
                >
                  {headerRepo && shortcutHomepages ? (
                    <>
                      <ProjectHeaderHostTooltip label={label} context={hostContext}>
                        <button
                          type="button"
                          data-repo-header-disclosure=""
                          aria-label={headerLabel}
                          aria-expanded={expanded}
                          aria-current={isCurrentProject || undefined}
                          className="flex h-6 min-w-0 cursor-[inherit] items-center gap-1.5 rounded-md text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          {headerIcon}
                          {headerName}
                        </button>
                      </ProjectHeaderHostTooltip>
                      <ProjectRepositoryButton repo={headerRepo} homepages={shortcutHomepages} />
                    </>
                  ) : (
                    headerName
                  )}
                  {row.viewSection ? (
                    <ViewSectionNote viewSection={row.viewSection} count={row.count} />
                  ) : null}
                  {hostContext ? <ProjectHeaderHostLabel context={hostContext} /> : null}
                  <RepoForkIndicator upstream={row.repo?.upstream} />
                  <FolderPathStatusIndicator status={projectGroupPathStatus} />
                  {isRepoHeader ? <RepoScanUnavailableIndicator repo={row.repo!} /> : null}
                </div>
                {headerRepo ? (
                  shortcutHomepages ? (
                    // Give tags only leftover width. Their gap disappears with the tag lane
                    // instead of shortening a name that would otherwise fit.
                    <div className="flex min-w-0 flex-1 overflow-hidden [&>*]:ml-1.5">
                      <ProjectHeaderTagChips repo={headerRepo} />
                    </div>
                  ) : (
                    <ProjectHeaderTagChips repo={headerRepo} />
                  )
                ) : null}
                {!headerRepo && projectGroupForHeader?.tags ? (
                  <WorktreeCardTagChips tagNames={projectGroupForHeader.tags} />
                ) : null}
              </div>
            </div>
          </div>

          <CollapsedProjectGroupAttention
            groupId={projectGroupIdForHeader}
            collapsed={isHeaderCollapsed}
          />

          <ProjectHeaderActions reserveSpace={Boolean(shortcutHomepages)}>
            {showHeaderCollapseAffordance ? (
              <div
                className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
                data-repo-header-collapse-affordance=""
                aria-hidden
                onPointerDown={handleRepoHeaderCollapseAffordancePointerDown}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  ctx.toggleGroupWithScrollAnchor(collapseKey)
                }}
              >
                <ChevronDown
                  className={cn('size-3.5 transition-transform', isHeaderCollapsed && '-rotate-90')}
                />
              </div>
            ) : null}

            {row.viewSection ? (
              <ViewSectionHeaderMenu viewSection={row.viewSection} label={label} />
            ) : null}

            {isProjectGroupHeader && !row.repo && projectGroupIdForHeader ? (
              <ProjectGroupHeaderMenu
                groupId={projectGroupIdForHeader}
                hostId={projectGroupHostIdForHeader}
                label={label}
                onRename={ctx.onRenameProjectGroup}
                projectGroup={projectGroupForHeader}
                orderableGroup={
                  ctx.headerDrag.canReorderRepoHeaders && !projectGroupForHeader?.parentGroupId
                    ? projectGroupForHeader
                    : undefined
                }
                onDelete={ctx.onDeleteProjectGroup}
                onRefresh={
                  projectGroupForHeader?.createdFrom === 'folder-scan' &&
                  (projectGroupHostIdForHeader === 'local' ||
                    projectGroupHostIdForHeader?.startsWith('runtime:')) &&
                  projectGroupForHeader.parentPath
                    ? () => void refreshFolderProjectGroup(projectGroupForHeader)
                    : undefined
                }
              />
            ) : null}

            {folderBackedProjectGroup ? (
              <ProjectGroupCreateWorkspaceButton
                projectGroup={folderBackedProjectGroup}
                label={label}
                pathStatus={projectGroupPathStatus}
                disabled={isFolderWorkspaceCreateDisabled(projectGroupPathStatus)}
                onCreate={ctx.onCreateFolderWorkspace}
              />
            ) : null}

            {row.repo && ctx.groupBy === 'repo' ? (
              <RepoHeaderProjectActionsMenu
                repo={row.repo}
                label={label}
                projectGroups={ctx.projectGroups}
                actions={ctx.projectActions}
              />
            ) : null}

            {row.repo && ctx.groupBy === 'repo' ? (
              <RepoHeaderCreateWorkspaceButton
                repo={row.repo}
                label={label}
                createState={createState}
                onCreateForRepo={ctx.projectActions.onCreateForRepo}
              />
            ) : null}
          </ProjectHeaderActions>
        </div>
      </ProjectHeaderHostTooltip>
    </div>
  )
}
