import { describe, expect, it, vi } from 'vitest'
import { createEditorStore, ownedEditorFileId } from './editor-slice-test-harness'
import { editorTab, openRepoFile, repoPath } from './editor-tab-fixture'
import type { AppState } from '../types'
import type { OpenFile } from './editor'
import { isClientLocalReadOnlyTab } from '@/lib/local-file-access'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/runtime/close-mirrored-editor-tab', () => ({
  notifyHostOfMirroredEditorClose: vi.fn()
}))

const README = '/repo/docs/README.md'
const readme = () => repoPath('docs/README.md')
const floatingReadme = () =>
  repoPath('README.md', {
    filePath: README,
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    runtimeEnvironmentId: null
  })

function previewsOf(store: ReturnType<typeof createEditorStore>) {
  return store.getState().openFiles.filter((file) => file.mode === 'markdown-preview')
}

describe('createEditorSlice openMarkdownPreview', () => {
  it('keeps external SSH ownership after the source edit tab closes', () => {
    const store = createEditorStore()
    const notes = { filePath: '/tmp/notes.md', relativePath: '/tmp/notes.md' }
    openRepoFile(store, 'notes.md', { ...notes, externalSshTargetId: 'ssh-1' })

    store
      .getState()
      .openMarkdownPreview(repoPath('notes.md', notes), { sourceFileId: '/tmp/notes.md' })
    store.getState().closeFile('/tmp/notes.md')

    expect(store.getState().openFiles).toEqual([
      expect.objectContaining({
        id: 'markdown-preview::/tmp/notes.md',
        externalSshTargetId: 'ssh-1'
      })
    ])
  })

  it('opens markdown preview as a separate read-only tab', () => {
    const store = createEditorStore()

    openRepoFile(store, 'docs/README.md')
    store.getState().openMarkdownPreview(readme())

    expect(store.getState().openFiles).toEqual([
      expect.objectContaining({ id: README, mode: 'edit' }),
      expect.objectContaining({
        id: `markdown-preview::${README}`,
        mode: 'markdown-preview',
        markdownPreviewSourceFileId: README
      })
    ])
    expect(store.getState().activeFileId).toBe(`markdown-preview::${README}`)
  })

  it('retargets an existing preview tab instead of duplicating it', () => {
    const store = createEditorStore()

    store.getState().openMarkdownPreview(readme())
    store.getState().openMarkdownPreview(readme(), { anchor: 'install' })

    expect(store.getState().openFiles).toEqual([
      expect.objectContaining({
        id: `markdown-preview::${README}`,
        mode: 'markdown-preview',
        markdownPreviewAnchor: 'install'
      })
    ])
  })

  it('keeps preview-only same-path markdown previews separate by owner', () => {
    const store = createEditorStore()
    const floatingSourceId = ownedEditorFileId(README, FLOATING_TERMINAL_WORKTREE_ID, null)

    store.getState().openMarkdownPreview(readme())
    store.getState().openMarkdownPreview(floatingReadme())

    expect(previewsOf(store)).toEqual([
      expect.objectContaining({
        id: `markdown-preview::${README}`,
        markdownPreviewSourceFileId: README,
        worktreeId: 'wt-1'
      }),
      expect.objectContaining({
        id: `markdown-preview::${floatingSourceId}`,
        markdownPreviewSourceFileId: floatingSourceId,
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID
      })
    ])
  })

  it('keeps same-path markdown previews separate by source owner', () => {
    const store = createEditorStore()

    openRepoFile(store, 'docs/README.md')
    store
      .getState()
      .openFile({ ...floatingReadme(), mode: 'edit' }, { suppressActiveRuntimeFallback: true })
    const floatingFile = store
      .getState()
      .openFiles.find((file) => file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID)
    expect(floatingFile).toBeDefined()

    store.getState().openMarkdownPreview(readme())
    store.getState().openMarkdownPreview(floatingReadme(), { sourceFileId: floatingFile?.id })

    expect(previewsOf(store)).toHaveLength(2)
    expect(previewsOf(store).map((file) => file.markdownPreviewSourceFileId)).toEqual([
      README,
      floatingFile?.id
    ])
  })

  it('uses the resolved active runtime owner when opening markdown previews', () => {
    const store = createEditorStore()
    store.setState({
      settings: { activeRuntimeEnvironmentId: 'env-active' } as AppState['settings'],
      openFiles: [
        editorTab(README, readme()),
        editorTab('editor:wt-1:env-active:readme', {
          ...readme(),
          runtimeEnvironmentId: 'env-active'
        })
      ]
    } as Partial<AppState>)

    store.getState().openMarkdownPreview(readme())

    expect(store.getState().openFiles.at(-1)).toMatchObject({
      mode: 'markdown-preview',
      runtimeEnvironmentId: 'env-active',
      markdownPreviewSourceFileId: 'editor:wt-1:env-active:readme'
    })
  })
})

const PREVIEW_INPUT = {
  filePath: '/tmp/task/brief.md',
  relativePath: '/tmp/task/brief.md',
  worktreeId: 'wt-1',
  runtimeEnvironmentId: 'env-1',
  language: 'markdown'
}

function grantedSourceTab(grantId: string): OpenFile {
  return {
    id: 'brief-source',
    ...PREVIEW_INPUT,
    isDirty: false,
    readOnly: true,
    terminalArtifactGrantId: grantId,
    mode: 'edit'
  }
}

describe('markdown preview read authority (#31034)', () => {
  it('reads a terminal-opened host file with its source tab grant', () => {
    const store = createEditorStore()
    store.setState({ openFiles: [grantedSourceTab('grant-1')] })

    store.getState().openMarkdownPreview(PREVIEW_INPUT, { sourceFileId: 'brief-source' })

    expect(store.getState().openFiles.at(-1)).toMatchObject({
      id: 'markdown-preview::brief-source',
      mode: 'markdown-preview',
      runtimeEnvironmentId: 'env-1',
      terminalArtifactGrantId: 'grant-1',
      readOnly: true
    })
  })

  it('moves an open preview to the source tab fresh grant', () => {
    const store = createEditorStore()
    store.setState({ openFiles: [grantedSourceTab('grant-1')] })
    store.getState().openMarkdownPreview(PREVIEW_INPUT, { sourceFileId: 'brief-source' })

    store.setState({
      openFiles: [
        grantedSourceTab('grant-2'),
        ...store.getState().openFiles.filter((file) => file.id !== 'brief-source')
      ]
    })
    store.getState().openMarkdownPreview(PREVIEW_INPUT, { sourceFileId: 'brief-source' })

    const previews = store
      .getState()
      .openFiles.filter((file) => file.id === 'markdown-preview::brief-source')
    expect(previews).toEqual([
      expect.objectContaining({ terminalArtifactGrantId: 'grant-2', fileContentReloadNonce: 1 })
    ])
  })

  it('keeps a client-local file preview on this computer in an SSH workspace', () => {
    const store = createEditorStore()
    const notes = repoPath('notes.md', {
      filePath: '/Users/me/notes.md',
      relativePath: '/Users/me/notes.md',
      worktreeId: 'wt-ssh',
      runtimeEnvironmentId: null
    })
    store.setState({
      openFiles: [editorTab('local-notes', { ...notes, readOnly: true })]
    })

    store.getState().openMarkdownPreview(notes, { sourceFileId: 'local-notes' })

    expect(store.getState().openFiles.at(-1)).toMatchObject({
      mode: 'markdown-preview',
      runtimeEnvironmentId: null,
      readOnly: true
    })
    const preview = store.getState().openFiles.at(-1)
    expect(preview?.terminalArtifactGrantId).toBeUndefined()
    expect(preview && isClientLocalReadOnlyTab(preview)).toBe(true)
  })

  it('keeps the grant when a preview is retargeted after its source tab closed', () => {
    const store = createEditorStore()
    store.setState({ openFiles: [grantedSourceTab('grant-1')] })
    store.getState().openMarkdownPreview(PREVIEW_INPUT, { sourceFileId: 'brief-source' })
    store.setState({
      openFiles: store.getState().openFiles.filter((file) => file.id !== 'brief-source')
    })

    store
      .getState()
      .openMarkdownPreview(PREVIEW_INPUT, { sourceFileId: 'brief-source', anchor: 'plan' })

    const [retargeted] = store.getState().openFiles
    expect(retargeted?.fileContentReloadNonce).toBeUndefined()
    expect(store.getState().openFiles).toEqual([
      expect.objectContaining({
        id: 'markdown-preview::brief-source',
        markdownPreviewAnchor: 'plan',
        terminalArtifactGrantId: 'grant-1',
        readOnly: true
      })
    ])
  })
})
