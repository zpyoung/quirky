import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mountCloseListener,
  pinnedDocsBrowserTabs,
  type CloseActiveTabListener,
  type CloseSessionTabListener,
  type CloseTerminalListener,
  type RequestTabCloseListener,
  type SessionTabCloseRequestListener,
  type TerminalTabCloseRequestListener
} from './ipc-events-close-routing-test-harness'

const { closeTerminalTabMock } = vi.hoisted(() => ({
  closeTerminalTabMock: vi.fn()
}))

vi.mock('@/components/terminal/terminal-tab-actions', () => ({
  closeTerminalTab: closeTerminalTabMock
}))

async function mountSessionTabClose(state: Record<string, unknown>) {
  const closeFile = vi.fn()
  const closeUnifiedTab = vi.fn()
  const close = await mountCloseListener<CloseSessionTabListener>((ref) => ({
    closeSessionTabListenerRef: ref,
    getState: () => ({ closeFile, closeUnifiedTab, browserTabsByWorktree: {}, ...state })
  }))
  return { close, closeFile, closeUnifiedTab }
}

function unpinnedTab(id: string, entityId: string, contentType: string) {
  return { 'wt-1': [{ id, entityId, contentType, isPinned: false }] }
}

async function mountPinnedCliClose(state: Record<string, unknown> = {}) {
  const closeBrowserTab = vi.fn()
  const replyTabClose = vi.fn()
  const requestPinnedTabCloseConfirm = vi.fn()
  const requestClose = await mountCloseListener<RequestTabCloseListener>((ref) => ({
    requestTabCloseListenerRef: ref,
    replyTabClose,
    getState: () => ({
      closeBrowserTab,
      requestPinnedTabCloseConfirm,
      unifiedTabsByWorktree: pinnedDocsBrowserTabs(),
      ...state
    })
  }))
  const confirmation = () =>
    requestPinnedTabCloseConfirm.mock.calls[0][0] as {
      onConfirm: () => void
      onCancel: () => void
    }
  return {
    requestClose,
    closeBrowserTab,
    replyTabClose,
    requestPinnedTabCloseConfirm,
    confirmation
  }
}

async function mountSessionCloseRequest(state: Record<string, unknown>) {
  const respond = vi.fn()
  const requestPinnedTabCloseConfirm = vi.fn()
  const requestClose = await mountCloseListener<SessionTabCloseRequestListener>((ref) => ({
    sessionTabCloseRequestListenerRef: ref,
    respondSessionTabClose: respond,
    getState: () => ({ requestPinnedTabCloseConfirm, ...state })
  }))
  return { requestClose, respond, requestPinnedTabCloseConfirm }
}

const pinnedBrowserState = (closeBrowserTab: ReturnType<typeof vi.fn>) => ({
  closeBrowserTab,
  browserTabsByWorktree: { 'wt-1': [{ id: 'workspace-1' }] },
  unifiedTabsByWorktree: pinnedDocsBrowserTabs()
})

async function mountTerminalTabClose(persistWorkspaceSession: ReturnType<typeof vi.fn>) {
  const respond = vi.fn()
  const requestClose = await mountCloseListener<TerminalTabCloseRequestListener>((ref) => ({
    getState: () => ({}),
    terminalTabCloseRequestListenerRef: ref,
    respondTerminalTabClose: respond,
    persistWorkspaceSession
  }))
  return { requestClose, respond }
}

describe('useIpcEvents session and terminal tab close routing', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
    closeTerminalTabMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // Why: closeUnifiedTab alone would leave the file in openFiles, which the host
  // republishes — so the editor close must go through closeFile.
  it('removes the file from openFiles when a companion closes an editor session tab', async () => {
    const tabs = await mountSessionTabClose({
      unifiedTabsByWorktree: unpinnedTab('host-tab-1', 'file-1', 'editor')
    })

    tabs.close({ tabId: 'host-tab-1', worktreeId: 'wt-1' })

    expect(tabs.closeFile).toHaveBeenCalledWith('file-1')
    expect(tabs.closeUnifiedTab).not.toHaveBeenCalled()
  })

  // Why: only editor tabs need the closeFile (openFiles) path; other content types
  // must keep closeUnifiedTab so the editor-only routing stays scoped.
  it('keeps closeUnifiedTab for a non-editor session tab closed by a companion', async () => {
    const tabs = await mountSessionTabClose({
      unifiedTabsByWorktree: unpinnedTab('sim-tab-1', 'sim-1', 'simulator')
    })

    tabs.close({ tabId: 'sim-tab-1', worktreeId: 'wt-1' })

    expect(tabs.closeUnifiedTab).toHaveBeenCalledWith('sim-tab-1')
    expect(tabs.closeFile).not.toHaveBeenCalled()
  })

  it('delegates terminal close IPC without a pane id to the shared terminal close flow', async () => {
    const closeTerminal = await mountCloseListener<CloseTerminalListener>((ref) => ({
      closeTerminalListenerRef: ref,
      getState: () => ({})
    }))

    closeTerminal({ kind: 'tab', tabId: 'terminal-1' })

    // The CLI/RPC caller is answered immediately, so this close must never raise a modal.
    expect(closeTerminalTabMock).toHaveBeenCalledWith('terminal-1', {
      reason: 'requested',
      skipRunningProcessConfirm: true
    })
  })

  it('acknowledges whole-tab close only after the fresh session is durably persisted', async () => {
    let finishPersist!: () => void
    const persistWorkspaceSession = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishPersist = resolve
        })
    )
    closeTerminalTabMock.mockImplementation((_tabId: string, options: { onClosed?: () => void }) =>
      options.onClosed?.()
    )
    const { requestClose, respond } = await mountTerminalTabClose(persistWorkspaceSession)

    requestClose({
      requestId: 'close-1',
      tabId: 'terminal-1',
      localPtyTeardownOwnedExternally: true,
      force: true
    })
    await Promise.resolve()

    expect(closeTerminalTabMock).toHaveBeenCalledWith(
      'terminal-1',
      expect.objectContaining({
        rejectPinned: true,
        force: true,
        localPtyTeardownOwnedExternally: true
      })
    )
    expect(persistWorkspaceSession).toHaveBeenCalledTimes(1)
    expect(respond).not.toHaveBeenCalled()

    finishPersist()
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith({ requestId: 'close-1' }))
  })

  it('rejects a pinned whole-tab close without persisting or reporting success', async () => {
    const persistWorkspaceSession = vi.fn().mockResolvedValue(undefined)
    closeTerminalTabMock.mockImplementation((_tabId: string, options: { onCancel?: () => void }) =>
      options.onCancel?.()
    )
    const { requestClose, respond } = await mountTerminalTabClose(persistWorkspaceSession)

    requestClose({ requestId: 'close-pinned', tabId: 'terminal-pinned' })

    expect(persistWorkspaceSession).not.toHaveBeenCalled()
    expect(respond).toHaveBeenCalledWith({
      requestId: 'close-pinned',
      error: 'terminal_tab_pinned'
    })
  })

  it('confirms before closing a pinned active browser tab from the native close event', async () => {
    const closeBrowserTab = vi.fn()
    const requestPinnedTabCloseConfirm = vi.fn()
    const closeActiveTab = await mountCloseListener<CloseActiveTabListener>((ref) => ({
      closeActiveTabListenerRef: ref,
      getState: () => ({
        closeBrowserTab,
        requestPinnedTabCloseConfirm,
        unifiedTabsByWorktree: pinnedDocsBrowserTabs()
      })
    }))

    closeActiveTab()

    expect(closeBrowserTab).not.toHaveBeenCalled()
    expect(requestPinnedTabCloseConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ tabLabel: 'Docs', onConfirm: expect.any(Function) })
    )

    const { onConfirm } = requestPinnedTabCloseConfirm.mock.calls[0][0] as { onConfirm: () => void }
    onConfirm()

    expect(closeBrowserTab).toHaveBeenCalledWith('workspace-1', undefined)
  })

  it('confirms CLI workspace browser closes and replies after confirmation', async () => {
    const cli = await mountPinnedCliClose()

    cli.requestClose({ requestId: 'req-pinned', tabId: 'workspace-1' })

    expect(cli.closeBrowserTab).not.toHaveBeenCalled()
    expect(cli.replyTabClose).not.toHaveBeenCalledWith({ requestId: 'req-pinned' })

    cli.confirmation().onConfirm()

    expect(cli.closeBrowserTab).toHaveBeenCalledWith('workspace-1')
    expect(cli.replyTabClose).toHaveBeenCalledWith({ requestId: 'req-pinned' })
  })

  it('replies with the pinned error when a CLI browser close is canceled', async () => {
    const cli = await mountPinnedCliClose()

    cli.requestClose({ requestId: 'req-cancel', tabId: 'workspace-1' })
    cli.confirmation().onCancel()

    expect(cli.closeBrowserTab).not.toHaveBeenCalled()
    expect(cli.replyTabClose).toHaveBeenCalledWith({
      requestId: 'req-cancel',
      error: 'Browser tab workspace-1 is pinned'
    })
  })

  it('lets CLI browser closes bypass confirmation when the pinned-tab setting is off', async () => {
    const cli = await mountPinnedCliClose({
      settings: {
        activeRuntimeEnvironmentId: null,
        confirmClosePinnedTab: false,
        terminalFontSize: 13
      }
    })

    cli.requestClose({ requestId: 'req-off', tabId: 'workspace-1' })

    expect(cli.requestPinnedTabCloseConfirm).not.toHaveBeenCalled()
    expect(cli.closeBrowserTab).toHaveBeenCalledWith('workspace-1')
    expect(cli.replyTabClose).toHaveBeenCalledWith({ requestId: 'req-off' })
  })

  it('guards a CLI last-page close for a pinned browser workspace', async () => {
    const closeBrowserPage = vi.fn()
    const cli = await mountPinnedCliClose({
      closeBrowserPage,
      browserPagesByWorkspace: {
        'workspace-1': [{ id: 'page-1', workspaceId: 'workspace-1' }]
      }
    })

    cli.requestClose({ requestId: 'req-page', tabId: 'page-1' })

    expect(closeBrowserPage).not.toHaveBeenCalled()
    expect(cli.closeBrowserTab).not.toHaveBeenCalled()
    expect(cli.requestPinnedTabCloseConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ tabLabel: 'Docs', onConfirm: expect.any(Function) })
    )
  })

  it('refuses to close a browser page outside the requested worktree', async () => {
    const closeBrowserPage = vi.fn()
    const cli = await mountPinnedCliClose({
      closeBrowserPage,
      unifiedTabsByWorktree: {},
      browserTabsByWorktree: {
        'wt-1': [{ id: 'workspace-1' }],
        'wt-2': [{ id: 'workspace-2' }]
      },
      browserPagesByWorkspace: {
        'workspace-1': [{ id: 'page-1', workspaceId: 'workspace-1' }],
        'workspace-2': [{ id: 'page-2', workspaceId: 'workspace-2' }]
      }
    })

    cli.requestClose({ requestId: 'req-wrong-worktree', tabId: 'page-2', worktreeId: 'wt-1' })

    expect(closeBrowserPage).not.toHaveBeenCalled()
    expect(cli.closeBrowserTab).not.toHaveBeenCalled()
    expect(cli.replyTabClose).toHaveBeenCalledWith({
      requestId: 'req-wrong-worktree',
      code: 'browser_tab_not_found',
      error: 'Browser tab page-2 not found'
    })
  })

  it('acknowledges a close after the store removes the tab', async () => {
    const closeUnifiedTab = vi.fn().mockReturnValue({ id: 'sim-tab-1' })
    const session = await mountSessionCloseRequest({
      closeUnifiedTab,
      browserTabsByWorktree: {},
      openFiles: [],
      unifiedTabsByWorktree: unpinnedTab('sim-tab-1', 'sim-1', 'simulator')
    })

    session.requestClose({
      requestId: 'close-session-tab',
      tabId: 'sim-tab-1',
      worktreeId: 'wt-1'
    })

    expect(closeUnifiedTab).toHaveBeenCalledWith('sim-tab-1')
    expect(session.respond).toHaveBeenCalledWith({ requestId: 'close-session-tab' })
  })

  async function mountEditorCloseRequest(file: Record<string, unknown>) {
    const closeFile = vi.fn()
    const session = await mountSessionCloseRequest({
      closeFile,
      browserTabsByWorktree: {},
      openFiles: [file],
      unifiedTabsByWorktree: unpinnedTab('editor-tab-1', 'file-1', 'editor')
    })
    const close = (requestId: string, options: { force?: true } = {}) =>
      session.requestClose({ requestId, tabId: 'editor-tab-1', worktreeId: 'wt-1', ...options })
    return { close, closeFile, respond: session.respond }
  }

  it('closes a saved editor for a phone or the CLI', async () => {
    const editor = await mountEditorCloseRequest({ id: 'file-1', worktreeId: 'wt-1' })

    editor.close('close-saved')

    expect(editor.closeFile).toHaveBeenCalledWith('file-1')
    expect(editor.respond).toHaveBeenCalledWith({ requestId: 'close-saved' })
  })

  it.each([
    ['recorded as unsaved', true],
    ['not yet flushed from the editor', false]
  ])('refuses to discard edits %s unless the close is forced', async (_edits, isDirty) => {
    const file = { id: 'file-1', worktreeId: 'wt-1', isDirty }
    const editor = await mountEditorCloseRequest(file)
    const { registerPendingEditorFlush } = await import('@/components/editor/editor-pending-flush')
    registerPendingEditorFlush('file-1', () => {
      file.isDirty = true
    })

    editor.close('close-unsaved')

    expect(editor.closeFile).not.toHaveBeenCalled()
    expect(editor.respond).toHaveBeenCalledWith({
      requestId: 'close-unsaved',
      error: 'editor_tab_has_unsaved_draft'
    })

    editor.close('close-forced', { force: true })

    expect(editor.closeFile).toHaveBeenCalledWith('file-1')
    expect(editor.respond).toHaveBeenCalledWith({ requestId: 'close-forced' })
  })

  function unsavedSplitState() {
    const views = ['left-view', 'right-view'].map((id) => ({
      id,
      entityId: 'file-1',
      contentType: 'editor'
    }))
    const unifiedTabsByWorktree = { 'wt-1': views }
    const closeFile = vi.fn()
    const closeUnifiedTab = vi.fn((tabId: string) => {
      unifiedTabsByWorktree['wt-1'] = unifiedTabsByWorktree['wt-1'].filter(({ id }) => id !== tabId)
      return { id: tabId }
    })
    return {
      closeFile,
      closeUnifiedTab,
      browserTabsByWorktree: {},
      openFiles: [{ id: 'file-1', worktreeId: 'wt-1', isDirty: true }],
      unifiedTabsByWorktree
    }
  }

  it('closes one split of an unsaved file but refuses the file and its last view', async () => {
    const state = unsavedSplitState()
    const session = await mountSessionCloseRequest(state)
    const close = (tabId: string) =>
      session.requestClose({ requestId: `close-${tabId}`, tabId, worktreeId: 'wt-1' })
    const refusal = (tabId: string) => ({
      requestId: `close-${tabId}`,
      error: 'editor_tab_has_unsaved_draft'
    })

    close('file-1')
    expect(session.respond).toHaveBeenLastCalledWith(refusal('file-1'))
    expect(state.closeUnifiedTab).not.toHaveBeenCalled()

    close('left-view')
    expect(session.respond).toHaveBeenLastCalledWith({ requestId: 'close-left-view' })
    expect(state.closeUnifiedTab).toHaveBeenCalledWith('left-view')

    close('right-view')
    expect(session.respond).toHaveBeenLastCalledWith(refusal('right-view'))
    expect(state.closeUnifiedTab).toHaveBeenCalledTimes(1)
    expect(state.closeFile).not.toHaveBeenCalled()
  })

  it('prompts on the one-way channel only for the last view of an unsaved file', async () => {
    const state = unsavedSplitState()
    const tabs = await mountSessionTabClose(state)
    vi.mocked(window.dispatchEvent).mockClear()

    tabs.close({ tabId: 'left-view', worktreeId: 'wt-1' })
    expect(state.closeUnifiedTab).toHaveBeenCalledWith('left-view')
    expect(window.dispatchEvent).not.toHaveBeenCalled()

    tabs.close({ tabId: 'right-view', worktreeId: 'wt-1' })
    expect(window.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { fileId: 'file-1' } })
    )
    expect(state.closeFile).not.toHaveBeenCalled()
  })

  it('acknowledges an initiating command without re-prompting or removing its tab early', async () => {
    const closeUnifiedTab = vi.fn()
    const session = await mountSessionCloseRequest({
      closeUnifiedTab,
      browserTabsByWorktree: {},
      openFiles: [],
      unifiedTabsByWorktree: {
        'wt-1': [
          { id: 'chat-tab', entityId: 'session-1', contentType: 'agent-session', isPinned: true }
        ]
      }
    })
    const { withLocalSessionTabCloseOwner } =
      await import('@/runtime/local-session-tab-close-owner')

    await withLocalSessionTabCloseOwner('wt-1', 'chat-tab', async () => {
      session.requestClose({ requestId: 'owned-close', worktreeId: 'wt-1', tabId: 'chat-tab' })
      expect(session.respond).toHaveBeenCalledWith({ requestId: 'owned-close' })
      expect(closeUnifiedTab).not.toHaveBeenCalled()
      expect(session.requestPinnedTabCloseConfirm).not.toHaveBeenCalled()
    })
    session.requestClose({ requestId: 'independent-close', worktreeId: 'wt-1', tabId: 'chat-tab' })

    expect(session.requestPinnedTabCloseConfirm).toHaveBeenCalledOnce()
    expect(session.respond).not.toHaveBeenCalledWith({ requestId: 'independent-close' })
  })

  it('rejects a pinned browser close when confirmation is canceled', async () => {
    const closeBrowserTab = vi.fn()
    const session = await mountSessionCloseRequest(pinnedBrowserState(closeBrowserTab))

    session.requestClose({
      requestId: 'close-pinned-session-tab',
      tabId: 'workspace-1',
      worktreeId: 'wt-1'
    })
    const request = session.requestPinnedTabCloseConfirm.mock.calls[0][0] as {
      onCancel: () => void
    }
    request.onCancel()

    expect(closeBrowserTab).not.toHaveBeenCalled()
    expect(session.respond).toHaveBeenCalledWith({
      requestId: 'close-pinned-session-tab',
      error: 'session_tab_close_canceled'
    })
  })

  it('expires a pending pinned close without allowing late confirmation', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const closeBrowserTab = vi.fn()
    const cancelPinnedTabCloseRequest = vi.fn()
    const session = await mountSessionCloseRequest({
      ...pinnedBrowserState(closeBrowserTab),
      cancelPinnedTabCloseRequest
    })

    session.requestClose({
      requestId: 'expiring-close',
      tabId: 'workspace-1',
      worktreeId: 'wt-1',
      expiresAt: 2_000
    })
    const request = session.requestPinnedTabCloseConfirm.mock.calls[0][0] as {
      onConfirm: () => void
    }
    vi.advanceTimersByTime(1_000)

    expect(cancelPinnedTabCloseRequest).toHaveBeenCalledWith(request)
    expect(session.respond).toHaveBeenCalledWith({
      requestId: 'expiring-close',
      error: 'session_tab_close_timeout'
    })
    request.onConfirm()
    expect(closeBrowserTab).not.toHaveBeenCalled()
    expect(session.respond).toHaveBeenCalledTimes(1)
  })
})
