import { useCallback } from 'react'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from '../../../src/shared/sidebar-inputs-switch'
import type { useRouter } from 'expo-router'
import { floatingWorkspaceSessionPath } from '../session/floating-workspace'
import { parseWorkspaceKey } from '../../../src/shared/workspace-scope'
import {
  FOLDER_ARCHIVE_NOT_EXECUTED,
  FOLDER_ARCHIVE_UNCONFIRMED,
  FOLDER_ARCHIVE_UNSUPPORTED
} from '../../../src/shared/rpc-contract/folder-archive-review'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import { savePinnedIds } from '../storage/preferences'
import type { useForgetHostClient } from '../transport/host-client-hooks'
import { removeHostAndCloseClient } from '../transport/host-removal-lifecycle'
import { isPageHostRemovalUnavailable } from '../transport/page-host-removal-refusal'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { setHostRouteNewWorktreeVisible } from '../host-route-action-state'
import { leaveHostRoute } from '../host-route-exit'
import { getWorktreeRowIdentity, removeWorktreeRow } from '../worktree/worktree-host-row-identity'
import { isWorktreePinned, type Worktree } from '../worktree/workspace-list-sections'
import {
  worktreeActivate,
  worktreeArchiveWrite,
  worktreePinWrite,
  worktreeRemove,
  worktreeSleep
} from './host-screen-operations'
import type { HostScreenState } from './use-host-screen-state'
import {
  archiveDeleteOptions,
  type ArchiveDeleteReview,
  dirtyWorktreeRemovalError,
  type DirtyWorktreeRemoval,
  folderWorkspaceDelete,
  folderWorkspaceUpdate,
  reviewedFolderArchiveRemoval,
  worktreeUnreadWrite,
  workspaceRowOwner
} from './workspace-row-operations'

export function useHostWorktreeActions(args: {
  client: RpcClient | null
  connState: ConnectionState
  embedded: boolean
  fetchWorktrees: (options?: { allowDuringModal?: boolean }) => Promise<void>
  forgetHostClient: ReturnType<typeof useForgetHostClient>
  hostId: string | undefined
  hostCapabilities?: readonly string[]
  pathname: string
  router: ReturnType<typeof useRouter>
  state: HostScreenState
}) {
  const {
    client,
    connState,
    embedded,
    fetchWorktrees,
    forgetHostClient,
    hostId,
    hostCapabilities,
    pathname,
    router,
    state
  } = args
  const {
    newWorktreeModalRef,
    newWorktreeModalVisibleRef,
    pinnedIds,
    setActionError,
    setConfirmRemoveHost,
    setLastKnownWorktrees,
    setOptimisticActiveWorktreeIdentity,
    setPinnedIds,
    setRouteActionState,
    setSleptIds,
    setWorktrees,
    worktrees
  } = state

  const ownerForRow = useCallback(
    (item: Worktree) =>
      workspaceRowOwner(client, hostCapabilities ?? [], item, state.repoHostIdByRepoId),
    [client, hostCapabilities, state.repoHostIdByRepoId]
  )

  const updateFolder = useCallback(
    async (
      item: Worktree,
      updates: {
        name?: string
        isPinned?: boolean
        isArchived?: boolean
        isUnread?: boolean
        unreadSource?: 'user'
      }
    ): Promise<void> => {
      const scope = parseWorkspaceKey(item.worktreeId)
      const owner = ownerForRow(item)
      if (scope?.type !== 'folder' || !owner.client || connState !== 'connected') {
        throw new Error('Reconnect to this workspace’s host before changing it.')
      }
      folderWorkspaceUpdate.interpret(
        await folderWorkspaceUpdate.request(
          owner.client,
          {
            folderWorkspaceId: scope.folderWorkspaceId,
            updates
          },
          { failWhenDisconnected: true }
        )
      )
      void fetchWorktrees()
    },
    [connState, fetchWorktrees, ownerForRow]
  )

  const toggleUnread = useCallback(
    async (item: Worktree) => {
      const owner = ownerForRow(item)
      if (!owner.client || connState !== 'connected') {
        setActionError('Reconnect to this workspace’s host before changing its read state.')
        return
      }
      const isUnread = !item.unread
      const updates = { isUnread, ...(isUnread ? { unreadSource: 'user' as const } : {}) }
      try {
        if (item.workspaceKind === 'folder-workspace') {
          await updateFolder(item, updates)
        } else {
          worktreeUnreadWrite.interpret(
            await worktreeUnreadWrite.request(
              owner.client,
              {
                worktree: `id:${item.worktreeId}`,
                ...updates
              },
              { failWhenDisconnected: true }
            )
          )
          void fetchWorktrees()
        }
      } catch (error) {
        setActionError(error instanceof Error ? error.message : 'Could not change the read state.')
      }
    },
    [connState, fetchWorktrees, ownerForRow, setActionError, updateFolder]
  )

  const leaveHost = useCallback(() => {
    leaveHostRoute(router)
  }, [router])

  const openNewWorktreeModal = useCallback(() => {
    const modal = newWorktreeModalRef.current
    if (!modal) {
      return
    }
    newWorktreeModalVisibleRef.current = true
    modal.open()
  }, [])

  const setShowNewWorktreeVisible = useCallback((visible: boolean) => {
    setRouteActionState((current) => setHostRouteNewWorktreeVisible(current, visible))
  }, [])

  const updateLocalPins = useCallback(
    (worktreeId: string, pinned: boolean) => {
      // Switch point: a feed-built list keeps no pin cache of its own.
      if (QUIRKY_SIDEBAR_INPUTS_IS_MAIN) {
        return
      }
      setPinnedIds((prev) => {
        const next = new Set(prev)
        if (pinned) {
          next.add(worktreeId)
        } else {
          next.delete(worktreeId)
        }
        if (hostId) {
          void savePinnedIds(hostId, next)
        }
        return next
      })
    },
    [hostId]
  )

  const togglePin = useCallback(
    (item: Worktree) => {
      const { worktreeId } = item
      const owner = ownerForRow(item)
      if (!owner.client || connState !== 'connected') {
        return
      }
      const identity = getWorktreeRowIdentity(item)
      const worktree = worktrees.find((row) => getWorktreeRowIdentity(row) === identity)
      const currentlyPinned = worktree
        ? isWorktreePinned(worktree, pinnedIds)
        : pinnedIds.has(worktreeId)
      const newPinned = !currentlyPinned
      if (item.workspaceKind === 'folder-workspace') {
        void updateFolder(item, { isPinned: newPinned }).catch((error: unknown) => {
          setActionError(error instanceof Error ? error.message : 'Could not change this pin.')
        })
        return
      }

      setWorktrees((prev) =>
        prev.map((w) =>
          getWorktreeRowIdentity(w) === identity ? { ...w, isPinned: newPinned } : w
        )
      )
      setLastKnownWorktrees((prev) =>
        prev.map((w) =>
          getWorktreeRowIdentity(w) === identity ? { ...w, isPinned: newPinned } : w
        )
      )

      updateLocalPins(worktreeId, newPinned)

      void worktreePinWrite
        .request(
          owner.client,
          {
            worktree: `id:${worktreeId}`,
            isPinned: newPinned
          },
          { failWhenDisconnected: true }
        )
        .catch(() => {})
    },
    [connState, ownerForRow, worktrees, pinnedIds, updateLocalPins, setActionError, updateFolder]
  )

  const toggleArchive = useCallback(
    (item: Worktree) => {
      const { worktreeId } = item
      const newArchived = item.isArchived !== true
      const owner = ownerForRow(item)
      if (!owner.client || connState !== 'connected') {
        return
      }
      if (item.workspaceKind === 'folder-workspace') {
        void updateFolder(item, { isArchived: newArchived }).catch((error: unknown) => {
          setActionError(
            error instanceof Error ? error.message : 'Could not change this archive state.'
          )
        })
        return
      }
      const identity = getWorktreeRowIdentity(item)
      const setArchived = (list: Worktree[]) =>
        list.map((w) =>
          getWorktreeRowIdentity(w) === identity ? { ...w, isArchived: newArchived } : w
        )
      setWorktrees(setArchived)
      setLastKnownWorktrees(setArchived)

      void worktreeArchiveWrite
        .request(
          owner.client,
          {
            worktree: `id:${worktreeId}`,
            isArchived: newArchived
          },
          { failWhenDisconnected: true }
        )
        .catch(() => {})
    },
    [connState, ownerForRow, setActionError, updateFolder]
  )

  const putWorktreeToSleep = useCallback(
    (item: Worktree) => {
      const owner = ownerForRow(item)
      if (!owner.client || connState !== 'connected') {
        return
      }
      setSleptIds((prev) => new Set(prev).add(getWorktreeRowIdentity(item)))
      void worktreeSleep
        .request(
          owner.client,
          { worktree: `id:${item.worktreeId}` },
          { failWhenDisconnected: true }
        )
        .catch(() => null)
    },
    [connState, ownerForRow, setSleptIds]
  )

  const handleDeleteWorktree = useCallback(
    async (
      item: Worktree,
      review?: ArchiveDeleteReview | null,
      dirtyConfirmationToken?: string
    ): Promise<DirtyWorktreeRemoval | undefined> => {
      const owner = ownerForRow(item)
      if (!owner.client || connState !== 'connected') {
        setActionError('Reconnect to this workspace’s host to remove it.')
        return
      }
      const scope = parseWorkspaceKey(item.worktreeId)
      const { options, timeoutMs } = archiveDeleteOptions(review)
      const folderArchive = review && review.kind !== 'git' && review.script ? review : null
      try {
        if (folderArchive) {
          const proof = folderArchive.folderProof
          if (!proof) {
            setActionError(FOLDER_ARCHIVE_UNSUPPORTED)
            return
          }
          const reply = await reviewedFolderArchiveRemoval.request(
            owner.client,
            {
              ...proof,
              approvedHash: folderArchive.hash,
              workspace:
                scope?.type === 'folder'
                  ? { kind: 'group-folder', id: scope.folderWorkspaceId }
                  : { kind: 'folder', id: item.worktreeId }
            },
            { timeoutMs, failWhenDisconnected: true }
          )
          if (!reply.ok) {
            setActionError(reply.error.message)
            return
          }
          if (reply._meta?.runtimeId !== proof.runtimeId) {
            setActionError(FOLDER_ARCHIVE_UNCONFIRMED)
            return
          }
          const receipt = reviewedFolderArchiveRemoval.interpret(reply)
          if (receipt.folderArchiveExecution === 'not-executed') {
            setActionError(FOLDER_ARCHIVE_NOT_EXECUTED)
          } else if (
            receipt.folderArchiveExecution !== 'completed' ||
            receipt.archiveHookRan !== true
          ) {
            setActionError(FOLDER_ARCHIVE_UNCONFIRMED)
          }
        } else if (scope?.type === 'folder') {
          folderWorkspaceDelete.interpret(
            await folderWorkspaceDelete.request(
              owner.client,
              { folderWorkspaceId: scope.folderWorkspaceId },
              { timeoutMs, failWhenDisconnected: true }
            )
          )
        } else {
          const reply = await worktreeRemove.request(
            owner.client,
            {
              worktree: `id:${item.worktreeId}`,
              ...(dirtyConfirmationToken ? { force: true, dirtyConfirmationToken } : {}),
              ...(item.hostId ? { hostId: owner.hostId } : {}),
              ...options
            },
            { timeoutMs, failWhenDisconnected: true }
          )
          if (!reply.ok) {
            const dirty = dirtyWorktreeRemovalError.safeParse(reply.error)
            if (dirty.success) {
              return dirty.data.data
            }
            const { code, message } = reply.error
            // Older hosts may flatten the porcelain status into the generic Git removal error.
            const legacyRemovalError =
              (code === 'runtime_error' && message.startsWith('Failed to delete worktree at ')) ||
              /uncommitted or untracked changes|contains modified or untracked files/i.test(message)
            setActionError(
              legacyRemovalError
                ? `${message}\nReview the workspace in the desktop app before deleting it.`
                : message
            )
            return
          }
          if (!worktreeRemove.interpret(reply).accepted) {
            setActionError(
              'Could not confirm workspace removal. Refresh the workspace list before retrying.'
            )
            return
          }
        }
        const removeFromList = (list: Worktree[]) => removeWorktreeRow(list, item)
        setWorktrees(removeFromList)
        setLastKnownWorktrees(removeFromList)
      } catch (error) {
        setActionError(
          folderArchive
            ? FOLDER_ARCHIVE_UNCONFIRMED
            : error instanceof Error
              ? error.message
              : 'Could not confirm workspace removal.'
        )
      } finally {
        void fetchWorktrees()
      }
    },
    [connState, fetchWorktrees, ownerForRow, setActionError, setLastKnownWorktrees, setWorktrees]
  )

  const handleRemoveHost = useCallback(async () => {
    if (!hostId) {
      return
    }
    try {
      await removeHostAndCloseClient(hostId, forgetHostClient)
      leaveHost()
    } catch (error) {
      if (isPageHostRemovalUnavailable(error)) {
        // Neither the confirm nor "try again": on the page removal is refused, not failed, so
        // re-offering the control would be advice that cannot work anywhere in this document.
        setActionError(error.message)
        return
      }
      // Why: removal can fail while still paired; re-open confirm (ConfirmModal closes on confirm).
      setConfirmRemoveHost(true)
      // Not `Alert.alert`: it is a silent no-op in React Native Web, so inside the shell's page
      // this failure had no surface at all. And not the identity error either: that one is an
      // early return over the whole screen with nothing to dismiss it, so a removal that failed
      // once would cost the list, the header and the confirm this line is asking to re-open.
      setActionError('Could not remove host. Please try again.')
    }
  }, [hostId, leaveHost, forgetHostClient, setActionError, setConfirmRemoveHost])

  const navigateFromHostList = useCallback(
    (target: string, selectPane = false) => {
      if (!embedded) {
        router.push(target)
        return
      }
      if (!selectPane && pathname === (target.split('?')[0] ?? target)) {
        return
      }
      if (pathname === `/h/${hostId}`) {
        router.push(target)
        return
      }
      router.replace(target)
    },
    [embedded, hostId, pathname, router]
  )

  const openWorktreeSession = useCallback(
    (item: Worktree, paneKey?: string) => {
      const owner = ownerForRow(item)
      if (owner.executionHost === null) {
        setActionError(
          'This phone cannot reach the workspace’s server through the paired computer.'
        )
        return
      }
      // Switch point: a feed-built list highlights only what the desktop has open.
      if (!QUIRKY_SIDEBAR_INPUTS_IS_MAIN) {
        setOptimisticActiveWorktreeIdentity(getWorktreeRowIdentity(item))
      }
      if (owner.client && connState === 'connected') {
        void worktreeActivate
          .request(owner.client, {
            worktree: `id:${item.worktreeId}`,
            notifyClients: false,
            navigation: 'caller'
          })
          .catch(() => null)
      }
      // `?? ''` and not a cast: the hook takes `hostId` optional and every other member guards it,
      // so an absent one builds `/h//session/...` — a pathname the shell's segment rule refuses —
      // rather than the string "undefined", which it would accept as a host named undefined.
      const pane = paneKey ? `&paneKey=${encodeURIComponent(paneKey)}` : ''
      const target = `/h/${encodeURIComponent(hostId ?? '')}/session/${encodeURIComponent(item.worktreeId)}?name=${encodeURIComponent(item.displayName || item.repo)}${pane}`
      navigateFromHostList(workspaceRouteHref(target, owner.executionHost), Boolean(paneKey))
    },
    [
      connState,
      hostId,
      navigateFromHostList,
      ownerForRow,
      setActionError,
      setOptimisticActiveWorktreeIdentity
    ]
  )

  const openFloatingWorkspace = useCallback(() => {
    // Why: no worktree.activate here — the floating sentinel has no worktree
    // record; session.tabs.list hydrates its host-owned tabs on open.
    navigateFromHostList(floatingWorkspaceSessionPath(hostId))
  }, [hostId, navigateFromHostList])

  return {
    handleDeleteWorktree,
    handleRemoveHost,
    leaveHost,
    navigateFromHostList,
    openFloatingWorkspace,
    openNewWorktreeModal,
    openWorktreeSession,
    setShowNewWorktreeVisible,
    ownerForRow,
    toggleUnread,
    updateFolder,
    putWorktreeToSleep,
    toggleArchive,
    togglePin
  }
}

export type HostWorktreeActions = ReturnType<typeof useHostWorktreeActions>
