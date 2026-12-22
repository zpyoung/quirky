import { describe, expect, it, vi } from 'vitest'
import { createEditorStore } from './editor-slice-test-harness'
import { openRepoFile, repoPath } from './editor-tab-fixture'

vi.mock('@/runtime/close-mirrored-editor-tab', () => ({ notifyHostOfMirroredEditorClose: vi.fn() }))

type EditorStore = ReturnType<typeof createEditorStore>

const NOTES = '/repo/notes.md'
const openPreviewTab = (store: EditorStore, relativePath: string) =>
  openRepoFile(store, relativePath, {}, { preview: true })
const openGuideDiffPreview = (store: EditorStore) =>
  store.getState().openDiff('wt-1', '/repo/docs/guide.md', 'docs/guide.md', 'markdown', false, {
    preview: true
  })

/** Per-file view overrides: only the non-default value is stored. */
const overrides = [
  {
    record: 'editorViewMode' as const,
    closed: 'app.ts',
    value: 'changes',
    set: (store: EditorStore, id: string) => store.getState().setEditorViewMode(id, 'changes'),
    reset: (store: EditorStore, id: string) => store.getState().setEditorViewMode(id, 'edit')
  },
  {
    record: 'markdownFrontmatterVisible' as const,
    closed: 'notes.md',
    value: false,
    set: (store: EditorStore, id: string) =>
      store.getState().setMarkdownFrontmatterVisible(id, false),
    reset: (store: EditorStore, id: string) =>
      store.getState().setMarkdownFrontmatterVisible(id, true)
  },
  {
    record: 'markdownTableOfContentsVisible' as const,
    closed: 'notes.md',
    value: true,
    set: (store: EditorStore, id: string) =>
      store.getState().setMarkdownTableOfContentsVisible(id, true),
    reset: (store: EditorStore, id: string) =>
      store.getState().setMarkdownTableOfContentsVisible(id, false)
  },
  {
    record: 'markdownRichModeSizeOverride' as const,
    closed: 'notes.md',
    value: true,
    set: (store: EditorStore, id: string) =>
      store.getState().setMarkdownRichModeSizeOverride(id, true),
    reset: (store: EditorStore, id: string) =>
      store.getState().setMarkdownRichModeSizeOverride(id, false)
  }
]

describe.each(overrides)('createEditorSlice $record', ({ record, closed, value, set, reset }) => {
  it('stores an explicit entry keyed by fileId and deletes it on reset to the default', () => {
    const store = createEditorStore()
    set(store, NOTES)
    expect(store.getState()[record]).toEqual({ [NOTES]: value })

    reset(store, NOTES)
    expect(store.getState()[record]).toEqual({})
  })

  it('is a no-op when resetting a file that never left the default', () => {
    const store = createEditorStore()
    const before = store.getState()[record]

    reset(store, NOTES)

    expect(store.getState()[record]).toBe(before)
  })

  it('drops the entry when the file is closed', () => {
    const store = createEditorStore()
    const id = openRepoFile(store, closed)
    set(store, id)

    store.getState().closeFile(id)

    expect(store.getState()[record]).toEqual({})
  })

  it('drops the entry for a replaced preview tab', () => {
    const store = createEditorStore()
    openPreviewTab(store, 'notes.md')
    set(store, NOTES)

    openPreviewTab(store, 'guide.md')

    expect(store.getState()[record]).toEqual({})
  })
})

describe.each(overrides.slice(1, 3))(
  'createEditorSlice $record shared with a markdown preview',
  ({ record, value, set }) => {
    it('keeps the flag while a preview tab still references the source file', () => {
      const store = createEditorStore()
      openRepoFile(store, 'notes.md')
      store.getState().openMarkdownPreview(repoPath('notes.md'))
      set(store, NOTES)

      store.getState().closeFile(NOTES)
      expect(store.getState()[record]).toEqual({ [NOTES]: value })

      store.getState().closeFile(`markdown-preview::${NOTES}`)
      expect(store.getState()[record]).toEqual({})
    })
  }
)

describe('createEditorSlice markdown view state', () => {
  it('updates stale language metadata when reopening an existing file', () => {
    const store = createEditorStore()
    const filePath = '/repo/notebooks/example.ipynb'
    openRepoFile(store, 'notebooks/example.ipynb', { language: 'json' })

    openRepoFile(store, 'notebooks/example.ipynb', { language: 'notebook' })

    expect(store.getState().openFiles).toEqual([
      expect.objectContaining({ filePath, language: 'notebook' })
    ])
  })

  it('drops markdown view mode for a replaced preview tab', () => {
    const store = createEditorStore()
    openPreviewTab(store, 'docs/README.md')
    store.getState().setMarkdownViewMode('/repo/docs/README.md', 'rich')

    openPreviewTab(store, 'docs/guide.md')

    expect(store.getState().markdownViewMode).toEqual({})
    expect(store.getState().openFiles).toEqual([
      expect.objectContaining({ id: '/repo/docs/guide.md', isPreview: true })
    ])
  })

  function previewedReadme() {
    const store = createEditorStore()
    openPreviewTab(store, 'docs/README.md')
    return store
  }

  function hideAndShow(store: EditorStore): void {
    store.getState().setMarkdownFrontmatterVisible('/repo/docs/README.md', false)
    store.getState().setMarkdownTableOfContentsVisible('/repo/docs/README.md', true)
  }

  it('drops markdown visibility for a preview replaced by a diff', () => {
    const store = previewedReadme()
    hideAndShow(store)

    openGuideDiffPreview(store)

    expect(store.getState().markdownFrontmatterVisible).toEqual({})
    expect(store.getState().markdownTableOfContentsVisible).toEqual({})
  })

  it('keeps markdown visibility when another preview still references a replaced source', () => {
    const store = previewedReadme()
    store.getState().openMarkdownPreview(repoPath('docs/README.md'))
    hideAndShow(store)

    openGuideDiffPreview(store)

    expect(store.getState().markdownFrontmatterVisible).toEqual({ '/repo/docs/README.md': false })
    expect(store.getState().markdownTableOfContentsVisible).toEqual({
      '/repo/docs/README.md': true
    })
  })

  it('keeps the visibility flag when replacing an edit preview referenced by a markdown preview', () => {
    const store = createEditorStore()
    openPreviewTab(store, 'notes.md')
    store.getState().openMarkdownPreview(repoPath('notes.md'), { sourceFileId: NOTES })
    store.getState().setMarkdownFrontmatterVisible(NOTES, false)

    openPreviewTab(store, 'guide.md')

    expect(store.getState().markdownFrontmatterVisible).toEqual({ [NOTES]: false })
  })

  it('drops the visibility flag when all files are closed', () => {
    const store = createEditorStore()
    openRepoFile(store, 'notes.md')
    store.getState().setMarkdownFrontmatterVisible(NOTES, false)

    store.getState().closeAllFiles()

    expect(store.getState().markdownFrontmatterVisible).toEqual({})
  })
})
