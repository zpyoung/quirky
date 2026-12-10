import { useRef, useState } from 'react'
import { useDurableTextOverride } from '../device-store/use-durable-text-override'
import { TextInputModal } from '../components/TextInputModal'
import type { Worktree } from '../worktree/workspace-list-sections'
import { worktreeRenameWrite } from './host-screen-operations'
import { openExternalLink } from '../platform/external-link'
import { Pressable, Text, View } from 'react-native'
import { Archive, ArchiveRestore, Moon, Pencil, Pin, PinOff } from 'lucide-react-native'
import { buildWorktreeNavigationActions } from '../agent-history/worktree-navigation-actions'
import { ActionSheetContent } from '../components/ActionSheetModal'
import { BottomDrawer } from '../components/BottomDrawer'
import { ConfirmModal } from '../components/ConfirmModal'
import { NewWorktreeModalController } from '../components/NewWorktreeModalController'
import { hostNewWorktreeSessionRoute } from '../host-route-action-state'
import { isWorktreePinned } from '../worktree/workspace-list-sections'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { hostScreenStyles as styles } from './host-screen-styles'
import { WorkspaceOptionsSheet } from './workspace-options-sheet'
import { WorkspaceDetailsSheet } from './workspace-details-sheet'
import type { HostScreenController } from './use-host-screen-controller'

export function HostScreenOverlays({ controller }: { controller: HostScreenController }) {
  useMobileColorScheme()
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
  const handleRename = async (displayName: string): Promise<void> => {
    if (!target || writingRename.current) {
      return
    }
    if (!client || controller.connState !== 'connected') {
      setRenameError('Reconnect to rename the workspace. Your name is kept as a draft.')
      return
    }
    setRenameError('')
    writingRename.current = true
    setSavingRename(true)
    try {
      if (displayName !== oldName) {
        const reply = await worktreeRenameWrite.request(client, {
          worktree: `id:${target.row.worktreeId}`,
          displayName
        })
        if (!worktreeRenameWrite.interpret(reply).accepted) {
          setRenameError('Could not rename the workspace. Try again.')
          return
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
        onClose={() => {
          state.setConfirmDelete(null)
          state.setActionTarget(null)
        }}
      >
        {state.confirmDelete ? (
          <View>
            <View style={styles.confirmContent}>
              <Text style={styles.confirmTitle}>Delete Worktree</Text>
              <Text style={styles.confirmMessage}>
                Delete "{state.confirmDelete.displayName || state.confirmDelete.repo}" (
                {state.confirmDelete.branch})?
              </Text>
            </View>
            <View style={styles.confirmButtons}>
              <Pressable
                style={({ pressed }) => [
                  styles.confirmBtn,
                  styles.confirmBtnCancel,
                  pressed && styles.confirmBtnPressed
                ]}
                onPress={() => state.setConfirmDelete(null)}
              >
                <Text style={styles.confirmBtnCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.confirmBtn,
                  styles.confirmBtnDestructive,
                  pressed && styles.confirmBtnPressed
                ]}
                onPress={() => {
                  if (state.confirmDelete) {
                    void actions.handleDeleteWorktree(state.confirmDelete)
                  }
                  state.setConfirmDelete(null)
                  state.setActionTarget(null)
                }}
              >
                <Text style={styles.confirmBtnDestructiveText}>Delete</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <ActionSheetContent
            actions={
              actionTarget
                ? [
                    ...buildWorktreeNavigationActions({
                      hostId,
                      worktreeId: actionTarget.worktreeId,
                      worktreeName: actionTarget.displayName || actionTarget.repo,
                      hostCapabilities,
                      navigate: actions.navigateFromHostList,
                      onDone: () => state.setActionTarget(null)
                    }),
                    ...(hostId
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
                      label: 'Delete',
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
          allowEmpty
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
        onCreated={(worktreeId, worktreeName, warning) => {
          void catalog.fetchWorktrees({ allowDuringModal: true })
          actions.navigateFromHostList(
            hostNewWorktreeSessionRoute(hostId, worktreeId, worktreeName, warning)
          )
        }}
        onRouteVisibleChange={actions.setShowNewWorktreeVisible}
      />
    </>
  )
}
