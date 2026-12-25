import { useMemo, useRef } from 'react'
import { hasRuntimeRpcErrorCode } from '../../../src/shared/runtime-rpc-error-code'
import { EDITOR_TAB_UNSAVED_DRAFT_ERROR } from '../../../src/shared/session-tab-close'
import type { RpcFailure } from '../transport/types'
import { createDurableFieldStore } from '../device-store/durable-field-store'
import { pendingSelectionTabId, withoutPendingHandle } from './pending-session-selection'
import { discardClosedChatDraft } from './mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from './mobile-native-chat-scope-key'
import {
  sessionTabClose,
  sessionTerminalClose,
  sessionTerminalRename
} from './mobile-session-write-operations'
import type { MobileSessionTab, Terminal } from './mobile-session-route-types'
import type { MobileSessionContentCreateActionsModel } from './use-mobile-session-content-create-actions'

export function useMobileSessionCloseActions(scope: MobileSessionContentCreateActionsModel) {
  const {
    worktreeId,
    hostId,
    client,
    connState,
    setTerminals,
    terminalsRef,
    setSessionTabs,
    setFileDocs,
    setMarkdownDocs,
    sessionTabsRef,
    reconcileBufferedDraftsRef,
    closedTabTombstonesRef,
    setActiveHandle,
    setActiveSessionTabId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    renameTarget,
    setRenameTarget,
    terminalRefs,
    activeHandleRef,
    activeSessionTabTypeRef,
    pendingSelectionRef,
    pendingBrowserFocusPageIdRef,
    scheduleDelayedAction,
    unsubscribeTerminal,
    subscribeToTerminal,
    fetchTerminals,
    showToast
  } = scope
  const names = useMemo(
    () =>
      createDurableFieldStore<string | null>({
        namespace: 'terminal-name',
        empty: null,
        decode: (value) => (typeof value === 'string' ? value : undefined)
      }),
    []
  )
  const renameScope = renameTarget ? `${hostId}\0${worktreeId}\0${renameTarget.handle}` : null
  const renameDraft = names.useValue(renameScope)
  const renameInFlight = useRef(false)
  function editRenameDraft(value: string): void {
    if (renameScope) {
      names.update(renameScope, () => value)
    }
  }
  // A refused or lost close keeps the tab, so say so rather than leave the tap unanswered.
  function showCloseFailed(error?: RpcFailure['error']) {
    if (hasRuntimeRpcErrorCode(error, EDITOR_TAB_UNSAVED_DRAFT_ERROR)) {
      showToast(
        "Couldn't close the tab. It has unsaved changes on your computer. Save them there first.",
        2400
      )
      return
    }
    showToast(
      error?.code === 'runtime_unavailable'
        ? "Couldn't close the tab. Quirky on your computer is still loading. Try again in a moment."
        : "Couldn't close the tab. Try again.",
      2400
    )
  }
  async function handleRenameTerminal(value: string) {
    if (!renameTarget || !renameScope || renameInFlight.current) {
      return
    }
    if (!client || connState !== 'connected') {
      showToast('Reconnect to rename the terminal. Your name is kept as a draft.', 2400)
      return
    }
    const target = renameTarget
    renameInFlight.current = true

    try {
      const title = value.trim()
      const response = sessionTerminalRename.interpret(
        await sessionTerminalRename.request(client, { terminal: target.handle, title })
      )
      if (response.accepted) {
        setTerminals((prev) => {
          const next = prev.map((terminal) =>
            terminal.handle === target.handle
              ? { ...terminal, title: title || 'Terminal' }
              : terminal
          )
          terminalsRef.current = next
          return next
        })
        scheduleDelayedAction(() => void fetchTerminals(), 300)
        names.update(renameScope, (draft) => (draft?.trim() === title ? null : draft), true)
        setRenameTarget((current) => (current?.handle === target.handle ? null : current))
      } else {
        showToast('Could not rename the terminal. Try again.', 2400)
      }
    } catch {
      showToast('Could not confirm the rename. Check the terminal name before retrying.', 2400)
    } finally {
      renameInFlight.current = false
    }
  }

  async function handleCloseTerminal(target: Terminal) {
    if (!client) {
      return
    }

    try {
      const reply = await sessionTerminalClose.request(client, { terminal: target.handle })
      const response = sessionTerminalClose.interpret(reply)
      if (!response.accepted) {
        showCloseFailed(reply.ok ? undefined : reply.error)
      } else {
        unsubscribeTerminal(target.handle)
        terminalRefs.current.delete(target.handle)
        const next = terminalsRef.current.filter((terminal) => terminal.handle !== target.handle)
        terminalsRef.current = next
        setTerminals(next)
        if (activeHandleRef.current === target.handle) {
          const replacement = next[0] ?? null
          activeHandleRef.current = replacement?.handle ?? null
          pendingSelectionRef.current = replacement
            ? {
                kind: 'terminal',
                handle: replacement.handle,
                tabId: pendingSelectionTabId(pendingSelectionRef.current)
              }
            : withoutPendingHandle(pendingSelectionRef.current)
          setActiveHandle(replacement?.handle ?? null)
          if (replacement) {
            subscribeToTerminal(replacement.handle)
          }
        }
      }
    } catch {
      showCloseFailed()
    }
  }

  async function handleCloseSessionTab(tab: MobileSessionTab) {
    if (!client) {
      return
    }
    try {
      const reply = await sessionTabClose.request(client, {
        worktree: `id:${worktreeId}`,
        tabId: tab.id,
        // Why: a tapped tab close is explicit user intent; older hosts strip
        // the unknown field and keep their legacy behavior.
        reason: 'user'
      })
      const response = sessionTabClose.interpret(reply)
      if (!response.accepted) {
        showCloseFailed(reply.ok ? undefined : reply.error)
      } else {
        if (tab.type === 'markdown') {
          setMarkdownDocs((prev) => {
            const doc = prev.get(tab.id)
            if (!doc || (doc.status === 'ready' && doc.isDirty)) {
              return prev
            }
            const next = new Map(prev)
            next.delete(tab.id)
            return next
          })
        }
        if (tab.type === 'file') {
          setFileDocs((prev) => {
            if (!prev.has(tab.id)) {
              return prev
            }
            const next = new Map(prev)
            next.delete(tab.id)
            return next
          })
        }
        if (tab.type === 'terminal' || tab.type === 'agent-session') {
          const draftKey = mobileNativeChatScopeKey(hostId, worktreeId, tab.id)
          if (draftKey) {
            discardClosedChatDraft(draftKey)
          }
        }
        const remainingTabs = sessionTabsRef.current.filter((candidate) => candidate.id !== tab.id)
        reconcileBufferedDraftsRef.current(sessionTabsRef.current, remainingTabs)
        if (tab.type === 'browser' && tab.browserPageId === pendingBrowserFocusPageIdRef.current) {
          pendingBrowserFocusPageIdRef.current = null
        }
        if (tab.type === 'terminal' && typeof tab.terminal === 'string') {
          const terminalHandle = tab.terminal
          unsubscribeTerminal(terminalHandle)
          terminalRefs.current.delete(terminalHandle)
        }
        sessionTabsRef.current = remainingTabs
        setSessionTabs(remainingTabs)
        // Why: tombstone the closed tab and rely on the snapshot, not a blind refetch that often re-added the not-yet-closed tab.
        closedTabTombstonesRef.current.set(tab.id, Date.now() + 10_000)
        // Why: bulk close re-activates the anchor before awaiting each close;
        // the render-synced ref sees that switch while this closure would not,
        // so comparing against the ref keeps the anchor from being nulled out.
        if (activeSessionTabIdRef.current === tab.id || remainingTabs.length === 0) {
          activeSessionTabTypeRef.current = null
          selectedSessionTabIdRef.current = null
          activeSessionTabIdRef.current = null
          setActiveSessionTabId(null)
          activeHandleRef.current = null
          setActiveHandle(null)
        }
      }
    } catch {
      showCloseFailed()
    }
  }
  return {
    handleRenameTerminal,
    renameDraft,
    editRenameDraft,
    handleCloseTerminal,
    handleCloseSessionTab
  }
}

export type MobileSessionCloseActionsModel = MobileSessionContentCreateActionsModel &
  ReturnType<typeof useMobileSessionCloseActions>
