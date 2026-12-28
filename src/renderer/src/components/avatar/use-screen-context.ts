import { useCallback, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { formatScreenContextEnvelope } from '../../../../shared/avatar/avatar-envelopes'
import type { ScreenContext } from '../../../../shared/avatar/avatar-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { getActiveSidebarWorkspaceId, parseWorkspaceKey } from '../../../../shared/workspace-scope'
import {
  getConnectionExecutionHostId,
  isUnresolvedOwnerHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host'
import { selectExecutionHostDisplayLabel } from '@/lib/execution-host-display-label'
import { translate } from '@/i18n/i18n'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'

const WINDOW_ID_KEY = 'quirky.avatar.windowId'
let windowId: string | null = null

/** A stable id for this window, kept across reloads of the same window. */
function currentWindowId(): string {
  if (windowId !== null) {
    return windowId
  }
  try {
    windowId = window.sessionStorage.getItem(WINDOW_ID_KEY)
    if (windowId === null) {
      windowId = createBrowserUuid()
      window.sessionStorage.setItem(WINDOW_ID_KEY, windowId)
    }
  } catch {
    windowId = createBrowserUuid()
  }
  return windowId
}

function baseName(relativePath: string): string {
  return relativePath.split('/').pop() || relativePath
}

/** The flat facts a screen context is built from, so a store selector can compare them shallowly. */
export type ScreenFacts = {
  view: string
  worktreeId: string | null
  hostId: string | null
  hostLabel?: string | null
  worktreeName: string | null
  repoName: string | null
  tabType: string | null
  tabId: string | null
  filePath: string | null
  fileMode: string | null
}

function readScreenFacts(state: AppState): ScreenFacts {
  // Global selection belongs to the underlying workspace, not the floating overlay.
  const activeWorkspaceId = getActiveSidebarWorkspaceId(
    state.activeWorkspaceKey ?? null,
    state.activeWorktreeId
  )
  const worktreeId =
    state.activeView === 'terminal' && activeWorkspaceId !== FLOATING_TERMINAL_WORKTREE_ID
      ? activeWorkspaceId
      : null
  const hostId = worktreeId ? (state.activeWorkspaceExecutionHostId ?? null) : null
  const parsedHost =
    hostId && !isUnresolvedOwnerHostId(hostId) ? parseExecutionHostId(hostId) : null
  const scope = worktreeId ? parseWorkspaceKey(worktreeId) : null
  const folder =
    scope?.type === 'folder'
      ? state.folderWorkspaces?.find(
          (candidate) =>
            candidate.id === scope.folderWorkspaceId &&
            (candidate.executionHostId ?? getConnectionExecutionHostId(candidate.connectionId)) ===
              (hostId ?? 'local')
        )
      : undefined
  const worktree =
    worktreeId && scope?.type !== 'folder'
      ? state.getKnownWorktreeById(worktreeId, parsedHost?.id)
      : undefined
  const repo = worktree
    ? state.repos.find((candidate) => candidate.id === worktree.repoId)
    : undefined
  const tabId = worktreeId ? state.activeTabId : null
  const openFile =
    worktreeId && state.activeTabType === 'editor' && state.activeFileId
      ? state.openFiles.find((file) => file.id === state.activeFileId)
      : undefined
  return {
    view: state.activeView,
    worktreeId,
    hostId,
    hostLabel:
      hostId && parsedHost && parsedHost.kind !== 'local'
        ? selectExecutionHostDisplayLabel(state, parsedHost.id)
        : null,
    worktreeName: folder?.name ?? worktree?.displayName ?? null,
    repoName: repo?.displayName ?? null,
    tabType: tabId ? state.activeTabType : null,
    tabId,
    filePath: openFile?.relativePath ?? null,
    fileMode: openFile?.mode ?? null
  }
}

function fileLabel(facts: ScreenFacts): string | null {
  if (facts.filePath === null) {
    return null
  }
  const name = baseName(facts.filePath)
  return facts.fileMode === null || facts.fileMode === 'edit' ? name : `${name} ${facts.fileMode}`
}

/** The view's name as the app shows it; a view this build doesn't know keeps its key. */
function viewLabel(view: string): string {
  switch (view) {
    case 'terminal':
      return translate('components.avatar.context.home', 'Home')
    case 'settings':
      return translate('components.avatar.context.view.settings', 'Settings')
    case 'tasks':
      return translate('components.avatar.context.view.tasks', 'Tasks')
    case 'automations':
      return translate('components.avatar.context.view.automations', 'Automations')
    case 'space':
      return translate('components.avatar.context.view.space', 'Space')
    case 'skills':
      return translate('components.avatar.context.view.skills', 'Skills')
    case 'mobile':
      return translate('components.avatar.context.view.mobile', 'Quirky Mobile')
    case 'heimdall':
      return translate('components.avatar.context.view.heimdall', 'Heimdall')
    case 'avatar-rules':
      return translate('components.avatar.context.view.avatarRules', 'Avatar rules')
    default:
      return view
  }
}

/** What this window shows, as the avatar reads it. Never file contents or selected text. */
export function buildScreenContext(facts: ScreenFacts, id: string): ScreenContext {
  const workspaceLabel =
    facts.worktreeId === null
      ? ''
      : [facts.worktreeName, facts.repoName, fileLabel(facts) ?? facts.tabType]
          .filter((part): part is string => Boolean(part))
          .join(' · ')
  return {
    windowId: id,
    label: [facts.hostLabel, workspaceLabel || viewLabel(facts.view)].filter(Boolean).join(' / '),
    view: facts.view,
    worktreeId: facts.worktreeId,
    hostId: facts.hostId,
    tab: facts.tabType && facts.tabId ? { type: facts.tabType, id: facts.tabId } : null,
    file:
      facts.filePath && facts.fileMode
        ? { relativePath: facts.filePath, mode: facts.fileMode }
        : null
  }
}

/** This window's screen context, rebuilt as you move around. */
export function useScreenContext(): ScreenContext {
  const facts = useAppStore(useShallow(readScreenFacts))
  return buildScreenContext(facts, currentWindowId())
}

/** The context the next send carries: null after you clear the chip, until that send or a move to another screen. */
export type NextSendScreenContext = {
  context: ScreenContext | null
  clear: () => void
  /** The envelope to prepend to the message being sent, then shows the chip again. */
  takeEnvelope: () => string | null
  /** Read without consuming, so a refused send does not reset a cleared suggestion. */
  peekEnvelope: () => string | null
}

export function useNextSendScreenContext(): NextSendScreenContext {
  const context = useScreenContext()
  const key = JSON.stringify(context)
  const [clearedKey, setClearedKey] = useState<string | null>(null)
  const shown = clearedKey === key ? null : context
  const shownRef = useRef(shown)
  const contextRef = useRef(context)
  shownRef.current = shown
  contextRef.current = context
  const clear = useCallback(() => {
    shownRef.current = null
    setClearedKey(key)
  }, [key])
  const peekEnvelope = useCallback(() => {
    const current = shownRef.current
    return current ? formatScreenContextEnvelope(current) : null
  }, [])
  const takeEnvelope = useCallback(() => {
    const envelope = peekEnvelope()
    // Keep sequential sends correct even before React commits the restored chip.
    shownRef.current = contextRef.current
    setClearedKey(null)
    return envelope
  }, [peekEnvelope])
  return { context: shown, clear, takeEnvelope, peekEnvelope }
}
