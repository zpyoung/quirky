import type { StoreApi } from 'zustand/vanilla'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import {
  createEditorStore,
  createEditorTabsStore,
  flushAsyncRemoteRefresh
} from './editor-slice-test-harness'
import { openRepoFile } from './editor-tab-fixture'
import type { AppState } from '../types'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '../../runtime/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from '../../runtime/runtime-rpc-client'
import type { Tab } from '../../../../shared/tab-types'

const { toastErrorMock } = vi.hoisted(() => ({
  toastErrorMock: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: toastErrorMock }
}))

const { notifyHostOfMirroredEditorCloseMock } = vi.hoisted(() => ({
  notifyHostOfMirroredEditorCloseMock: vi.fn()
}))
vi.mock('@/runtime/close-mirrored-editor-tab', () => ({
  notifyHostOfMirroredEditorClose: (...args: unknown[]) =>
    notifyHostOfMirroredEditorCloseMock(...args)
}))

function mirroredEditorUnifiedTab(id: string, entityId: string, worktreeId: string): Tab {
  return {
    id,
    entityId,
    worktreeId,
    groupId: `${worktreeId}:group`,
    contentType: 'editor',
    label: entityId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

describe('createEditorSlice untitled cleanup routing', () => {
  const runtimeEnvironmentCallMock = vi.fn()
  const runtimeEnvironmentTransportCallMock = vi.fn()
  const localDeletePathMock = vi.fn()
  let remoteUntitledFileSize = 0

  beforeEach(() => {
    remoteUntitledFileSize = 0
    clearRuntimeCompatibilityCacheForTests()
    runtimeEnvironmentCallMock.mockReset()
    runtimeEnvironmentTransportCallMock.mockReset()
    localDeletePathMock.mockReset()
    runtimeEnvironmentCallMock.mockImplementation(async (args: RuntimeEnvironmentCallRequest) =>
      args.method === 'files.stat'
        ? { ok: true, result: { size: remoteUntitledFileSize, isDirectory: false, mtime: 0 } }
        : { ok: true, result: { deleted: true } }
    )
    runtimeEnvironmentTransportCallMock.mockImplementation(
      (args: RuntimeEnvironmentCallRequest) =>
        createCompatibleRuntimeStatusResponseIfNeeded(args) ?? runtimeEnvironmentCallMock(args)
    )
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: { call: runtimeEnvironmentTransportCallMock },
        fs: { deletePath: localDeletePathMock }
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function seedRemoteWorktree(store: StoreApi<AppState>): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store under test reads only these fields of the partial state.
    store.setState({
      settings: { activeRuntimeEnvironmentId: 'env-1' } as never,
      repos: [
        {
          id: 'repo1',
          path: '/remote/repo',
          displayName: 'Repo',
          badgeColor: '#000',
          addedAt: 0,
          // Server rows are stamped as they land; focus alone never owns a write.
          executionHostId: 'runtime:env-1'
        }
      ],
      worktreesByRepo: {
        repo1: [
          {
            id: 'wt-1',
            repoId: 'repo1',
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1',
            path: '/remote/wt',
            branch: 'refs/heads/main',
            head: 'abc',
            isBare: false,
            isMainWorktree: false,
            displayName: 'main',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0
          }
        ]
      }
    } as Partial<AppState>)
  }

  function seededStore() {
    const store = createEditorStore()
    seedRemoteWorktree(store)
    return store
  }

  const openUntitled = (
    store: StoreApi<AppState>,
    patch: { deleteUntouchedOnClose?: false } = {}
  ) =>
    openRepoFile(store, 'untitled.md', {
      filePath: '/remote/wt/untitled.md',
      isUntitled: true,
      ...patch
    })

  const expectedRemoteDelete = {
    selector: 'env-1',
    method: 'files.delete',
    params: {
      worktree: 'id:wt-1',
      relativePath: 'untitled.md',
      recursive: undefined,
      expectedExecutionHostId: 'local'
    },
    expectedEnvironmentPairingRevision: undefined,
    timeoutMs: 15_000
  }

  function close(store: StoreApi<AppState>, action: string, fileId: string): void {
    if (action === 'closeFile') {
      store.getState().closeFile(fileId)
    } else {
      store.getState().closeAllFiles()
    }
  }

  it.each([
    ['closeFile', 'env-1'],
    ['closeAllFiles', 'env-1'],
    ['closeFile', null],
    ['closeFile', 'env-2']
  ])(
    '%s deletes untouched remote untitled files in their owning runtime (focused runtime at close: %s)',
    async (action, focused) => {
      const store = seededStore()
      const fileId = openUntitled(store)
      store.setState({ settings: { activeRuntimeEnvironmentId: focused } as never })

      close(store, action, fileId)

      await vi.waitFor(() => {
        expect(runtimeEnvironmentCallMock).toHaveBeenCalledWith(expectedRemoteDelete)
      })
      expect(localDeletePathMock).not.toHaveBeenCalled()
    }
  )

  it('closeFile keeps an untouched remote untitled file that something else wrote into', async () => {
    remoteUntitledFileSize = 42
    const store = seededStore()

    store.getState().closeFile(openUntitled(store))

    await vi.waitFor(() =>
      expect(runtimeEnvironmentCallMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'files.stat' })
      )
    )
    // Why: a macrotask drains the whole stat → cleanup microtask chain, however many hops the runtime client adds.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(runtimeEnvironmentCallMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: 'files.delete' })
    )
    expect(localDeletePathMock).not.toHaveBeenCalled()
  })

  it('closeFile does not delete when worktree ownership metadata is missing', async () => {
    const store = createEditorStore()
    store.setState({
      settings: { activeRuntimeEnvironmentId: 'env-1' } as never,
      repos: [],
      worktreesByRepo: {}
    } as Partial<AppState>)

    store.getState().closeFile(openUntitled(store))
    await flushAsyncRemoteRefresh()

    expect(runtimeEnvironmentCallMock).not.toHaveBeenCalled()
    expect(localDeletePathMock).not.toHaveBeenCalled()
  })

  it.each(['closeFile', 'closeAllFiles'])(
    '%s keeps untouched templated untitled files on disk',
    async (action) => {
      const store = seededStore()

      close(store, action, openUntitled(store, { deleteUntouchedOnClose: false }))
      await flushAsyncRemoteRefresh()

      expect(runtimeEnvironmentCallMock).not.toHaveBeenCalled()
      expect(localDeletePathMock).not.toHaveBeenCalled()
      expect(store.getState().recentlyClosedEditorTabsByWorktree['wt-1']?.[0]).toMatchObject({
        filePath: '/remote/wt/untitled.md',
        deleteUntouchedOnClose: false
      })
    }
  )
})

const REVEAL = { filePath: '/repo/src/file.ts', line: 42, column: 7, matchLength: 5 }

function openBrowserTab(store: ReturnType<typeof createEditorStore>): void {
  store.setState({
    browserTabsByWorktree: {
      'wt-1': [
        {
          id: 'browser-1',
          worktreeId: 'wt-1',
          url: 'https://example.com',
          title: 'Example',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 0
        }
      ]
    },
    activeBrowserTabIdByWorktree: { 'wt-1': 'browser-1' }
  })
}

describe('createEditorSlice state cleared by closing', () => {
  it('stores the destination file path with the reveal payload', () => {
    const store = createEditorStore()
    store.getState().setPendingEditorReveal({ ...REVEAL })
    expect(store.getState().pendingEditorReveal).toEqual(REVEAL)
  })

  it('clears pending reveal when closing all files in the active worktree', () => {
    const store = createEditorStore()
    openRepoFile(store, 'src/file.ts')
    store.getState().setPendingEditorReveal(REVEAL)

    store.getState().closeAllFiles()

    expect(store.getState().openFiles).toEqual([])
    expect(store.getState().pendingEditorReveal).toBeNull()
  })

  it('clears draft buffers when closing the file', () => {
    const store = createEditorStore()
    openRepoFile(store, 'src/file.ts')
    store.getState().setEditorDraft('/repo/src/file.ts', 'edited')

    store.getState().closeFile('/repo/src/file.ts')

    expect(store.getState().editorDrafts).toEqual({})
  })

  it('drops replaced preview drafts so hidden preview state cannot linger', () => {
    const store = createEditorStore()
    openRepoFile(store, 'docs/README.md', {}, { preview: true })
    store.getState().setEditorDraft('/repo/docs/README.md', 'draft')

    openRepoFile(store, 'docs/guide.md', {}, { preview: true })

    expect(store.getState().editorDrafts).toEqual({})
  })

  it.each(['closeFile', 'closeAllFiles'] as const)(
    '%s falls back to a browser tab after the last editor in the active worktree',
    (action) => {
      const store = createEditorStore()
      openBrowserTab(store)
      openRepoFile(store, 'src/file.ts')

      if (action === 'closeFile') {
        store.getState().closeFile('/repo/src/file.ts')
      } else {
        store.getState().closeAllFiles()
      }

      expect(store.getState().activeTabType).toBe('browser')
      expect(store.getState().activeBrowserTabId).toBe('browser-1')
    }
  )

  it.each(['closeFile', 'closeAllFiles'] as const)(
    '%s returns to the landing state when no other surface remains',
    (action) => {
      const store = createEditorStore()
      openRepoFile(store, 'notes.md')

      if (action === 'closeFile') {
        store.getState().closeFile('/repo/notes.md')
      } else {
        store.getState().closeAllFiles()
      }

      expect(store.getState().activeWorktreeId).toBeNull()
      expect(store.getState().activeFileId).toBeNull()
      expect(store.getState().activeBrowserTabId).toBeNull()
      expect(store.getState().activeTabType).toBe('terminal')
    }
  )
})

describe('closeFile host mirroring', () => {
  beforeEach(() => {
    notifyHostOfMirroredEditorCloseMock.mockReset()
  })

  /** One mirrored editor in wt-1 and one in wt-2, each shown by a host-owned tab. */
  function mirroredStore(state: Partial<AppState> = {}) {
    const store = createEditorTabsStore()
    store.setState(state)
    const mirrored = { mirroredFromRuntimeSession: true }
    openRepoFile(store, 'a.ts', mirrored)
    openRepoFile(store, 'b.ts', { ...mirrored, filePath: '/other/b.ts', worktreeId: 'wt-2' })
    store.setState({
      unifiedTabsByWorktree: {
        'wt-1': [mirroredEditorUnifiedTab('host-tab-a', '/repo/a.ts', 'wt-1')],
        'wt-2': [mirroredEditorUnifiedTab('host-tab-b', '/other/b.ts', 'wt-2')]
      },
      tabBarOrderByWorktree: { 'wt-1': ['host-tab-a'], 'wt-2': ['host-tab-b'] }
    } as Partial<AppState>)
    return store
  }

  it('routes every close through the host-mirror notifier and still removes the file locally', () => {
    const store = createEditorTabsStore()
    const fileId = openRepoFile(store, 'a.ts')

    store.getState().closeFile(fileId)

    // Why: closeFile is the single chokepoint, so a mirrored tab closed via any
    // surface (tab strip, bulk close, save/discard) reaches the host. The notifier
    // itself no-ops for non-mirrored files; here we assert the wiring + local close.
    expect(notifyHostOfMirroredEditorCloseMock).toHaveBeenCalledWith(
      expect.anything(),
      'wt-1',
      fileId
    )
    expect(store.getState().openFiles).toHaveLength(0)
  })

  it('notifies the host for mirrored editors removed by close all in the active worktree', () => {
    const store = mirroredStore()

    store.getState().closeAllFiles()

    // Why: closeAllFiles mutates openFiles directly instead of calling closeFile,
    // so it must still run the host close hook for every removed mirrored editor.
    expect(notifyHostOfMirroredEditorCloseMock).toHaveBeenCalledTimes(1)
    expect(notifyHostOfMirroredEditorCloseMock).toHaveBeenCalledWith(
      expect.anything(),
      'wt-1',
      '/repo/a.ts'
    )
    expect(store.getState().openFiles).toHaveLength(1)
    expect(store.getState().openFiles[0]?.id).toBe('/other/b.ts')
    expect(store.getState().tabBarOrderByWorktree['wt-1']).toEqual([])
    expect(store.getState().tabBarOrderByWorktree['wt-2']).toEqual(['host-tab-b'])
  })

  it('notifies the host for every mirrored editor when close all has no active worktree', () => {
    const store = mirroredStore({ activeWorktreeId: null })

    store.getState().closeAllFiles()

    expect(notifyHostOfMirroredEditorCloseMock).toHaveBeenCalledTimes(2)
    expect(notifyHostOfMirroredEditorCloseMock).toHaveBeenCalledWith(
      expect.anything(),
      'wt-1',
      '/repo/a.ts'
    )
    expect(notifyHostOfMirroredEditorCloseMock).toHaveBeenCalledWith(
      expect.anything(),
      'wt-2',
      '/other/b.ts'
    )
    expect(store.getState().openFiles).toHaveLength(0)
  })
})

const closeActions = ['closeFile', 'closeAllFiles'] as const
const workspaces = [
  { label: 'git worktree', id: 'wt-1' },
  { label: 'folder workspace', id: 'folder:folder-1' }
] as const

const openMarkdown = (
  store: ReturnType<typeof createEditorTabsStore>,
  worktreeId: string,
  name = 'notes.md'
) => openRepoFile(store, name, { worktreeId })

function closeWith(
  store: ReturnType<typeof createEditorTabsStore>,
  action: 'closeFile' | 'closeAllFiles',
  fileId: string
): void {
  if (action === 'closeFile') {
    store.getState().closeFile(fileId)
  } else {
    store.getState().closeAllFiles()
  }
}

describe.each(workspaces)('editor close selection in a $label', ({ id: worktreeId }) => {
  it.each(closeActions)('%s reveals the surviving structured chat', (action) => {
    const store = createEditorTabsStore()
    store.setState({ activeWorktreeId: worktreeId })
    const chat = store.getState().createUnifiedTab(worktreeId, 'agent-session', {
      entityId: 'session-1',
      agentSessionAgent: 'codex',
      label: 'Codex Chat'
    })
    const fileId = openMarkdown(store, worktreeId)

    if (action === 'closeAllFiles') {
      openMarkdown(store, worktreeId, 'second.md')
    }
    closeWith(store, action, fileId)

    const state = store.getState()
    expect(state.activeWorktreeId).toBe(worktreeId)
    expect(state.activeTabType).toBe('agent-session')
    expect(state.activeTabTypeByWorktree[worktreeId]).toBe('agent-session')
    expect(state.unifiedTabsByWorktree[worktreeId]).toEqual([chat])
    expect(state.groupsByWorktree[worktreeId][0].activeTabId).toBe(chat.id)
    expect(state.openFiles).toEqual([])
    expect(state.activeFileId).toBeNull()
  })

  it.each(closeActions)('%s returns to the welcome screen when no tab survives', (action) => {
    const store = createEditorTabsStore()
    store.setState({ activeWorktreeId: worktreeId })
    const fileId = openMarkdown(store, worktreeId)

    closeWith(store, action, fileId)

    expect(store.getState().activeWorktreeId).toBeNull()
    expect(store.getState().unifiedTabsByWorktree[worktreeId]).toEqual([])
  })
})

describe('editor close mixed tab history', () => {
  it.each(closeActions)('%s reveals the most recently used remaining chat', (action) => {
    const store = createEditorTabsStore()
    const first = store.getState().createUnifiedTab('wt-1', 'agent-session', {
      entityId: 'session-1',
      agentSessionAgent: 'codex'
    })
    const second = store.getState().createUnifiedTab('wt-1', 'agent-session', {
      entityId: 'session-2',
      agentSessionAgent: 'codex'
    })
    store.getState().activateTab(first.id)
    const fileId = openMarkdown(store, 'wt-1')

    closeWith(store, action, fileId)

    const state = store.getState()
    expect(state.activeWorktreeId).toBe('wt-1')
    expect(state.activeTabType).toBe('agent-session')
    expect(state.groupsByWorktree['wt-1'][0].activeTabId).toBe(first.id)
    expect(state.unifiedTabsByWorktree['wt-1'].map((tab) => tab.id)).toEqual([first.id, second.id])
  })

  it.each(closeActions)('%s ignores chats in another workspace', (action) => {
    const store = createEditorTabsStore()
    const otherChat = store.getState().createUnifiedTab('wt-2', 'agent-session', {
      entityId: 'session-2',
      agentSessionAgent: 'codex',
      activate: false
    })
    const fileId = openMarkdown(store, 'wt-1')

    closeWith(store, action, fileId)

    expect(store.getState().activeWorktreeId).toBeNull()
    expect(store.getState().unifiedTabsByWorktree['wt-2']).toEqual([otherChat])
  })
})

describe('closing a background workspace’s last file', () => {
  it('keeps the focused workspace selected and its surface unchanged', () => {
    const store = createEditorTabsStore()
    const fileId = openRepoFile(store, 'notes.md', {
      filePath: '/repo-b/notes.md',
      worktreeId: 'wt-background'
    })
    store.setState({
      activeWorktreeId: 'wt-focused',
      activeTabType: 'agent-session',
      activeTabTypeByWorktree: { 'wt-focused': 'agent-session' }
    })

    store.getState().closeFile(fileId)

    const state = store.getState()
    expect(state.openFiles).toEqual([])
    expect(state.activeWorktreeId).toBe('wt-focused')
    expect(state.activeTabType).toBe('agent-session')
    expect(state.activeTabTypeByWorktree['wt-focused']).toBe('agent-session')
  })
})
