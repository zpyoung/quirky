import { WorkspacePluginSlots } from '../plugin-tab/PluginNativeSlots'
import { useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Copy,
  Bell,
  BellOff,
  Archive,
  ArchiveRestore,
  Pencil,
  Pin,
  Tag,
  PinOff,
  Trash2,
  Unlink,
  Workflow,
  FolderTree,
  GitBranchPlus,
  History,
  Play,
  ArrowUpRight
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { WorktreeRowOpenInSubMenu } from './WorktreeRowOpenInSubMenu'
import { WorktreeDeveloperMenu } from './WorktreeDeveloperMenu'
import { WorkspaceSleepMenuItems } from './WorkspaceSleepMenuItems'
import { isEventTargetInsideCurrentTarget } from './worktree-card-dom-events'
import { translate } from '@/i18n/i18n'
import { useOptionalShortcutLabel } from '@/hooks/useShortcutLabel'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import { WorktreeGroupMenuItems } from './fork-worktree-groups/WorktreeGroupMenuItems'
import { worktreeSupportsTags } from './worktree-tags/tag-catalog-store'
import { WorktreeStatusMenuItems } from './WorktreeStatusMenuItems'
import { WorktreeContextMenuOverlays } from './WorktreeContextMenuOverlays'
import { WorktreeNotificationMuteMenuItem } from './WorktreeNotificationMuteMenuItem'
import {
  WorkstreamMembershipMenuItems,
  WorkstreamMembershipScope
} from '../fork-workstreams/WorkstreamMembershipMenuItems'
import {
  WORKTREE_CONTEXT_MENU_SCOPE_ATTR,
  getWorktreeParentPickerLabel,
  isWorktreeParentPickerDisabled,
  shouldIgnoreNestedWorktreeContextMenuScope,
  shouldRevealWorktreeDeveloperMenu,
  shouldUseNativeContextMenu
} from './worktree-context-menu-policy'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/close-all-context-menus'
import {
  getExecutionHostLabel,
  getWorktreeExecutionHostId,
  normalizeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host'
import { WorktreeBranchNameMenuItem } from './WorktreeBranchNameMenuItem'
import type { WorkspaceKey } from '../../../../shared/folder-workspace-types'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../../../../shared/workspace-scope'
import { useAppStore } from '@/store'
import {
  selectActiveOneOffByWorkspace,
  selectWorkstreamOneOffCapable
} from '@/fork-workstreams/one-off-run-selectors'
import {
  selectCurrentPipelineStage,
  selectWorkstreamIdForWorkspace
} from '@/fork-workstreams/workstream-selectors'

function WorktreeOneOffRunMenuItems({
  workspaceKey,
  hostId,
  worktreeId,
  disabled
}: {
  workspaceKey: WorkspaceKey
  hostId: string
  worktreeId: string
  disabled: boolean
}) {
  const openModal = useAppStore((s) => s.openModal)
  const openWorkstreamDashboard = useAppStore((s) => s.openWorkstreamDashboard)
  const capable = useAppStore((s) => selectWorkstreamOneOffCapable(s, hostId))
  const activeRun = useAppStore((s) => selectActiveOneOffByWorkspace(s, hostId, workspaceKey))
  const holderName = useAppStore((s) => {
    const id = selectWorkstreamIdForWorkspace(s, hostId, workspaceKey)
    return id ? (s.workstreamsById[id]?.name ?? null) : null
  })
  const target = { workspaceKey, hostId, worktreeId }
  const stage = activeRun ? selectCurrentPipelineStage(activeRun) : null
  const pipelineName = activeRun?.pipelineRun?.definition.name ?? activeRun?.name ?? ''

  let reason: string | null = null
  if (!capable) {
    reason = translate(
      'auto.components.sidebar.WorktreeContextMenu.runPipelineHostTooOld',
      'Update Quirky on {{host}} to run pipelines there',
      { host: getExecutionHostLabel(normalizeExecutionHostId(hostId)) }
    )
  } else if (activeRun) {
    reason = stage
      ? translate(
          'auto.components.sidebar.WorktreeContextMenu.runPipelineActive',
          '{{pipeline}} pipeline is running here ({{stage}}, {{index}} of {{count}})',
          {
            pipeline: pipelineName,
            stage: stage.stage.name,
            index: stage.index + 1,
            count: stage.total
          }
        )
      : translate(
          'auto.components.sidebar.WorktreeContextMenu.runPipelineActiveNoStage',
          '{{pipeline}} pipeline is running here',
          { pipeline: pipelineName }
        )
  } else if (holderName !== null) {
    reason = translate(
      'auto.components.sidebar.WorktreeContextMenu.runPipelineInWorkstream',
      'In workstream {{name}}. Use its pipeline instead.',
      { name: holderName }
    )
  }

  const runItem = (
    <DropdownMenuItem
      onSelect={() => openModal('run-pipeline', target)}
      disabled={disabled || reason !== null}
    >
      <Play className="size-3.5" />
      {translate('auto.components.sidebar.WorktreeContextMenu.runPipeline', 'Run pipeline…')}
    </DropdownMenuItem>
  )

  return (
    <>
      <DropdownMenuSeparator />
      {reason === null ? (
        runItem
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <div>{runItem}</div>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={8} className="max-w-[240px] text-pretty">
            {reason}
          </TooltipContent>
        </Tooltip>
      )}
      {activeRun ? (
        <DropdownMenuItem
          onSelect={() => openWorkstreamDashboard(activeRun.id)}
          disabled={disabled}
        >
          <ArrowUpRight className="size-3.5" />
          {translate(
            'auto.components.sidebar.WorktreeContextMenu.openCurrentRun',
            'Open current run'
          )}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={() => openModal('pipeline-runs', target)} disabled={disabled}>
        <History className="size-3.5" />
        {translate('auto.components.sidebar.WorktreeContextMenu.pipelineRuns', 'Pipeline runs…')}
      </DropdownMenuItem>
    </>
  )
}

export default function WorktreeContextMenuView({ model }: { model: WorktreeContextMenuModel }) {
  const {
    activeContextWorktrees,
    batchDeleteWorktrees,
    children,
    contentClassName,
    contextDeletePending,
    contextMenuOpenedAtRef,
    contextWorkspaceStatus,
    deleteLabel,
    deletingContext,
    deletingSubtree,
    developerMenuRevealed,
    eligibleParentCount,
    effectiveSelectedWorktrees,
    folderWorkspaceId,
    handleAssignWorkspaceStatus,
    handleCloseAutoFocus,
    handleCloseTerminals,
    handleCopyName,
    handleCopyPath,
    handleCreateGroupFromRepo,
    handleDelete,
    handleMoveProjectToGroup,
    handleOpenParent,
    handleOpenParentPicker,
    handleOpenTags,
    handleRemoveParentLink,
    handleRemoveProjectFromGroup,
    handleRename,
    handleSleepSubtree,
    handleToggleArchive,
    handleTogglePin,
    handleToggleRead,
    hasAnyContextLineage,
    hasParentLink,
    isDeleting,
    isMultiContext,
    lineageDescendantCount,
    menuOpen,
    menuPoint,
    onContextMenuSelect,
    worktreeGroupDialog,
    removesProject,
    repo,
    scopeRef,
    setContextWorktrees,
    setDeveloperMenuRevealed,
    setMenuOpenState,
    setMenuPoint,
    sleepLabel,
    sleepableWorktrees,
    subtreeSleepableWorktrees,
    suppressOpeningPointerEvent,
    validParentWorktreeId,
    worktree,
    workspaceStatuses
  } = model
  const deleteShortcut = useOptionalShortcutLabel('workspace.delete')
  const [openedFromAgentRow, setOpenedFromAgentRow] = useState(false)
  const allContextArchived = activeContextWorktrees.every((item) => item.isArchived)
  const workstreamWorkspaceKey = folderWorkspaceId
    ? folderWorkspaceKey(folderWorkspaceId)
    : worktreeWorkspaceKey(worktree.id)
  const oneOffHostId = getWorktreeExecutionHostId(worktree, repo ?? undefined)
  const showWorkstreamMembership = !isMultiContext && oneOffHostId === LOCAL_EXECUTION_HOST_ID
  return (
    <div
      ref={scopeRef}
      className="relative"
      {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'worktree' }}
      onContextMenuCapture={(event) => {
        if (!isEventTargetInsideCurrentTarget(event.currentTarget, event.target)) {
          return
        }
        if (shouldUseNativeContextMenu(event.target)) {
          return
        }
        if (shouldIgnoreNestedWorktreeContextMenuScope(event.currentTarget, event.target)) {
          return
        }
        event.preventDefault()
        contextMenuOpenedAtRef.current = Date.now()
        window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
        setDeveloperMenuRevealed(event.altKey)
        const target = event.target
        const element =
          target instanceof Element ? target : target instanceof Node ? target.parentElement : null
        setOpenedFromAgentRow(Boolean(element?.closest('.agent-disclosure-row')))
        setContextWorktrees(onContextMenuSelect?.(event) ?? effectiveSelectedWorktrees)
        const bounds = event.currentTarget.getBoundingClientRect()
        setMenuPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })
        setMenuOpenState(true)
      }}
      onClickCapture={(event) => {
        suppressOpeningPointerEvent(event)
      }}
    >
      {children}
      <WorkstreamMembershipScope workspaceKey={workstreamWorkspaceKey}>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpenState} modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              aria-hidden
              tabIndex={-1}
              className="pointer-events-none absolute size-px opacity-0"
              style={{ left: menuPoint.x, top: menuPoint.y }}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className={cn(lineageDescendantCount > 0 ? 'w-60' : 'w-52', contentClassName)}
            sideOffset={0}
            align="start"
            onPointerUpCapture={suppressOpeningPointerEvent}
            onPointerDownCapture={(event) => {
              if (event.button === 0) {
                contextMenuOpenedAtRef.current = null
              }
            }}
            onMouseUpCapture={suppressOpeningPointerEvent}
            onClickCapture={suppressOpeningPointerEvent}
            onCloseAutoFocus={handleCloseAutoFocus}
          >
            <DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
              {translate(
                'auto.components.sidebar.WorktreeContextMenu.workspaceSection',
                'Workspace'
              )}
            </DropdownMenuLabel>
            {!isMultiContext && (
              <DropdownMenuItem onSelect={handleRename} disabled={isDeleting}>
                <Pencil className="size-3.5" />
                {translate('auto.components.sidebar.WorktreeContextMenu.439fa94d53', 'Update')}
              </DropdownMenuItem>
            )}
            {menuOpen && !isMultiContext && !isDeleting && !folderWorkspaceId && worktree.branch ? (
              <WorktreeBranchNameMenuItem
                key={`${oneOffHostId}:${worktree.id}:${worktree.branch}`}
                host={oneOffHostId}
                worktreeId={worktree.id}
                branch={worktree.branch}
              />
            ) : null}
            <WorktreeStatusMenuItems
              contextWorkspaceStatus={contextWorkspaceStatus}
              deletingContext={deletingContext}
              isMultiContext={isMultiContext}
              onAssignWorkspaceStatus={handleAssignWorkspaceStatus}
              workspaceStatuses={workspaceStatuses}
            />
            {activeContextWorktrees.some(worktreeSupportsTags) ? (
              <DropdownMenuItem onSelect={handleOpenTags} disabled={deletingContext}>
                <Tag className="size-3.5" />
                {translate('auto.components.sidebar.WorktreeContextMenu.tags', 'Tags…')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            {!isMultiContext && (
              <>
                <WorktreeRowOpenInSubMenu
                  worktree={worktree}
                  connectionId={repo?.connectionId ?? null}
                  disabled={isDeleting}
                />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger disabled={isDeleting}>
                    <Copy className="size-3.5" />
                    {translate('auto.components.sidebar.WorktreeContextMenu.copySubmenu', 'Copy')}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem onSelect={handleCopyPath} disabled={isDeleting}>
                      <Copy className="size-3.5" />
                      {translate(
                        'auto.components.sidebar.WorktreeContextMenu.3350101edb',
                        'Copy Path'
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={handleCopyName} disabled={isDeleting}>
                      <Copy className="size-3.5" />
                      {translate(
                        'auto.components.sidebar.WorktreeContextMenu.copyWorktreeName',
                        'Copy Worktree Name'
                      )}
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={handleTogglePin} disabled={isDeleting}>
                  {worktree.isPinned ? (
                    <PinOff className="size-3.5" />
                  ) : (
                    <Pin className="size-3.5" />
                  )}
                  {worktree.isPinned
                    ? translate('auto.components.sidebar.WorktreeContextMenu.697d0f6e1b', 'Unpin')
                    : translate('auto.components.sidebar.WorktreeContextMenu.3baa7d6507', 'Pin')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={handleToggleRead} disabled={isDeleting}>
                  {worktree.isUnread ? (
                    <BellOff className="size-3.5" />
                  ) : (
                    <Bell className="size-3.5" />
                  )}
                  {worktree.isUnread
                    ? translate(
                        'auto.components.sidebar.WorktreeContextMenu.8dacff1fe0',
                        'Mark Read'
                      )
                    : translate(
                        'auto.components.sidebar.WorktreeContextMenu.f50603c6b2',
                        'Mark Unread'
                      )}
                </DropdownMenuItem>
                <WorktreeNotificationMuteMenuItem worktreeId={worktree.id} disabled={isDeleting} />
                <WorktreeGroupMenuItems
                  worktree={worktree}
                  repo={repo}
                  disabled={isDeleting}
                  onCreateProject={handleCreateGroupFromRepo}
                  onCreateWorktree={worktreeGroupDialog.openDialog}
                  onMoveProject={handleMoveProjectToGroup}
                  onRemoveProject={handleRemoveProjectFromGroup}
                />
                {showWorkstreamMembership ? (
                  <WorkstreamMembershipMenuItems disabled={isDeleting} />
                ) : null}
                <WorkspacePluginSlots
                  workspace={workstreamWorkspaceKey}
                  host={oneOffHostId}
                  disabled={isDeleting}
                />
                <WorktreeOneOffRunMenuItems
                  workspaceKey={workstreamWorkspaceKey}
                  hostId={oneOffHostId}
                  worktreeId={worktree.id}
                  disabled={isDeleting}
                />
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger disabled={isDeleting}>
                    <FolderTree className="size-3.5" />
                    {translate(
                      'auto.components.sidebar.WorktreeContextMenu.relationshipsSubmenu',
                      'Worktree relationships'
                    )}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {model.canCreateChildWorktree ? (
                      <DropdownMenuItem
                        onSelect={model.handleNewChildWorktree}
                        disabled={isDeleting}
                      >
                        <GitBranchPlus className="size-3.5" />
                        {translate(
                          'auto.components.sidebar.WorktreeContextMenu.newChildWorktree',
                          'New child worktree…'
                        )}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem
                      onSelect={handleOpenParentPicker}
                      disabled={isWorktreeParentPickerDisabled({ isDeleting, eligibleParentCount })}
                    >
                      <FolderTree className="size-3.5" />
                      {getWorktreeParentPickerLabel(validParentWorktreeId)}
                    </DropdownMenuItem>
                    {(validParentWorktreeId || hasParentLink) && (
                      <>
                        {validParentWorktreeId && (
                          <DropdownMenuItem onSelect={handleOpenParent} disabled={isDeleting}>
                            <Workflow className="size-3.5" />
                            {translate(
                              'auto.components.sidebar.WorktreeContextMenu.8d9cd19d09',
                              'Open Parent Worktree'
                            )}
                          </DropdownMenuItem>
                        )}
                        {hasParentLink && (
                          <DropdownMenuItem onSelect={handleRemoveParentLink} disabled={isDeleting}>
                            <Unlink className="size-3.5" />
                            {translate(
                              'auto.components.sidebar.WorktreeContextMenu.579b1a8e61',
                              'Remove from Parent'
                            )}
                          </DropdownMenuItem>
                        )}
                      </>
                    )}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </>
            )}
            {isMultiContext && hasAnyContextLineage ? (
              <>
                <DropdownMenuItem onSelect={handleRemoveParentLink} disabled={deletingContext}>
                  <Unlink className="size-3.5" />
                  {translate(
                    'auto.components.sidebar.WorktreeContextMenu.579b1a8e61',
                    'Remove from Parent'
                  )}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}

            {shouldRevealWorktreeDeveloperMenu({ developerMenuRevealed, isMultiContext }) ? (
              <>
                <WorktreeDeveloperMenu worktreeId={worktree.id} disabled={isDeleting} />
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuItem onSelect={handleToggleArchive} disabled={deletingContext}>
              {allContextArchived ? (
                <ArchiveRestore className="size-3.5" />
              ) : (
                <Archive className="size-3.5" />
              )}
              {allContextArchived
                ? translate('auto.components.sidebar.WorktreeContextMenu.unarchive', 'Unarchive')
                : translate('auto.components.sidebar.WorktreeContextMenu.archive', 'Archive')}
            </DropdownMenuItem>
            <WorkspaceSleepMenuItems
              isMultiContext={isMultiContext}
              sleepLabel={sleepLabel}
              sleepDisabled={deletingContext || sleepableWorktrees.length === 0}
              descendantCount={lineageDescendantCount}
              subtreeSleepDisabled={deletingSubtree || subtreeSleepableWorktrees.length === 0}
              onSleep={handleCloseTerminals}
              onSleepSubtree={handleSleepSubtree}
            />
            {/* Why: primary checkout rows can't be git-worktree-removed, so keep a
             disabled Delete Worktree for parity with non-primary cards and pair
             it with the enabled Remove Project action below. */}
            {!openedFromAgentRow && !isMultiContext && removesProject ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div>
                    <DropdownMenuItem variant="destructive" disabled>
                      <Trash2 className="size-3.5" />
                      {translate(
                        'auto.components.sidebar.WorktreeContextMenu.deleteWorktree',
                        'Delete Worktree'
                      )}
                    </DropdownMenuItem>
                  </div>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8} className="max-w-[200px] text-pretty">
                  {translate(
                    'auto.components.sidebar.WorktreeContextMenu.primaryDeleteDisabled',
                    "Primary worktree — can't be deleted. Remove the project instead."
                  )}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {/* Why: primary checkout rows remove the project from Quirky instead of
             invoking git worktree deletion. Radix forwards unknown props to the
             DOM element, so `title` works directly without a wrapper span —
             this preserves Radix's flat roving-tabindex keyboard navigation. */}
            {!openedFromAgentRow ? (
              <DropdownMenuItem
                variant="destructive"
                onSelect={handleDelete}
                disabled={
                  contextDeletePending ||
                  (!isMultiContext && worktree.isMainWorktree && !removesProject) ||
                  (isMultiContext && batchDeleteWorktrees.length === 0)
                }
                title={
                  !isMultiContext && worktree.isMainWorktree && !removesProject
                    ? translate(
                        'auto.components.sidebar.WorktreeContextMenu.e091caab15',
                        'The project could not be found'
                      )
                    : undefined
                }
              >
                <Trash2 className="size-3.5" />
                {contextDeletePending
                  ? translate('auto.components.sidebar.WorktreeContextMenu.b42391d8bf', 'Deleting…')
                  : isMultiContext
                    ? deleteLabel
                    : folderWorkspaceId
                      ? translate(
                          'auto.components.sidebar.WorktreeContextMenu.250de158fd',
                          'Remove Workspace'
                        )
                      : removesProject
                        ? translate(
                            'auto.components.sidebar.WorktreeContextMenu.f5ac91531d',
                            'Remove Project from Quirky'
                          )
                        : lineageDescendantCount > 0
                          ? translate(
                              'auto.components.sidebar.WorktreeContextMenu.deleteWithDescendants',
                              'Delete with Descendants…'
                            )
                          : translate(
                              'auto.components.sidebar.WorktreeContextMenu.f4475537d8',
                              'Delete'
                            )}
                {!isMultiContext && !removesProject && deleteShortcut ? (
                  <DropdownMenuShortcut>{deleteShortcut}</DropdownMenuShortcut>
                ) : null}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </WorkstreamMembershipScope>
      <WorktreeContextMenuOverlays model={model} />
    </div>
  )
}
