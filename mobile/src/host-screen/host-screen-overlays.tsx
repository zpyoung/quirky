import { useRef, useState } from 'react'
import { useDurableTextOverride } from '../device-store/use-durable-text-override'
import { TextInputModal } from '../components/TextInputModal'
import type { Worktree } from '../worktree/workspace-list-sections'
import { worktreeRenameWrite } from './host-screen-operations'
import { openExternalLink } from '../platform/external-link'
import {
  Activity,
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  LayoutDashboard,
  List,
  Moon,
  Pencil,
  Pin,
  PinOff,
  Tag
} from 'lucide-react-native'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import { MOBILE_WORKSPACE_LIFECYCLE_RUNTIME_CAPABILITY } from '../../../src/shared/worktree-runtime-capabilities'
import { buildWorktreeNavigationActions } from '../agent-history/worktree-navigation-actions'
import { ActionSheetContent } from '../components/ActionSheetModal'
import { BottomDrawer } from '../components/BottomDrawer'
import { ConfirmModal } from '../components/ConfirmModal'
import { NewWorktreeModalController } from '../components/NewWorktreeModalController'
import { hostNewWorktreeSessionRoute } from '../host-route-action-state'
import { isWorktreePinned } from '../worktree/workspace-list-sections'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { WorkspaceArchiveDelete } from './WorkspaceArchiveDelete'
import { WorkspaceOptionsSheet } from './workspace-options-sheet'
import { WorkspaceTagsSheet } from './workspace-tags-sheet'
import { WorkspaceDetailsSheet } from './workspace-details-sheet'
import { useWorkspaceNotificationMute } from './use-workspace-notification-mute'
import type { HostScreenController } from './use-host-screen-controller'
import { useWorkspaceServer } from '../transport/workspace-server'
import { MobileWorkspaceItemsPage } from './MobileWorkspaceItemsPage'
import { LazyMobileLiveRunsPage } from '../live-runs/LazyMobileLiveRunsPage'
import { LazyMobileSavedViewsPage } from '../resource-views/LazyMobileSavedViewsPage'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

export function HostScreenOverlays({ controller }: { controller: HostScreenController }) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const {
    actions,
    catalog,
    client,
    existingWorktreePaths,
    hostCapabilities,
    hostId,
    showNewWorktree,
    state
  } = controller
  const actionTarget = state.actionTarget
  const targetOwner = actionTarget ? actions.ownerForRow(actionTarget) : null
  const { server } = useWorkspaceServer({
    client,
    connState: controller.connState,
    desktopCapabilities: hostCapabilities,
    executionHost: targetOwner?.executionHost ?? undefined
  })
  const targetCapabilities = server?.gates.hostCapabilities ?? hostCapabilities
  const [items, setItems] = useState<Worktree | null>(null)
  const itemsOwner = items ? actions.ownerForRow(items) : null
  const [tagging, setTagging] = useState<{ hostId: string | undefined; row: Worktree } | null>(null)
  const tagsRow = tagging?.hostId === hostId ? (tagging?.row ?? null) : null
  const [runs, setRuns] = useState<{ hostId: string; row: Worktree } | null>(null)
  const [views, setViews] = useState<{ hostId: string; row: Worktree } | null>(null)
  // Why after close: iOS can't present a second sheet while the long-press one is still up.
  const openAfterClose = useRef<(() => void) | null>(null)
  const deleteRow = state.confirmDelete === actionTarget ? state.confirmDelete : null
  const deleteOwner = deleteRow ? targetOwner : null
  const deleteClient = controller.connState === 'connected' ? (deleteOwner?.client ?? null) : null
  const deleteHost = deleteOwner?.hostId
  const [deleteScope, setDeleteScope] = useState({
    row: deleteRow,
    client: deleteClient,
    host: deleteHost,
    key: 0
  })
  // Remount the review if either the selected row or its execution owner changes.
  if (
    deleteScope.row !== deleteRow ||
    deleteScope.client !== deleteClient ||
    deleteScope.host !== deleteHost
  ) {
    setDeleteScope({
      row: deleteRow,
      client: deleteClient,
      host: deleteHost,
      key: deleteScope.key + 1
    })
  }
  const isFolder = actionTarget?.workspaceKind === 'folder-workspace'
  const canWriteFolder = hostCapabilities.includes(MOBILE_WORKSPACE_LIFECYCLE_RUNTIME_CAPABILITY)
  const mute = useWorkspaceNotificationMute(
    canWriteFolder && controller.connState === 'connected' ? client : null,
    actionTarget?.worktreeId
  )
  const [rename, setRename] = useState<{ hostId: string; row: Worktree } | null>(null)
  const [renameError, setRenameError] = useState('')
  const [savingRename, setSavingRename] = useState(false)
  const writingRename = useRef(false)
  const target = rename?.hostId === hostId ? rename : null
  const oldName = target?.row.displayName ?? ''
  const [draftName, setDraftName] = useDurableTextOverride(
    'workspace-rename',
    target ? `${target.hostId}\0${target.row.hostId ?? ''}\0${target.row.worktreeId}` : null,
    oldName
  )
  const closeWorktreeActions = () => {
    state.setConfirmDelete(null)
    state.setActionTarget(null)
  }

  const handleRename = async (displayName: string): Promise<void> => {
    if (!target || writingRename.current) {
      return
    }
    const renameClient = actions.ownerForRow(target.row).client
    if (!renameClient || controller.connState !== 'connected') {
      setRenameError('Reconnect to rename the workspace. Your name is kept as a draft.')
      return
    }
    setRenameError('')
    writingRename.current = true
    setSavingRename(true)
    try {
      if (displayName !== oldName) {
        if (target.row.workspaceKind === 'folder-workspace') {
          if (!displayName.trim()) {
            setRenameError('Enter a name for the folder workspace.')
            return
          }
          await actions.updateFolder(target.row, { name: displayName.trim() })
        } else {
          const reply = await worktreeRenameWrite.request(
            renameClient,
            {
              worktree: `id:${target.row.worktreeId}`,
              displayName
            },
            { failWhenDisconnected: true }
          )
          if (!worktreeRenameWrite.interpret(reply).accepted) {
            setRenameError('Could not rename the workspace. Try again.')
            return
          }
        }
      }
      setDraftName((current) => (current === draftName ? oldName : current))
      setRename((current) => (current === target ? null : current))
      void catalog.fetchWorktrees({ queueIfInFlight: true })
    } catch {
      setRenameError('Could not confirm the rename. Reopen the workspace details before retrying.')
    } finally {
      writingRename.current = false
      setSavingRename(false)
    }
  }

  return (
    <>
      <WorkspaceOptionsSheet controller={controller} />

      {/* Worktree long-press action sheet (inline confirm to avoid double-Modal lag) */}
      <BottomDrawer
        visible={actionTarget != null}
        onClose={closeWorktreeActions}
        onAfterClose={() => {
          openAfterClose.current?.()
          openAfterClose.current = null
        }}
      >
        {deleteRow ? (
          <WorkspaceArchiveDelete
            key={deleteScope.key}
            row={deleteRow}
            client={deleteClient}
            onRemove={(review, token) => actions.handleDeleteWorktree(deleteRow, review, token)}
            onComplete={closeWorktreeActions}
            onCancel={() => state.setConfirmDelete(null)}
          />
        ) : (
          <ActionSheetContent
            actions={
              actionTarget
                ? [
                    ...(!isFolder && targetOwner?.executionHost !== null
                      ? buildWorktreeNavigationActions({
                          hostId,
                          worktreeId: actionTarget.worktreeId,
                          worktreeName: actionTarget.displayName || actionTarget.repo,
                          hostCapabilities: targetCapabilities,
                          ...(targetOwner?.executionHost
                            ? { executionHost: targetOwner.executionHost }
                            : {}),
                          ...(targetOwner?.executionHost?.startsWith('ssh:')
                            ? {
                                historyUnavailableHint:
                                  'Pair with the recording host to open History.'
                              }
                            : {}),
                          navigate: actions.navigateFromHostList,
                          onDone: () => state.setActionTarget(null)
                        })
                      : []),
                    {
                      label: 'Items',
                      icon: List,
                      onPress: () => {
                        openAfterClose.current = () => setItems(actionTarget)
                        closeWorktreeActions()
                      }
                    },
                    // Absent tags mean the workspace's host predates them.
                    ...(actionTarget.tags !== undefined && (!isFolder || canWriteFolder)
                      ? [
                          {
                            label: 'Tags',
                            icon: Tag,
                            onPress: () => {
                              openAfterClose.current = () =>
                                setTagging({ hostId, row: actionTarget })
                              closeWorktreeActions()
                            },
                            ...(targetOwner?.executionHost === null
                              ? {
                                  disabled: true,
                                  hint: 'This phone can’t reach the workspace’s server.'
                                }
                              : {})
                          }
                        ]
                      : []),
                    ...(targetOwner?.client
                      ? [
                          {
                            label: t('components.pluginTab.liveRun.title', 'Pipeline runs'),
                            icon: Activity,
                            onPress: () => {
                              openAfterClose.current = () =>
                                hostId && setRuns({ hostId, row: actionTarget })
                              closeWorktreeActions()
                            }
                          },
                          {
                            label: t('components.pluginTab.resourceView.title', 'Saved views'),
                            icon: LayoutDashboard,
                            onPress: () => {
                              openAfterClose.current = () =>
                                hostId && setViews({ hostId, row: actionTarget })
                              closeWorktreeActions()
                            }
                          }
                        ]
                      : []),
                    ...(hostId && (!isFolder || canWriteFolder)
                      ? [
                          {
                            label: 'Rename',
                            icon: Pencil,
                            onPress: () => {
                              setRename({ hostId, row: actionTarget })
                              setRenameError('')
                              state.setActionTarget(null)
                            }
                          }
                        ]
                      : []),
                    {
                      label: 'Sleep',
                      icon: Moon,
                      onPress: () => {
                        actions.putWorktreeToSleep(actionTarget)
                        state.setActionTarget(null)
                      }
                    },
                    ...(!isFolder || canWriteFolder
                      ? [
                          {
                            label: actionTarget.unread ? 'Mark read' : 'Mark unread',
                            icon: actionTarget.unread ? BellOff : Bell,
                            onPress: () => {
                              void actions.toggleUnread(actionTarget)
                              state.setActionTarget(null)
                            }
                          }
                        ]
                      : []),
                    ...(mute.muted !== undefined
                      ? [
                          {
                            label: mute.muted ? 'Unmute notifications' : 'Mute notifications',
                            icon: mute.muted ? Bell : BellOff,
                            onPress: () => {
                              state.setActionTarget(null)
                              void mute.toggle().catch((error: unknown) => {
                                state.setActionError(
                                  error instanceof Error
                                    ? error.message
                                    : 'Could not update notifications.'
                                )
                              })
                            }
                          }
                        ]
                      : []),
                    {
                      label: isWorktreePinned(actionTarget, state.pinnedIds) ? 'Unpin' : 'Pin',
                      icon: isWorktreePinned(actionTarget, state.pinnedIds) ? PinOff : Pin,
                      onPress: () => {
                        actions.togglePin(actionTarget)
                        state.setActionTarget(null)
                      }
                    },
                    {
                      label: actionTarget.isArchived === true ? 'Unarchive' : 'Archive',
                      icon: actionTarget.isArchived === true ? ArchiveRestore : Archive,
                      onPress: () => {
                        actions.toggleArchive(actionTarget)
                        state.setActionTarget(null)
                      }
                    },
                    {
                      label: isFolder ? 'Remove workspace' : 'Delete',
                      destructive: true,
                      onPress: () => state.setConfirmDelete(actionTarget),
                      // Like desktop, git can't remove a primary checkout; older hosts omit the flag.
                      ...(actionTarget.isMainWorktree === true
                        ? {
                            disabled: true,
                            hint: "Primary worktree — can't be deleted. Remove the project instead."
                          }
                        : {})
                    }
                  ]
                : []
            }
          >
            {actionTarget ? (
              <WorkspaceDetailsSheet
                row={actionTarget}
                onOpenLink={(url) => {
                  openExternalLink(url)
                  state.setActionTarget(null)
                }}
              />
            ) : null}
          </ActionSheetContent>
        )}
      </BottomDrawer>
      <BottomDrawer visible={tagsRow !== null} onClose={() => setTagging(null)}>
        {tagsRow ? <WorkspaceTagsSheet controller={controller} row={tagsRow} /> : null}
      </BottomDrawer>
      {items ? (
        <MobileWorkspaceItemsPage
          row={items}
          resources={{
            client: itemsOwner?.client ?? null,
            connState: controller.connState,
            pluginsHostId: itemsOwner?.executionHost ? null : hostId
          }}
          onClose={() => setItems(null)}
        />
      ) : null}
      {runs && runs.hostId === hostId ? (
        <LazyMobileLiveRunsPage
          client={actions.ownerForRow(runs.row).client}
          connState={controller.connState}
          workspace={runs.row.worktreeId}
          onClose={() => setRuns(null)}
          onOpenNeedsYou={() => {
            setRuns(null)
            controller.router.push('/needs-you')
          }}
        />
      ) : null}
      {views && views.hostId === hostId ? (
        <LazyMobileSavedViewsPage
          client={actions.ownerForRow(views.row).client}
          connState={controller.connState}
          workspace={views.row.worktreeId}
          onClose={() => setViews(null)}
        />
      ) : null}

      {target ? (
        <TextInputModal
          visible
          title="Rename workspace"
          placeholder="Workspace name"
          message={renameError || undefined}
          inputValue={draftName}
          onChangeInput={setDraftName}
          onSubmit={(value) => void handleRename(value)}
          onCancel={() => setRename(null)}
          submitDisabled={savingRename}
          allowEmpty={target.row.workspaceKind !== 'folder-workspace'}
        />
      ) : null}

      {/* Host remove confirmation */}
      <ConfirmModal
        visible={state.confirmRemoveHost}
        title="Remove Host"
        message={`Remove "${state.hostName}"? You can re-pair later.`}
        confirmLabel="Remove"
        destructive
        onConfirm={() => void actions.handleRemoveHost()}
        onCancel={() => state.setConfirmRemoveHost(false)}
      />

      <NewWorktreeModalController
        ref={state.newWorktreeModalRef}
        routeVisible={showNewWorktree}
        client={client}
        hostId={hostId}
        hostLabelById={state.hostLabelById}
        existingWorktreePaths={existingWorktreePaths}
        existingWorktrees={state.worktrees}
        // The seam, not react-native's `Linking`: this screen is in the tasks page closure, and
        // inside the shell's WebView `openURL` resolves without opening anything.
        openExternalUrl={openExternalLink}
        onVisibleChange={(visible) => {
          state.newWorktreeModalVisibleRef.current = visible
        }}
        onCreated={(worktreeId, worktreeName, warning, executionHost) => {
          void catalog.fetchWorktrees({ allowDuringModal: true })
          actions.navigateFromHostList(
            workspaceRouteHref(
              hostNewWorktreeSessionRoute(hostId, worktreeId, worktreeName, warning),
              executionHost
            )
          )
        }}
        onRouteVisibleChange={actions.setShowNewWorktreeVisible}
      />
    </>
  )
}
