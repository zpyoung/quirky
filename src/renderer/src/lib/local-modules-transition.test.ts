// @vitest-environment happy-dom
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultUIState } from '../../../shared/constants'
import type {
  LocalModuleTransitionApi,
  LocalModuleTransitionRequest,
  LocalModuleTransitionResponse
} from '../../../shared/local-modules/transition'
import { folderWorkspaceKey } from '../../../shared/workspace-scope'
import type { ShutdownCheckpointStageArgs } from '../app-shell/shutdown-checkpoint-persist'
import { releaseBrowserPageMount } from '../components/browser-pane/host-guest/browser-page-mount-admission'
import { rememberCombinedDiffDraft } from '../components/editor/combined-diff/remember-view/combined-diff-draft.test-fixture'
import { clearCombinedDiffViewMemory } from '../components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { registerWindowCloseGuard } from '../components/window-close-request-coordinator'
import { useAppStore } from '../store'
import { makeFolderWorkspace } from '../store/slices/worktrees-slice-test-fixtures'
import { installLocalModuleTransition } from './local-modules-transition'
import {
  loadSessionCommitDrafts,
  saveSessionCommitDrafts
} from './source-control-commit-draft-session'

const folder = makeFolderWorkspace({
  id: 'transition-folder',
  folderPath: '/Users/test/checkout',
  executionHostId: 'local'
})
const workspace = folderWorkspaceKey(folder.id)
const filePath = `${folder.folderPath}/README.md`
const initialStore = useAppStore.getInitialState()
let cleanup: (() => void) | undefined

function openEditor(): string {
  useAppStore.setState({ activeWorkspaceKey: workspace, activeWorktreeId: workspace })
  return useAppStore.getState().openFile({
    filePath,
    relativePath: 'README.md',
    worktreeId: workspace,
    language: 'markdown',
    mode: 'edit'
  })
}

function connectWindow(
  entry: 'index' | 'popout' | 'space' = 'index',
  awaitBeforeUnloadCheckpoint = async (): Promise<void> => {}
) {
  let listen: ((request: LocalModuleTransitionRequest) => void) | undefined
  const waiting = new Map<string, (response: LocalModuleTransitionResponse) => void>()
  const staged: ShutdownCheckpointStageArgs[] = []
  const replies: LocalModuleTransitionResponse[] = []
  const transition: LocalModuleTransitionApi = {
    onRequest(listener) {
      listen = listener
      return () => {
        listen = undefined
      }
    },
    respond(response) {
      replies.push(response)
      waiting.get(response.id)?.(response)
      waiting.delete(response.id)
    }
  }
  vi.stubGlobal('api', {
    ...window.api,
    localModules: { transition },
    app: {
      stageBeforeUnloadSync: (args: ShutdownCheckpointStageArgs) => {
        staged.push(structuredClone(args))
      },
      awaitBeforeUnloadCheckpoint
    }
  })
  cleanup = installLocalModuleTransition(entry)
  return {
    staged,
    replies,
    request(
      phase: 'inspect' | 'checkpoint',
      scope?: LocalModuleTransitionRequest['scope']
    ): Promise<LocalModuleTransitionResponse> {
      if (!listen) {
        throw new Error('Transition provider did not register')
      }
      const id = randomUUID()
      const { promise, resolve } = Promise.withResolvers<LocalModuleTransitionResponse>()
      waiting.set(id, resolve)
      listen({ id, phase, ...(scope ? { scope } : {}) })
      return promise
    },
    release(id: string): void {
      listen?.({ id, phase: 'release' })
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  // Startup hydration can persist UI migrations before the transition listener is installed.
  vi.stubGlobal('api', {
    ui: { set: vi.fn<Window['api']['ui']['set']>().mockResolvedValue(undefined) }
  })
  useAppStore.setState({ folderWorkspaces: [folder] })
  useAppStore.getState().hydratePersistedUI(getDefaultUIState(), 'startup')
  useAppStore.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
})

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  saveSessionCommitDrafts({})
  clearCombinedDiffViewMemory()
  useAppStore.setState(initialStore, true)
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('local renderer transition', () => {
  it('refuses a background dirty editor, including a draft that deletes the whole file', async () => {
    const window = connectWindow()
    const fileId = openEditor()
    useAppStore.getState().setEditorDraft(fileId, '')
    useAppStore.getState().markFileDirty(fileId, true)
    useAppStore.setState({ activeWorkspaceKey: null, activeWorktreeId: null })

    const reply = await window.request('checkpoint')

    expect(reply.blockers.join(' ')).toMatch(/unsaved editor changes/i)
    expect(window.staged).toHaveLength(0)
    expect(useAppStore.getState().editorDrafts[fileId]).toBe('')
  })

  it('refuses while View all changes holds unsaved edits', async () => {
    const window = connectWindow()
    rememberCombinedDiffDraft('view', folder.folderPath, 'README.md')

    const reply = await window.request('checkpoint')

    expect(reply.blockers.join(' ')).toMatch(/unsaved editor changes/i)
    expect(window.staged).toHaveLength(0)
  })

  it('rechecks unsaved work created while native confirmation is open without invoking discard', async () => {
    const window = connectWindow()
    let settingsDirty = false
    const discard = vi.fn(() => true)
    const unregister = registerWindowCloseGuard(discard, () => !settingsDirty)
    try {
      expect((await window.request('inspect')).blockers).toEqual([])
      settingsDirty = true
      saveSessionCommitDrafts({ [workspace]: 'Work in progress' })

      const reply = await window.request('checkpoint')

      expect(reply.blockers.join(' ')).toMatch(/unsaved settings/i)
      expect(reply.blockers.join(' ')).toMatch(/unsaved commit messages/i)
      expect(discard).not.toHaveBeenCalled()
      expect(loadSessionCommitDrafts()[workspace]).toBe('Work in progress')
      expect(window.staged).toHaveLength(0)
    } finally {
      unregister()
    }
  })

  it('vetoes checkpoint when an unsaved editor appears after a clean inspect', async () => {
    const window = connectWindow()
    expect((await window.request('inspect')).blockers).toEqual([])

    const fileId = openEditor()
    useAppStore.getState().setEditorDraft(fileId, 'Unsaved between inspect and checkpoint')
    useAppStore.getState().markFileDirty(fileId, true)

    const reply = await window.request('checkpoint')

    expect(reply.blockers.join(' ')).toMatch(/unsaved editor changes/i)
    expect(window.staged).toHaveLength(0)
    expect(useAppStore.getState().editorDrafts[fileId]).toBe(
      'Unsaved between inspect and checkpoint'
    )
  })

  it('reports split PTYs, active agents and browser contents even outside the selected view', async () => {
    const window = connectWindow()
    useAppStore.setState({ ptyIdsByTabId: { 'background-split': ['pty-1'] } })
    const store = useAppStore.getState()
    store.setAgentStatus(`background-split:${randomUUID()}`, {
      state: 'working',
      prompt: 'Review the changes'
    })
    const browser = store.createBrowserTab(workspace, 'about:blank', { activate: false })
    try {
      const reply = await window.request('inspect')

      expect(reply.blockers.join(' ')).toMatch(/live terminals/i)
      expect(reply.blockers.join(' ')).toMatch(/active agent sessions/i)
      expect(reply.blockers.join(' ')).toMatch(/browser tabs/i)
      expect(useAppStore.getState().browserTabsByWorktree[workspace]?.[0]?.id).toBe(browser.id)
    } finally {
      for (const pageId of browser.pageIds ?? []) {
        releaseBrowserPageMount(pageId)
      }
    }
  })

  it('reports only remount-losing drafts for the drafts scope', async () => {
    const window = connectWindow()
    useAppStore.setState({
      ptyIdsByTabId: { 'background-split': ['pty-1'] },
      persistedUIWriteInFlightCounts: { sidebarOpen: 1 }
    })
    const store = useAppStore.getState()
    store.setAgentStatus(`background-split:${randomUUID()}`, {
      state: 'working',
      prompt: 'Review the changes'
    })
    const browser = store.createBrowserTab(workspace, 'about:blank', { activate: false })
    let unregister = (): void => {}
    try {
      const live = await window.request('inspect', 'drafts')
      expect(live.blockers).toEqual([])

      unregister = registerWindowCloseGuard(
        () => true,
        () => false
      )
      saveSessionCommitDrafts({ [workspace]: 'Work in progress' })
      const fileId = openEditor()
      useAppStore.getState().setEditorDraft(fileId, 'Unsaved')
      useAppStore.getState().markFileDirty(fileId, true)

      const drafts = await window.request('inspect', 'drafts')
      expect(drafts.blockers.join(' ')).toMatch(/unsaved settings/i)
      expect(drafts.blockers.join(' ')).toMatch(/unsaved commit messages/i)
      expect(drafts.blockers.join(' ')).toMatch(/unsaved editor changes/i)
      expect(drafts.blockers.join(' ')).not.toMatch(
        /terminals|agent sessions|browser tabs|preferences/i
      )

      const full = await window.request('inspect')
      expect(full.blockers.join(' ')).toMatch(/live terminals/i)
    } finally {
      unregister()
      for (const pageId of browser.pageIds ?? []) {
        releaseBrowserPageMount(pageId)
      }
    }
  })

  it('does not proceed when the profile checkpoint cannot reach disk', async () => {
    const flush = vi
      .fn<Window['api']['app']['awaitBeforeUnloadCheckpoint']>()
      .mockRejectedValueOnce(new Error('Profile write failed'))
      .mockResolvedValue(undefined)
    const harness = connectWindow('index', flush)

    const reply = await harness.request('checkpoint')

    expect(reply.blockers.join(' ')).toMatch(/profile write failed/i)
    expect(window.dispatchEvent(new Event('keydown', { cancelable: true }))).toBe(true)

    const retry = await harness.request('checkpoint')
    expect(retry.blockers).toEqual([])
    harness.release(retry.id)
  })

  it('restores a clean editor and pending UI preferences from the durable checkpoint', async () => {
    const flush = Promise.withResolvers<void>()
    const harness = connectWindow('index', () => flush.promise)
    openEditor()
    const sidebarOpen = !useAppStore.getState().sidebarOpen
    useAppStore.setState({ sidebarOpen })
    const pending = harness.request('checkpoint')
    expect(harness.replies).toHaveLength(0)
    expect(window.dispatchEvent(new Event('keydown', { cancelable: true }))).toBe(false)
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)

    flush.resolve()
    const reply = await pending
    expect(reply.blockers).toEqual([])
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
    harness.release(reply.id)
    expect(window.dispatchEvent(new Event('keydown', { cancelable: true }))).toBe(true)

    const staged = harness.staged[0]
    const session = staged?.sessions[0]?.state
    if (!session) {
      throw new Error('Missing workspace checkpoint')
    }
    useAppStore.setState({ ...initialStore, folderWorkspaces: [folder] }, true)
    const restored = useAppStore.getState()
    restored.hydratePersistedUI({ ...getDefaultUIState(), ...staged.ui }, 'startup')
    restored.hydrateWorkspaceSession(session)
    restored.hydrateTabsSession(session)
    restored.hydrateEditorSession(session)

    const hydrated = useAppStore.getState()
    expect(hydrated.activeWorkspaceKey).toBe(workspace)
    expect(hydrated.openFiles.find((file) => file.id === hydrated.activeFileId)).toMatchObject({
      filePath,
      worktreeId: workspace,
      isDirty: false
    })
    expect(hydrated.unifiedTabsByWorktree[workspace]).toContainEqual(
      expect.objectContaining({ contentType: 'editor', entityId: hydrated.activeFileId })
    )
    expect(hydrated.sidebarOpen).toBe(sidebarOpen)
  })

  it('vetoes navigation if live work arrives after the checkpoint acknowledgement', async () => {
    const harness = connectWindow()
    const reply = await harness.request('checkpoint')
    expect(reply.blockers).toEqual([])
    useAppStore.setState({ ptyIdsByTabId: { 'late-terminal': ['live-pty'] } })

    const unloaded = window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

    expect(unloaded).toBe(false)
    harness.release(reply.id)
  })

  it('lets Space participate without writing its mirrored workspace into the profile', async () => {
    const harness = connectWindow('space')
    useAppStore.setState({
      ptyIdsByTabId: { mirrored: ['index-pty'] },
      workspaceSpaceScanning: true
    })
    expect((await harness.request('inspect')).blockers.join(' ')).toMatch(/Space scan/i)
    useAppStore.setState({ workspaceSpaceScanning: false })

    const reply = await harness.request('checkpoint')

    expect(reply.blockers).toEqual([])
    expect(harness.staged).toHaveLength(0)
    harness.release(reply.id)
  })
})
