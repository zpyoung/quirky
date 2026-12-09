// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { afterEach, expect, it, vi } from 'vitest'
import type { editor } from 'monaco-editor'
import { useMonacoGitBlame } from './use-monaco-git-blame'

type EditorState = {
  openFiles: { id: string }[]
  activeFileId: string
  activeTabType: 'editor' | 'terminal'
  gitStatusHeadByWorktree: Record<string, string>
  statusBarVisible: boolean
  statusBarItems: string[]
}

const store = vi.hoisted((): { current?: UseBoundStore<StoreApi<EditorState>> } => ({}))
const blame = vi.hoisted(() => vi.fn())
vi.mock('@/store', () => ({
  get useAppStore() {
    return store.current
  }
}))
vi.mock('@/lib/monaco-setup', () => ({ monaco: {} }))
vi.mock('@/runtime/runtime-git-blame-client', () => ({ getRuntimeGitBlame: blame }))
vi.mock('./git-blame-target', () => ({
  resolveGitBlameTarget: (_state: EditorState, file: { id: string }) => ({
    git: { target: { kind: 'local' }, worktreeId: 'worktree', worktreePath: '/repo' },
    relativePath: file.id
  })
}))

afterEach(() => {
  cleanup()
  blame.mockReset()
})

function mountedEditor(id: string): editor.IStandaloneCodeEditor {
  const subscription = { dispose: vi.fn() }
  // SAFETY: this fixture models only the Monaco methods read by the blame hook.
  return {
    getId: () => id,
    hasTextFocus: () => false,
    getModel: () => null,
    getPosition: () => null,
    createDecorationsCollection: () => ({ clear: vi.fn() }),
    onDidChangeModelContent: () => subscription,
    onDidChangeCursorPosition: () => subscription,
    onDidFocusEditorText: () => subscription
  } as unknown as editor.IStandaloneCodeEditor
}

it('reads blame only for the front editor as HEAD and visible tabs change', async () => {
  const openFiles = ['front.txt', 'hidden.txt', 'another.txt'].map((id) => ({ id }))
  const useStore = create<EditorState>(() => ({
    openFiles,
    activeFileId: 'front.txt',
    activeTabType: 'editor',
    gitStatusHeadByWorktree: { worktree: 'first-head' },
    statusBarVisible: true,
    statusBarItems: ['git-blame']
  }))
  store.current = useStore
  blame.mockResolvedValue({ kind: 'unavailable' })
  for (const { id } of openFiles) {
    const monaco = mountedEditor(id)
    renderHook(() => useMonacoGitBlame(monaco, id, false, false))
  }
  await act(async () => {})
  expect(blame.mock.calls.map((call) => call[1])).toEqual(['front.txt'])

  await act(async () => useStore.setState({ gitStatusHeadByWorktree: { worktree: 'next-head' } }))
  await act(async () => useStore.setState({ activeFileId: 'another.txt' }))
  await act(async () => useStore.setState({ activeTabType: 'terminal' }))
  await act(async () => useStore.setState({ gitStatusHeadByWorktree: { worktree: 'third-head' } }))
  expect(blame.mock.calls.map((call) => call[1])).toEqual(['front.txt', 'front.txt', 'another.txt'])

  await act(async () => useStore.setState({ activeTabType: 'editor' }))
  expect(blame.mock.calls.map((call) => call[1])).toEqual([
    'front.txt',
    'front.txt',
    'another.txt',
    'another.txt'
  ])
})
