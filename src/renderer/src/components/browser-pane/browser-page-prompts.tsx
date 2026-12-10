import { useEffect } from 'react'
import type {
  BrowserLocalPagePrompt,
  BrowserPagePromptAnswer,
  BrowserPagePromptDetails,
  BrowserPagePromptKind,
  BrowserPagePromptRequest
} from '../../../../shared/browser-page-prompt'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/components/confirmation-dialog-context'
import {
  refreshBrowserWorkspaceOwner,
  resolveBrowserWorkspaceOwner,
  type BrowserWorkspaceOwner
} from '@/lib/browser-workspace-source-resolution'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { isBrowserGuestShown, onBrowserGuestShownChange } from './host-guest/browser-guest-activity'
import { updateHeldBrowserPagePrompt } from './browser-page-prompt-held-state'
import { externalAppPrompt } from './browser-external-app-prompt'
import { httpAuthPrompt } from './browser-http-auth-prompt'
import { javaScriptDialogPrompt } from './browser-javascript-dialog-prompt'
import { sitePermissionPrompt } from './browser-site-permission-prompt'

/** How the window asks one kind of page prompt. */
export type BrowserPagePromptHandler<K extends BrowserPagePromptKind> = {
  /** Resolves the user's answer; null when they decline or dismiss it, or `signal` aborts. */
  ask: (
    confirm: ConfirmationDialogContextValue,
    details: BrowserPagePromptDetails<K>,
    signal: AbortSignal
  ) => Promise<BrowserPagePromptAnswer<K> | null>
  /** The user said yes but Quirky could not carry it out. */
  onFailed?: (details: BrowserPagePromptDetails<K>) => void
}

const PROMPT_HANDLERS: { [K in BrowserPagePromptKind]: BrowserPagePromptHandler<K> } = {
  'external-app': externalAppPrompt,
  'http-auth': httpAuthPrompt,
  'javascript-dialog': javaScriptDialogPrompt,
  'site-permission': sitePermissionPrompt
}

/** Asks a page prompt the way this window does; streamed server pages ask through it too. */
export function askBrowserPagePrompt<K extends BrowserPagePromptKind>(
  confirm: ConfirmationDialogContextValue,
  request: BrowserPagePromptRequest<K>,
  signal: AbortSignal
): Promise<BrowserPagePromptAnswer<K> | null> {
  const handler: BrowserPagePromptHandler<K> = PROMPT_HANDLERS[request.kind]
  return handler.ask(confirm, request.details, signal)
}

export function reportBrowserPagePromptFailed<K extends BrowserPagePromptKind>(
  request: BrowserPagePromptRequest<K>
): void {
  const handler: BrowserPagePromptHandler<K> = PROMPT_HANDLERS[request.kind]
  handler.onFailed?.(request.details)
}

type PendingLocalPrompt = {
  request: BrowserLocalPagePrompt
  heldWorktreeId: string | null | undefined
  showing: AbortController | null
}

type PagePrompts = {
  owner: BrowserWorkspaceOwner | null
  prompts: Set<PendingLocalPrompt>
}

function updatePromptBadge(entry: PendingLocalPrompt, worktreeId: string | null | undefined): void {
  const { browserPageId } = entry.request
  if (browserPageId) {
    const previous = entry.heldWorktreeId
    entry.heldWorktreeId = worktreeId
    updateHeldBrowserPagePrompt(browserPageId, previous, worktreeId)
  }
}

function canShowPagePrompt(
  state: AppState,
  pageId: string,
  owner: BrowserWorkspaceOwner | null
): boolean {
  if (!isBrowserGuestShown(pageId)) {
    return false
  }
  if (!owner) {
    return true
  }
  const { worktreeId, workspaceId } = owner
  const groups = state.groupsByWorktree[worktreeId]
  if (!groups || groups.length <= 1) {
    return true
  }
  const focusedGroupId = state.activeGroupIdByWorktree[worktreeId]
  const focusedGroup = groups.find((group) => group.id === focusedGroupId)
  if (!focusedGroup) {
    return true
  }
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (candidate) => candidate.contentType === 'browser' && candidate.entityId === workspaceId
  )
  return !tab || (tab.groupId === focusedGroup.id && tab.id === focusedGroup.activeTabId)
}

function didWorktreeSplitLayoutChange(
  state: AppState,
  prev: AppState,
  worktreeId: string
): boolean {
  return (
    state.activeGroupIdByWorktree[worktreeId] !== prev.activeGroupIdByWorktree[worktreeId] ||
    state.groupsByWorktree[worktreeId] !== prev.groupsByWorktree[worktreeId] ||
    state.unifiedTabsByWorktree[worktreeId] !== prev.unifiedTabsByWorktree[worktreeId]
  )
}

async function answerPrompt<K extends BrowserPagePromptKind>(
  confirm: ConfirmationDialogContextValue,
  request: BrowserPagePromptRequest<K>,
  signal: AbortSignal,
  stopTracking: () => void
): Promise<void> {
  let answer: BrowserPagePromptAnswer<K> | null
  try {
    answer = await askBrowserPagePrompt(confirm, request, signal)
  } finally {
    if (!signal.aborted) {
      stopTracking()
    }
  }
  if (signal.aborted) {
    return
  }
  const result = await window.api.browser.respondPagePrompt({
    requestId: request.requestId,
    answer
  })
  if (result === 'failed') {
    reportBrowserPagePromptFailed(request)
  }
}

export function subscribeBrowserPagePrompts(confirm: ConfirmationDialogContextValue): () => void {
  const browser = window.api?.browser
  if (typeof browser?.onPagePromptRequest !== 'function') {
    return () => {}
  }
  const pending = new Map<string, PendingLocalPrompt>()
  const pendingPages = new Map<string, PagePrompts>()
  let stopWatching: (() => void) | null = null

  const removePending = (entry: PendingLocalPrompt): void => {
    pending.delete(entry.request.requestId)
    const { browserPageId } = entry.request
    if (!browserPageId) {
      return
    }
    const page = pendingPages.get(browserPageId)
    if (page?.prompts.delete(entry) && page.prompts.size === 0) {
      pendingPages.delete(browserPageId)
      if (pendingPages.size === 0) {
        stopWatching?.()
        stopWatching = null
      }
    }
  }

  const show = (entry: PendingLocalPrompt): void => {
    if (entry.showing) {
      return
    }
    const showing = new AbortController()
    entry.showing = showing
    updatePromptBadge(entry, undefined)
    void answerPrompt(confirm, entry.request, showing.signal, () => removePending(entry))
  }

  const reconcilePage = (pageId: string, page: PagePrompts, state: AppState): void => {
    const canShow = canShowPagePrompt(state, pageId, page.owner)
    const worktreeId = page.owner?.worktreeId ?? null
    for (const entry of page.prompts) {
      if (canShow) {
        show(entry)
      } else {
        const showing = entry.showing
        entry.showing = null
        updatePromptBadge(entry, worktreeId)
        // Why: leaving a page dismisses its modal without declining on the user's behalf.
        showing?.abort()
      }
    }
  }

  const watchPages = (): (() => void) => {
    const stopGuest = onBrowserGuestShownChange((pageId) => {
      const page = pendingPages.get(pageId)
      if (page) {
        reconcilePage(pageId, page, useAppStore.getState())
      }
    })
    const stopStore = useAppStore.subscribe((state, prev) => {
      if (
        state.browserTabsByWorktree === prev.browserTabsByWorktree &&
        state.browserPagesByWorkspace === prev.browserPagesByWorkspace &&
        state.activeGroupIdByWorktree === prev.activeGroupIdByWorktree &&
        state.groupsByWorktree === prev.groupsByWorktree &&
        state.unifiedTabsByWorktree === prev.unifiedTabsByWorktree
      ) {
        return
      }
      for (const [pageId, page] of pendingPages) {
        const owner = refreshBrowserWorkspaceOwner(state, prev, page.owner, pageId)
        const ownerChanged = owner !== page.owner
        page.owner = owner
        if (
          ownerChanged ||
          (owner &&
            didWorktreeSplitLayoutChange(state, prev, owner.worktreeId) &&
            isBrowserGuestShown(pageId))
        ) {
          reconcilePage(pageId, page, state)
        }
      }
    })
    return () => {
      stopGuest()
      stopStore()
    }
  }

  const unsubscribeClosed = browser.onPagePromptClosed(({ requestId }) => {
    const entry = pending.get(requestId)
    if (entry) {
      removePending(entry)
      updatePromptBadge(entry, undefined)
      entry.showing?.abort()
    }
  })
  const unsubscribeRequests = browser.onPagePromptRequest((request) => {
    if (pending.has(request.requestId)) {
      return
    }
    const entry: PendingLocalPrompt = { request, heldWorktreeId: undefined, showing: null }
    pending.set(request.requestId, entry)
    const pageId = request.browserPageId
    if (!pageId) {
      show(entry)
      return
    }
    const state = useAppStore.getState()
    let page = pendingPages.get(pageId)
    if (!page) {
      page = { owner: resolveBrowserWorkspaceOwner(state, pageId), prompts: new Set() }
      pendingPages.set(pageId, page)
    }
    page.prompts.add(entry)
    stopWatching ??= watchPages()
    reconcilePage(pageId, page, state)
  })
  return () => {
    unsubscribeRequests()
    unsubscribeClosed()
    stopWatching?.()
    for (const entry of pending.values()) {
      updatePromptBadge(entry, undefined)
      entry.showing?.abort()
    }
    pending.clear()
    pendingPages.clear()
  }
}

export function BrowserPagePrompts(): null {
  const confirm = useConfirmationDialog()
  useEffect(() => subscribeBrowserPagePrompts(confirm), [confirm])
  return null
}
