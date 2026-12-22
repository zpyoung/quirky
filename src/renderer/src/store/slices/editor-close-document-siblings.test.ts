import type { StoreApi } from 'zustand/vanilla'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../types'
import type { OpenFile } from './editor'
import { createEditorTabsStore } from './editor-slice-test-harness'
import { openRepoFile } from './editor-tab-fixture'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace-tab-commands'
import { captureEditorFileOperationProvenance } from '@/lib/editor-file-operation-owner'

const live = vi.hoisted((): { store: StoreApi<AppState> | null } => ({ store: null }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => {
      if (!live.store) {
        throw new Error('No test store')
      }
      return live.store.getState()
    }
  }
}))

let store: StoreApi<AppState>
let file: OpenFile

beforeEach(() => {
  store = createEditorTabsStore()
  live.store = store
  openRepoFile(store, 'note.md')
  const opened = store.getState().openFiles[0]
  if (!opened) {
    throw new Error('Document did not open')
  }
  file = opened
})

afterEach(() => {
  live.store = null
  vi.unstubAllGlobals()
})

function addSibling(overrides: Partial<OpenFile> = {}): OpenFile {
  const sibling = { ...file, id: 'duplicate-record', ...overrides }
  store.setState({ openFiles: [...store.getState().openFiles, sibling] })
  store.getState().createUnifiedTab(sibling.worktreeId, 'editor', {
    id: 'duplicate-tab',
    entityId: sibling.id,
    label: 'note.md',
    activate: false
  })
  return sibling
}

const tabsOfWorktree = () => store.getState().unifiedTabsByWorktree['wt-1']

function documentTab() {
  const tab = tabsOfWorktree().find((entry) => entry.entityId === file.id)
  if (!tab) {
    throw new Error('Document tab did not open')
  }
  return tab
}

function addSplitView(): void {
  const originalTab = documentTab()
  const split = store
    .getState()
    .createUnifiedTabInSplit(
      'wt-1',
      'editor',
      { sourceGroupId: originalTab.groupId, splitDirection: 'right' },
      { id: 'second-pane-tab', entityId: file.id, label: 'note.md', activate: false }
    )
  expect(split?.groupId).toBeTruthy()
  expect(split?.groupId).not.toBe(originalTab.groupId)
  expect(store.getState().groupsByWorktree['wt-1']).toHaveLength(2)
}

function closeTab(tabId: string): void {
  expect(
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: 'wt-1', tabId }
    })
  ).toBe(true)
}

function capturedProvenance() {
  const provenance = file.operationProvenance
  if (!provenance) {
    throw new Error('Owner provenance did not capture')
  }
  return provenance
}

function otherGeneration(): Partial<OpenFile> {
  const provenance = capturedProvenance()
  return {
    operationProvenance: {
      ...provenance,
      generation: { ...provenance.generation, runtimeConnectionGeneration: 9 }
    }
  }
}

const emptyFileStat = { size: 0, isDirectory: false, mtime: 0 }
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

function stubFs(stat = vi.fn(async () => emptyFileStat)) {
  const deletePath = vi.fn(async () => {})
  vi.stubGlobal('window', { api: { fs: { stat, deletePath } } })
  return { stat, deletePath }
}

type CloseAction = 'closeFile' | 'closeAllFiles'

function close(action: CloseAction): void {
  if (action === 'closeFile') {
    store.getState().closeFile(file.id)
  } else {
    store.getState().closeAllFiles()
  }
}

describe('closing duplicate document records', () => {
  it('closes clean duplicate records for the same document owner', () => {
    addSibling()
    store.getState().closeFile(file.id)
    expect(store.getState().openFiles).toEqual([])
    expect(tabsOfWorktree()).toEqual([])
    expect(store.getState().groupsByWorktree['wt-1'][0]?.recentTabIds).toEqual([])
    expect(store.getState().recentlyClosedEditorTabsByWorktree['wt-1']).toHaveLength(1)
  })

  it('removes both file and unified tab ids from the persisted tab order', () => {
    const sibling = addSibling()
    const tabIds = tabsOfWorktree().map((tab) => tab.id)
    store.setState({
      tabBarOrderByWorktree: { 'wt-1': [file.id, sibling.id, ...tabIds, 'survivor'] }
    })
    store.getState().closeFile(file.id)
    expect(store.getState().tabBarOrderByWorktree['wt-1']).toEqual(['survivor'])
  })

  it('document close removes every tab linked to that record', () => {
    addSplitView()
    store.getState().closeFile(file.id)
    expect(tabsOfWorktree()).toEqual([])
  })

  it('closing one pane tab preserves the document and its other view', () => {
    const originalTab = documentTab()
    addSplitView()
    closeTab(originalTab.id)
    expect(store.getState().openFiles).toEqual([file])
    expect(tabsOfWorktree().map((tab) => tab.id)).toEqual(['second-pane-tab'])
  })

  it('keeps a pinned clean sibling, closing only the named record and tab', () => {
    const sibling = addSibling()
    store.getState().pinTab('duplicate-tab')
    expect(tabsOfWorktree().find((tab) => tab.id === 'duplicate-tab')?.isPinned).toBe(true)
    expect(store.getState().openFiles.map((open) => open.id)).toEqual([file.id, sibling.id])
    store.getState().closeFile(file.id)
    expect(store.getState().openFiles).toEqual([sibling])
    expect(tabsOfWorktree().map((tab) => [tab.id, tab.entityId])).toEqual([
      ['duplicate-tab', 'duplicate-record']
    ])
  })

  it.each([undefined, '', 'divergent pending text'])(
    'preserves a dirty sibling draft: %s',
    (draft) => {
      const sibling = addSibling({ isDirty: draft === undefined })
      if (draft !== undefined) {
        store.setState({ editorDrafts: { [sibling.id]: draft } })
      }
      store.getState().closeFile(file.id)
      expect(store.getState().openFiles).toEqual([sibling])
      if (draft !== undefined) {
        expect(store.getState().editorDrafts[sibling.id]).toBe(draft)
      }
    }
  )

  it.each<[string, () => Partial<OpenFile>]>([
    ['the same path on another runtime owner', () => ({ runtimeEnvironmentId: 'other-runtime' })],
    ['the same path on an external SSH target', () => ({ externalSshTargetId: 'other-ssh' })],
    ['the same path in another worktree', () => ({ worktreeId: 'wt-2' })],
    ['a sibling with different captured owner provenance', otherGeneration],
    ['a read-only sibling', () => ({ readOnly: true })],
    ['a diff sibling', () => ({ mode: 'diff' })]
  ])('preserves %s', (_name, overrides) => {
    const sibling = addSibling(overrides())
    store.getState().closeFile(file.id)
    expect(store.getState().openFiles).toEqual([sibling])
  })

  it('closes a disconnected runtime document without requiring its worktree catalog', () => {
    const provenance = capturedProvenance()
    file = {
      ...file,
      runtimeEnvironmentId: 'offline-owner',
      operationProvenance: {
        ...provenance,
        generation: {
          ...provenance.generation,
          route: { executionHostId: 'runtime:offline-owner', runtimeEnvironmentId: 'offline-owner' }
        }
      }
    }
    store.setState({ openFiles: [file], worktreesByRepo: {}, runtimeEnvironments: [] })
    addSibling()
    closeTab(documentTab().id)
    expect(store.getState().openFiles).toEqual([])
    expect(tabsOfWorktree()).toEqual([])
  })

  it.each([undefined, '', 'pending sibling text'])(
    'close-all preserves the backing file of a dirty duplicate: %s',
    async (draft) => {
      const { stat, deletePath } = stubFs()
      file = { ...file, isUntitled: true }
      store.setState({ openFiles: [file] })
      const sibling = addSibling({ isDirty: draft === undefined })
      if (draft !== undefined) {
        store.setState({ editorDrafts: { [sibling.id]: draft } })
      }
      store.getState().closeAllFiles()
      await settle()
      expect(stat).not.toHaveBeenCalled()
      expect(deletePath).not.toHaveBeenCalled()
      expect(store.getState().openFiles).toEqual([])
    }
  )

  it.each(['closeFile', 'closeAllFiles'] as const)(
    '%s retains the backing file when the selected untitled document has an empty draft',
    async (action) => {
      const { stat, deletePath } = stubFs()
      store.setState({
        openFiles: [{ ...file, isUntitled: true }],
        editorDrafts: { [file.id]: '' }
      })
      close(action)
      await settle()
      expect(stat).not.toHaveBeenCalled()
      expect(deletePath).not.toHaveBeenCalled()
      expect(store.getState().recentlyClosedEditorTabsByWorktree['wt-1']).toHaveLength(1)
    }
  )

  it.each(['closeFile', 'closeAllFiles'] as const)(
    '%s cancels placeholder deletion when its document reopens during stat',
    async (action) => {
      let finishStat: ((value: typeof emptyFileStat) => void) | undefined
      const { stat, deletePath } = stubFs(
        vi.fn(
          () =>
            new Promise<typeof emptyFileStat>((resolve) => {
              finishStat = resolve
            })
        )
      )
      store.setState({ openFiles: [{ ...file, isUntitled: true }] })
      close(action)
      expect(stat).toHaveBeenCalledTimes(1)
      store.getState().openFile(file)
      if (!finishStat) {
        throw new Error('Stat did not start')
      }
      finishStat(emptyFileStat)
      await settle()
      expect(deletePath).not.toHaveBeenCalled()
      expect(store.getState().openFiles).toHaveLength(1)
    }
  )

  it.each<[string, () => Partial<OpenFile>]>([
    ['edit', () => ({})],
    ['read-only', () => ({ readOnly: true })],
    ['diff', () => ({ mode: 'diff' })],
    ['old-generation', otherGeneration],
    ['external-ssh', () => ({})],
    ['uncaptured-owner', () => ({ readOnly: true, operationProvenance: undefined })],
    ['other-workspace', () => ({ worktreeId: 'folder:overlapping-workspace' })]
  ])(
    'keeps an untouched placeholder backing a surviving sibling draft: %s',
    async (view, patch) => {
      const directory = await mkdtemp(join(tmpdir(), 'quirky-close-draft-'))
      const targetPath = join(directory, 'untitled.md')
      const deletions: Promise<void>[] = []
      const deletePath = vi.fn(({ targetPath: path }: { targetPath: string }) => {
        const deletion = rm(path, { force: true })
        deletions.push(deletion)
        return deletion
      })
      vi.stubGlobal('window', {
        api: { fs: { stat: vi.fn(async () => emptyFileStat), deletePath } }
      })
      try {
        await writeFile(targetPath, '')
        file = { ...file, filePath: targetPath, relativePath: 'untitled.md', isUntitled: true }
        if (view === 'external-ssh') {
          store.setState({
            repos: store.getState().repos.map((repo) => ({ ...repo, connectionId: 'same-ssh' })),
            sshConnectionStates: new Map([
              [
                'same-ssh',
                {
                  targetId: 'same-ssh',
                  status: 'connected',
                  error: null,
                  reconnectAttempt: 0,
                  connectionGeneration: 7
                }
              ]
            ])
          })
          file = {
            ...file,
            externalSshTargetId: 'same-ssh',
            operationProvenance: captureEditorFileOperationProvenance(
              store.getState(),
              file.worktreeId,
              undefined,
              false
            )
          }
        }
        store.setState({ openFiles: [file] })
        const sibling = addSibling({ isDirty: true, ...patch() })
        store.setState({ editorDrafts: { [sibling.id]: 'unsaved sibling text' } })
        store.getState().closeFile(file.id)
        await settle()
        await Promise.all(deletions)
        expect(deletePath).not.toHaveBeenCalled()
        expect(await readFile(targetPath, 'utf8')).toBe('')
        expect(store.getState().openFiles).toEqual([sibling])
        expect(store.getState().editorDrafts[sibling.id]).toBe('unsaved sibling text')
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
  )
})

describe('setActiveFile with an id that has no open file', () => {
  it.each([undefined, 'wt-1'])(
    'leaves the in-memory and persisted per-workspace active file unchanged (target %s)',
    (target) => {
      expect(store.getState().activeFileId).toBe(file.id)
      expect(store.getState().activeFileIdByWorktree['wt-1']).toBe(file.id)
      store.getState().setActiveFile('editor:ghost-pane', target)
      expect(store.getState().activeFileId).toBe(file.id)
      expect(store.getState().activeFileIdByWorktree['wt-1']).toBe(file.id)
    }
  )
})
