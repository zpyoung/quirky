// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleSwitchTabAcrossAllTypes } from '../hooks/ipc-tab-switch'
import { switchFloatingWorkspaceTab } from '@/lib/floating-workspace-terminal-actions'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace-tab-commands'
import { registerAppCommandDispatcher } from '@/lib/app-command-dispatch'
import type { Tab } from '../../../shared/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/constants'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'
import {
  QUIRKY_EDITOR_REQUEST_CMD_SAVE_EVENT,
  type EditorRequestCmdSaveDetail
} from './editor/editor-autosave'
import { handleTerminalWorkspaceKeyDown } from './terminal-workspace-keydown'
import type { TerminalActivationController } from './use-terminal-activation-actions'
import { useTerminalBulkCloseActions } from './use-terminal-bulk-close-actions'
import { makeOpenFile, makeUnifiedTab } from '../store/slices/store-session-test-harness'
import { EMPTY_EDITOR_BUFFER_VIEW_INDEX } from '../store/slices/editor/buffers/editor-buffer-views'

const confirmBulkClose = vi.hoisted(() => vi.fn<() => Promise<boolean>>())
vi.mock('./confirmation-dialog-context', () => ({
  useConfirmationDialog: () => confirmBulkClose
}))

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  closeTerminalTab: vi.fn(),
  closeStructuredAgentSession: vi.fn(async () => 'closed'),
  callRuntimeRpc: vi.fn(async () => ({ ok: true })),
  cancelStructuredAgentLaunch: vi.fn(),
  floatingFocused: false,
  targetInsideFloatingPanel: false,
  agentShortcut: { actionId: null, agent: null } as {
    actionId: string | null
    agent: string | null
    chatEngine?: string
  }
}))

vi.mock('../store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('../hooks/ipc-tab-switch', () => ({
  handleSwitchRecentTab: vi.fn(),
  handleSwitchTab: vi.fn(),
  handleSwitchTabAcrossAllTypes: vi.fn(),
  handleSwitchTerminalTab: vi.fn()
}))
vi.mock('@/lib/floating-workspace-terminal-actions', () => ({
  handleEmptyFloatingWorkspacePanelCloseShortcut: () => false,
  isEventTargetInsideFloatingWorkspacePanel: () => mocks.targetInsideFloatingPanel,
  isFloatingWorkspaceKeyTarget: () => mocks.targetInsideFloatingPanel || mocks.floatingFocused,
  isFloatingWorkspacePanelFocused: () => mocks.floatingFocused,
  switchFloatingWorkspaceTab: vi.fn()
}))
vi.mock('@/lib/terminal-shortcut-capture-notification', () => ({
  showTerminalShortcutCaptureNotification: vi.fn()
}))
vi.mock('./terminal-agent-tab-shortcut', () => ({
  resolveTerminalAgentTabShortcut: () => mocks.agentShortcut
}))

vi.mock('./terminal/terminal-tab-actions', () => ({ closeTerminalTab: mocks.closeTerminalTab }))
vi.mock('@/runtime/structured-agent-session-close', () => ({
  closeStructuredAgentSession: mocks.closeStructuredAgentSession
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('@/lib/structured-agent-session-launch', () => ({
  cancelStructuredAgentLaunch: mocks.cancelStructuredAgentLaunch
}))
vi.mock('@/runtime/runtime-worktree-selector', () => ({
  toRuntimeWorktreeSelector: (id: string) => `id:${id}`
}))
vi.mock('@/runtime/browser-workspace-tab-close', () => ({
  closeBrowserWorkspaceTabOnHosts: () => ({ closesLocally: true, removesVisibleTab: true })
}))
vi.mock('../store/slices/browser-webview-cleanup', () => ({ destroyWorkspaceWebviews: vi.fn() }))

const controller = {
  activeWorktreeId: 'repo-1::/repo/worktree',
  handleCloseAllFiles: vi.fn(),
  handleCloseBrowserTab: vi.fn(),
  handleCloseFile: vi.fn(),
  handleNewAgentTab: vi.fn(),
  handleNewBrowserTab: vi.fn(),
  handleNewFile: vi.fn(),
  handleNewSimulatorTab: vi.fn(),
  handleNewTab: vi.fn(),
  keybindings: undefined,
  mobileEmulatorEnabled: false,
  terminalShortcutPolicy: 'quirky-first'
} as unknown as TerminalActivationController

function pressCmdS(): (EditorRequestCmdSaveDetail | undefined)[] {
  const details: (EditorRequestCmdSaveDetail | undefined)[] = []
  const listener = (event: Event): void => {
    details.push((event as CustomEvent<EditorRequestCmdSaveDetail>).detail ?? undefined)
  }
  window.addEventListener(QUIRKY_EDITOR_REQUEST_CMD_SAVE_EVENT, listener)
  const target = document.createElement('div')
  document.body.appendChild(target)
  const event = new KeyboardEvent('keydown', { key: 's', metaKey: true, cancelable: true })
  Object.defineProperty(event, 'target', { value: target })
  try {
    handleTerminalWorkspaceKeyDown(event, controller, 'darwin')
  } finally {
    window.removeEventListener(QUIRKY_EDITOR_REQUEST_CMD_SAVE_EVENT, listener)
    target.remove()
  }
  return details
}

describe('handleTerminalWorkspaceKeyDown browser right split', () => {
  it.each([
    { label: 'an unclaimed workspace chord', claims: true },
    { label: 'a held repeat', repeat: true },
    { label: 'an IME composition', isComposing: true },
    { label: 'an already claimed chord', prevented: true },
    { label: 'a floating panel target while focus is changing', insidePanel: true },
    { label: 'focus in the floating panel', floatingFocused: true }
  ])('routes $label to the app command only when eligible', (scenario) => {
    const dispatch = vi.fn(() => true)
    const unregister = registerAppCommandDispatcher(dispatch)
    mocks.targetInsideFloatingPanel = scenario.insidePanel ?? false
    mocks.floatingFocused = scenario.floatingFocused ?? false
    const event = new KeyboardEvent('keydown', {
      key: 'b',
      code: 'KeyB',
      metaKey: true,
      altKey: true,
      repeat: scenario.repeat,
      isComposing: scenario.isComposing,
      cancelable: true
    })
    if (scenario.prevented) {
      event.preventDefault()
    }
    try {
      handleTerminalWorkspaceKeyDown(event, controller, 'darwin')
      if (scenario.claims) {
        expect(dispatch).toHaveBeenCalledExactlyOnceWith('tab.newBrowserSplitRight', 'keyboard')
      } else {
        expect(dispatch).not.toHaveBeenCalled()
      }
      expect(event.defaultPrevented).toBe(Boolean(scenario.claims || scenario.prevented))
    } finally {
      unregister()
      mocks.targetInsideFloatingPanel = false
      mocks.floatingFocused = false
    }
  })
})

describe('handleTerminalWorkspaceKeyDown Pi-Bolt agent shortcut', () => {
  function pressPiBoltChord(): KeyboardEvent {
    const event = new KeyboardEvent('keydown', {
      key: 'p',
      code: 'KeyP',
      metaKey: true,
      altKey: true,
      cancelable: true
    })
    Object.defineProperty(event, 'target', { value: document.body })
    handleTerminalWorkspaceKeyDown(event, controller, 'darwin')
    return event
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.floatingFocused = false
    mocks.targetInsideFloatingPanel = false
    mocks.agentShortcut = {
      actionId: 'tab.newPiBolt',
      agent: 'chat',
      chatEngine: PI_BOLT_AGENT_ID
    }
  })

  afterEach(() => {
    mocks.agentShortcut = { actionId: null, agent: null }
  })

  it('passes the explicit Pi-Bolt engine to the create action outside the floating panel', () => {
    const dispatch = vi.fn(() => true)
    const unregister = registerAppCommandDispatcher(dispatch)
    try {
      const event = pressPiBoltChord()

      expect(event.defaultPrevented).toBe(true)
      expect(controller.handleNewAgentTab).toHaveBeenCalledWith('chat', undefined, PI_BOLT_AGENT_ID)
      expect(dispatch).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })

  it('routes a focused floating panel Pi-Bolt chord through the app command', () => {
    mocks.floatingFocused = true
    const dispatch = vi.fn(() => true)
    const unregister = registerAppCommandDispatcher(dispatch)
    try {
      const event = pressPiBoltChord()

      expect(event.defaultPrevented).toBe(true)
      expect(dispatch).toHaveBeenCalledExactlyOnceWith('tab.newPiBolt', 'keyboard')
      expect(controller.handleNewAgentTab).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })
})

describe('handleTerminalWorkspaceKeyDown editor.save', () => {
  beforeEach(() => {
    mocks.floatingFocused = false
    mocks.targetInsideFloatingPanel = false
    mocks.state = {
      activeView: 'terminal',
      activeTabType: 'editor',
      activeFileId: 'file-1',
      getActiveTab: () => null
    }
  })

  it('dispatches the save request with the resolved file id', () => {
    expect(pressCmdS()).toEqual([{ fileId: 'file-1' }])
  })

  it('resolves the floating panel editor when the panel owns the event', () => {
    mocks.targetInsideFloatingPanel = true
    mocks.state.getActiveTab = (worktreeId: string) =>
      worktreeId === FLOATING_TERMINAL_WORKTREE_ID
        ? { contentType: 'editor', entityId: 'floating-file' }
        : null
    expect(pressCmdS()).toEqual([{ fileId: 'floating-file' }])
  })

  it('does not swallow the chord outside the workspace view', () => {
    mocks.state.activeView = 'tasks'
    expect(pressCmdS()).toEqual([])
  })
})

describe('handleTerminalWorkspaceKeyDown editor.toggleChangesView', () => {
  const setEditorViewMode = vi.fn()
  const boundController: TerminalActivationController = {
    ...controller,
    keybindings: { 'editor.toggleChangesView': ['Mod+Alt+Shift+K'] }
  }

  function pressToggle(repeat = false): KeyboardEvent {
    const event = new KeyboardEvent('keydown', {
      key: 'K',
      code: 'KeyK',
      metaKey: true,
      altKey: true,
      shiftKey: true,
      repeat,
      cancelable: true
    })
    Object.defineProperty(event, 'target', { value: document.body })
    vi.spyOn(event, 'stopPropagation')
    handleTerminalWorkspaceKeyDown(event, boundController, 'darwin')
    return event
  }

  beforeEach(() => {
    mocks.floatingFocused = false
    mocks.targetInsideFloatingPanel = false
    setEditorViewMode.mockClear()
    mocks.state = {
      activeView: 'terminal',
      activeTabType: 'editor',
      activeFileId: '/repo/worktree/src/app.ts',
      getActiveTab: () => null,
      openFiles: [
        makeOpenFile({
          id: '/repo/worktree/src/app.ts',
          worktreeId: controller.activeWorktreeId!,
          relativePath: 'src/app.ts'
        })
      ],
      editorViewMode: {},
      setEditorViewMode,
      ...EMPTY_EDITOR_BUFFER_VIEW_INDEX
    }
  })

  it('toggles the active file between edit and changes like the toolbar', () => {
    expect(pressToggle().defaultPrevented).toBe(true)
    expect(setEditorViewMode).toHaveBeenLastCalledWith('/repo/worktree/src/app.ts', 'changes')
    mocks.state.editorViewMode = { '/repo/worktree/src/app.ts': 'changes' }
    pressToggle()
    expect(setEditorViewMode).toHaveBeenLastCalledWith('/repo/worktree/src/app.ts', 'edit')
  })

  it('keeps claimed chords and held repeats away from Monaco without toggling again', () => {
    const repeat = pressToggle(true)
    expect(repeat.defaultPrevented).toBe(true)
    expect(repeat.stopPropagation).toHaveBeenCalled()
    expect(setEditorViewMode).not.toHaveBeenCalled()
  })

  it('leaves the chord unclaimed when the toolbar has no Changes toggle', () => {
    mocks.state.openFiles = [
      makeOpenFile({
        id: '/repo/worktree/src/app.ts',
        filePath: '/repo/worktree/notes.ipynb',
        worktreeId: controller.activeWorktreeId!,
        relativePath: 'notes.ipynb'
      })
    ]
    expect(pressToggle().defaultPrevented).toBe(false)
    expect(setEditorViewMode).not.toHaveBeenCalled()
  })

  it('leaves the chord unclaimed on image tabs, which load as binary', () => {
    mocks.state.openFiles = [
      makeOpenFile({
        id: '/repo/worktree/src/app.ts',
        filePath: '/repo/worktree/logo.png',
        worktreeId: controller.activeWorktreeId!,
        relativePath: 'logo.png'
      })
    ]
    expect(pressToggle().defaultPrevented).toBe(false)
    expect(setEditorViewMode).not.toHaveBeenCalled()
  })
})

describe('tab.close uses the unified active tab', () => {
  const worktreeId = controller.activeWorktreeId!
  let tab: Tab
  const closeUnifiedTab = vi.fn()
  const closeFile = vi.fn()
  const closeBrowserTab = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.floatingFocused = false
    mocks.targetInsideFloatingPanel = false
    tab = {
      id: 'chat-tab',
      entityId: 'chat-session',
      worktreeId,
      groupId: 'right-group',
      contentType: 'agent-session',
      label: 'Chat',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    mocks.state = {
      activeView: 'terminal',
      activeWorktreeId: worktreeId,
      // The old terminal mirror can lag behind focus in a split group.
      activeTabType: 'terminal',
      activeTabId: 'other-terminal',
      activeFileId: 'other-file',
      activeBrowserTabId: 'other-browser',
      getActiveTab: () => tab,
      unifiedTabsByWorktree: { [worktreeId]: [tab] },
      openFiles: [],
      editorBufferIdOf: {},
      editorBufferViews: {},
      browserPagesByWorkspace: {},
      closeUnifiedTab,
      closeFile,
      closeBrowserTab,
      reconcileWorktreeTabModel: () => ({ renderableTabCount: 1 }),
      requestPinnedTabCloseConfirm: vi.fn(),
      setActiveWorktree: vi.fn()
    }
  })

  function close(platform: NodeJS.Platform = 'darwin', terminalFocus = false): KeyboardEvent {
    const target = document.createElement('textarea')
    if (terminalFocus) {
      target.classList.add('xterm-helper-textarea')
    }
    const event = new KeyboardEvent('keydown', {
      key: 'w',
      metaKey: platform === 'darwin',
      ctrlKey: platform !== 'darwin',
      cancelable: true
    })
    Object.defineProperty(event, 'target', { value: target })
    handleTerminalWorkspaceKeyDown(event, controller, platform)
    return event
  }

  it.each(['darwin', 'linux'] as const)(
    'routes native chat close from its composer through the unified tab action on %s',
    async (platform) => {
      expect(close(platform).defaultPrevented).toBe(true)
      await vi.waitFor(() => expect(closeUnifiedTab).toHaveBeenCalledWith(tab.id))
      // Why: the unified store action owns cancellation and host retirement for every close path.
      expect(mocks.closeStructuredAgentSession).not.toHaveBeenCalled()
      expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
      expect(mocks.cancelStructuredAgentLaunch).not.toHaveBeenCalled()
      expect(mocks.closeTerminalTab).not.toHaveBeenCalled()
    }
  )

  it.each(['editor', 'diff', 'conflict-review', 'check-details', 'browser', 'simulator'] as const)(
    'closes the focused %s tab through the same command',
    (contentType) => {
      tab.contentType = contentType
      close()
      expect(closeUnifiedTab).toHaveBeenCalledWith(
        tab.id,
        ...(contentType === 'browser' ? [undefined] : [])
      )
      expect(controller.handleCloseFile).not.toHaveBeenCalled()
      expect(controller.handleCloseBrowserTab).not.toHaveBeenCalled()
    }
  )

  it('leaves a focused terminal split pane to its pane close handler', () => {
    tab.contentType = 'terminal'
    expect(close('darwin', true).defaultPrevented).toBe(false)
    expect(mocks.closeTerminalTab).not.toHaveBeenCalled()
  })

  it('closes a terminal tab from its native chat overlay through terminal teardown', () => {
    tab.contentType = 'terminal'
    tab.viewMode = 'chat'
    close()
    expect(mocks.closeTerminalTab).toHaveBeenCalledWith(tab.entityId, {
      reason: 'user',
      onClosed: expect.any(Function)
    })
  })

  it('waits for pinned-tab confirmation before closing', async () => {
    tab.isPinned = true
    close()
    expect(mocks.closeStructuredAgentSession).not.toHaveBeenCalled()
    expect(closeUnifiedTab).not.toHaveBeenCalled()
    const request = vi.mocked(mocks.state.requestPinnedTabCloseConfirm as ReturnType<typeof vi.fn>)
      .mock.calls[0][0]
    request.onConfirm()
    await vi.waitFor(() => expect(closeUnifiedTab).toHaveBeenCalledWith(tab.id))
  })

  it('does not close the main workspace tab while the floating panel owns focus', () => {
    mocks.floatingFocused = true
    expect(close().defaultPrevented).toBe(false)
    expect(mocks.closeStructuredAgentSession).not.toHaveBeenCalled()
  })

  it('preserves pinned tabs during a bulk close without prompting', () => {
    tab.isPinned = true
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId, tabId: tab.id },
      bulk: true
    })
    expect(mocks.state.requestPinnedTabCloseConfirm).not.toHaveBeenCalled()
    expect(mocks.closeStructuredAgentSession).not.toHaveBeenCalled()
  })

  it('does not substitute the ambient tab for a stale explicit target', () => {
    expect(
      dispatchWorkspaceTabCommand({
        type: 'close',
        target: { kind: 'tab', worktreeId, tabId: 'removed' }
      })
    ).toBe(false)
    expect(mocks.closeStructuredAgentSession).not.toHaveBeenCalled()
  })

  it('does not close another group from an empty focused split', () => {
    mocks.state.getActiveTab = () => null
    mocks.state.activeGroupIdByWorktree = { [worktreeId]: 'empty-group' }
    mocks.state.groupsByWorktree = { [worktreeId]: [{ id: 'empty-group', activeTabId: null }] }
    tab.contentType = 'terminal'
    mocks.state.activeTabId = tab.entityId
    expect(close().defaultPrevented).toBe(false)
    expect(mocks.closeTerminalTab).not.toHaveBeenCalled()
  })

  it('closes only the focused copy of an editor shared between split groups', () => {
    tab.contentType = 'editor'
    mocks.state.unifiedTabsByWorktree = {
      [worktreeId]: [tab, { ...tab, id: 'left-copy', groupId: 'left-group' }]
    }
    close()
    expect(closeUnifiedTab).toHaveBeenCalledWith(tab.id)
    expect(closeFile).not.toHaveBeenCalled()
  })
})

describe('shared tab navigation routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.floatingFocused = false
    mocks.targetInsideFloatingPanel = false
    mocks.state = { activeWorktreeId: controller.activeWorktreeId }
  })

  function nextTab(repeat = false): KeyboardEvent {
    const event = new KeyboardEvent('keydown', {
      key: ']',
      metaKey: true,
      shiftKey: true,
      cancelable: true,
      repeat
    })
    handleTerminalWorkspaceKeyDown(event, controller, 'darwin')
    return event
  }

  it('claims a held tab chord on every repeat but switches once', () => {
    nextTab()
    const repeat = nextTab(true)
    expect(repeat.defaultPrevented).toBe(true)
    expect(handleSwitchTabAcrossAllTypes).toHaveBeenCalledTimes(1)
  })

  it('sends the keyboard and IPC navigation intent to the same workspace operation', () => {
    nextTab()
    dispatchWorkspaceTabCommand({ type: 'switch', direction: 1, scope: 'all-types' })
    expect(handleSwitchTabAcrossAllTypes).toHaveBeenCalledTimes(2)
    expect(handleSwitchTabAcrossAllTypes).toHaveBeenLastCalledWith(1)
    expect(switchFloatingWorkspaceTab).not.toHaveBeenCalled()
  })

  it('routes both entry points to the floating panel when it owns focus', () => {
    mocks.floatingFocused = true
    nextTab()
    dispatchWorkspaceTabCommand({ type: 'switch', direction: 1, scope: 'all-types' })
    expect(switchFloatingWorkspaceTab).toHaveBeenCalledTimes(2)
    expect(switchFloatingWorkspaceTab).toHaveBeenLastCalledWith(mocks.state, 1, 'all-types')
    expect(handleSwitchTabAcrossAllTypes).not.toHaveBeenCalled()
  })
})

describe('tab.closeAll confirmation', () => {
  const worktreeId = controller.activeWorktreeId!
  const closeFile = vi.fn()
  const queueEditorCloseRequests = vi.fn()
  let settle: (confirmed: boolean) => void

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.floatingFocused = false
    mocks.targetInsideFloatingPanel = false
    mocks.state = {
      activeView: 'terminal',
      activeTabType: 'editor',
      openFiles: [makeOpenFile({ id: 'file-1', worktreeId })],
      editorBufferIdOf: {},
      editorBufferViews: {},
      unifiedTabsByWorktree: { [worktreeId]: [] },
      getActiveTab: () => null
    }
    confirmBulkClose.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve
        })
    )
  })
  afterEach(cleanup)

  function closeAll(platform: NodeJS.Platform = 'darwin') {
    const { result } = renderHook(() =>
      useTerminalBulkCloseActions({
        activeWorktreeId: worktreeId,
        closeFile,
        queueEditorCloseRequests,
        closeTab: vi.fn(),
        closeBrowserTab: vi.fn()
      })
    )
    const event = new KeyboardEvent('keydown', {
      key: 'w',
      code: 'KeyW',
      altKey: true,
      cancelable: true,
      metaKey: platform === 'darwin',
      ctrlKey: platform !== 'darwin'
    })
    act(() => handleTerminalWorkspaceKeyDown(event, { ...controller, ...result.current }, platform))
    return result
  }

  it.each(['darwin', 'linux'] as const)(
    'waits for confirmation before closing files from the %s shortcut',
    async (platform) => {
      closeAll(platform)
      expect(confirmBulkClose).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          title: 'Close all editor tabs?'
        })
      )
      expect(closeFile).not.toHaveBeenCalled()
      await act(async () => {
        settle(true)
      })
      expect(closeFile).toHaveBeenCalledExactlyOnceWith('file-1')
    }
  )

  it('does not close files when the shortcut confirmation is cancelled', async () => {
    closeAll()
    await act(async () => {
      settle(false)
    })
    expect(closeFile).not.toHaveBeenCalled()
    expect(queueEditorCloseRequests).not.toHaveBeenCalled()
  })

  it('queues newly dirty files without closing files created after the request', async () => {
    closeAll()
    mocks.state.openFiles = [
      makeOpenFile({ id: 'file-1', worktreeId, isDirty: true }),
      makeOpenFile({ id: 'new-file', worktreeId })
    ]
    await act(async () => {
      settle(true)
    })
    expect(closeFile).not.toHaveBeenCalled()
    expect(queueEditorCloseRequests).toHaveBeenCalledExactlyOnceWith(['file-1'])
  })

  it('skips files pinned while shortcut confirmation is pending', async () => {
    closeAll()
    mocks.state.unifiedTabsByWorktree = {
      [worktreeId]: [
        makeUnifiedTab({
          id: 'pinned-view',
          entityId: 'file-1',
          worktreeId,
          groupId: 'group',
          contentType: 'editor',
          isPinned: true
        })
      ]
    }
    await act(async () => {
      settle(true)
    })
    expect(queueEditorCloseRequests).not.toHaveBeenCalled()
    expect(closeFile).not.toHaveBeenCalled()
  })
})
