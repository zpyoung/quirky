import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import {
  createEditorStore,
  createEditorTabsStore,
  ownedEditorFileId
} from './editor-slice-test-harness'
import { editorTab, openRepoFile, repoPath } from './editor-tab-fixture'
import type { AppState } from '../types'
import { makeWorktree } from './worktrees-slice-test-fixtures'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '../../runtime/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from '../../runtime/runtime-rpc-client'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import type * as HttpLinkRouting from '@/lib/http-link-routing'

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

const { openOwnedHttpLinkMock } = vi.hoisted(() => ({ openOwnedHttpLinkMock: vi.fn() }))
vi.mock('@/lib/http-link-routing', async (importOriginal) => ({
  // the store module registers its accessors here on import, so keep the real exports
  ...(await importOriginal<typeof HttpLinkRouting>()),
  openOwnedHttpLink: openOwnedHttpLinkMock
}))

type EditorStore = ReturnType<typeof createEditorStore>
type LinkContext = Parameters<AppState['activateMarkdownLink']>[1]

const NOTE = '/repo/docs/note.md'

function activate(store: EditorStore, href: string, ctx: Partial<LinkContext> = {}) {
  return store.getState().activateMarkdownLink(href, {
    sourceFilePath: NOTE,
    worktreeId: 'wt-1',
    worktreeRoot: '/repo',
    ...ctx
  })
}

const previewTab = (filePath: string, patch: Record<string, unknown> = {}) =>
  expect.objectContaining({ filePath, mode: 'edit', isPreview: true, ...patch })

const reveal = (filePath: string, fileId: string, line: number, column = 1) => ({
  filePath,
  fileId,
  line,
  column,
  matchLength: 0
})

function seedSshRepo(store: EditorStore): void {
  store.setState({
    repos: [
      {
        id: 'repo1',
        path: '/repo',
        displayName: 'Repo',
        badgeColor: '#000',
        addedAt: 0,
        connectionId: 'ssh-1'
      }
    ],
    worktreesByRepo: {
      repo1: [makeWorktree({ id: 'wt-1', repoId: 'repo1', path: '/repo', isMainWorktree: true })]
    }
  } as Partial<AppState>)
}

describe('createEditorSlice activateMarkdownLink', () => {
  const openUrlMock = vi.fn()
  const openFileUriMock = vi.fn()
  const pathExistsMock = vi.fn()
  const fsStatMock = vi.fn()
  const runtimeEnvironmentCallMock = vi.fn()
  const runtimeEnvironmentTransportCallMock = vi.fn()

  beforeEach(() => {
    clearRuntimeCompatibilityCacheForTests()
    toastErrorMock.mockReset()
    openUrlMock.mockReset()
    openFileUriMock.mockReset()
    pathExistsMock.mockReset().mockResolvedValue(true)
    fsStatMock.mockReset()
    fsStatMock.mockImplementation(async ({ filePath }: { filePath: string }) => {
      const exists = await pathExistsMock(filePath)
      if (!exists) {
        throw new Error('File not found')
      }
      return { size: 1, isDirectory: false, mtime: 1 }
    })
    runtimeEnvironmentCallMock.mockReset()
    runtimeEnvironmentTransportCallMock.mockReset()
    runtimeEnvironmentCallMock.mockResolvedValue({
      id: 'rpc-1',
      ok: true,
      result: { size: 1, isDirectory: false, mtime: 1 },
      _meta: { runtimeId: 'runtime-source' }
    })
    runtimeEnvironmentTransportCallMock.mockImplementation(
      (args: RuntimeEnvironmentCallRequest) =>
        createCompatibleRuntimeStatusResponseIfNeeded(args, 'runtime-source') ??
        runtimeEnvironmentCallMock(args)
    )
    openOwnedHttpLinkMock.mockReset()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(globalThis as any).window = (globalThis as any).window ?? {}
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(globalThis as any).window.api = {
      shell: {
        openUrl: openUrlMock,
        openFileUri: openFileUriMock,
        pathExists: pathExistsMock
      },
      fs: {
        stat: fsStatMock
      },
      runtimeEnvironments: {
        call: runtimeEnvironmentTransportCallMock
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(globalThis as any).requestAnimationFrame = (cb: (t: number) => void) => {
      cb(0)
      return 0
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('opens in-worktree markdown links as preview edit tabs', async () => {
    const store = createEditorStore()

    await activate(store, './guide.md')

    expect(store.getState().openFiles).toEqual([previewTab('/repo/docs/guide.md')])
    expect(openFileUriMock).not.toHaveBeenCalled()
    expect(openUrlMock).not.toHaveBeenCalled()
  })

  it('opens remote-owned markdown links through the source file runtime owner', async () => {
    const store = createEditorStore()
    store.setState({
      settings: { activeRuntimeEnvironmentId: 'env-active' } as AppState['settings']
    })
    openRepoFile(store, 'docs/note.md', { runtimeEnvironmentId: 'env-source' })

    await activate(store, './guide.md')

    expect(runtimeEnvironmentCallMock).toHaveBeenCalledWith({
      selector: 'env-source',
      method: 'files.stat',
      params: { worktree: 'id:wt-1', relativePath: 'docs/guide.md' },
      timeoutMs: 15_000
    })
    expect(store.getState().openFiles).toEqual([
      expect.objectContaining({ filePath: NOTE, runtimeEnvironmentId: 'env-source' }),
      previewTab('/repo/docs/guide.md', { runtimeEnvironmentId: 'env-source' })
    ])
  })

  it('rejects ambiguous same-path owner fallback and honors an explicit source owner', async () => {
    const store = createEditorStore()
    openRepoFile(store, 'docs/note.md', { runtimeEnvironmentId: 'env-source' })
    openRepoFile(
      store,
      'docs/note.md',
      { runtimeEnvironmentId: null },
      { suppressActiveRuntimeFallback: true }
    )

    await activate(store, 'https://example.com')
    expect(openOwnedHttpLinkMock).not.toHaveBeenCalled()

    await activate(store, 'https://example.com', { sourceOwner: { kind: 'local' } })
    expect(openOwnedHttpLinkMock).toHaveBeenCalledWith(
      'https://example.com/',
      expect.objectContaining({ worktreeId: 'wt-1', sourceOwner: { kind: 'local' } })
    )
  })

  it('stats SSH markdown links through the source worktree connection before opening', async () => {
    const store = createEditorStore()
    seedSshRepo(store)

    await activate(store, './guide.md')

    expect(fsStatMock).toHaveBeenCalledWith({
      filePath: '/repo/docs/guide.md',
      connectionId: 'ssh-1'
    })
    expect(store.getState().openFiles).toEqual([previewTab('/repo/docs/guide.md')])
  })

  it('does not open linked markdown directories as files', async () => {
    const store = createEditorStore()
    fsStatMock.mockResolvedValueOnce({ size: 1, isDirectory: true, mtime: 1 })

    await activate(store, './guide.md')

    expect(store.getState().openFiles).toEqual([])
    expect(toastErrorMock).toHaveBeenCalledWith('Cannot open directory: docs/guide.md')
  })

  it('can open a local file without adopting the currently active runtime owner', () => {
    const store = createEditorStore()
    store.setState({
      settings: { activeRuntimeEnvironmentId: 'env-active' } as AppState['settings']
    })
    const filePath = '/remote/.quirky/drops/log.txt'

    openRepoFile(
      store,
      '.quirky/drops/log.txt',
      { filePath, language: 'text' },
      { suppressActiveRuntimeFallback: true }
    )

    expect(store.getState().openFiles[0]).toMatchObject({ filePath })
    expect(store.getState().openFiles[0]?.runtimeEnvironmentId).toBeNull()
  })

  it('toasts when the markdown target is missing', async () => {
    const store = createEditorStore()
    pathExistsMock.mockResolvedValue(false)

    await activate(store, './missing.md')

    expect(toastErrorMock).toHaveBeenCalledWith('File not found: docs/missing.md')
    expect(store.getState().openFiles).toEqual([])
    expect(openFileUriMock).not.toHaveBeenCalled()
  })

  it('sets source view mode when the link has a line anchor', async () => {
    const store = createEditorStore()
    const guide = '/repo/docs/guide.md'

    await activate(store, './guide.md#L10')

    expect(store.getState().markdownViewMode[guide]).toBe('source')
    expect(store.getState().pendingEditorReveal).toEqual(reveal(guide, guide, 10))
  })

  it('cancels superseded line-anchor reveal frames', async () => {
    const store = createEditorStore()
    let nextFrameId = 1
    const pendingFrames = new Map<number, FrameRequestCallback>()
    const canceledFrameIds = new Set<number>()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const frameId = nextFrameId++
      pendingFrames.set(frameId, callback)
      return frameId
    })
    vi.stubGlobal('cancelAnimationFrame', (frameId: number) => {
      canceledFrameIds.add(frameId)
      pendingFrames.delete(frameId)
    })

    await activate(store, './first.md#L3')
    await activate(store, './second.md#L9')

    expect(canceledFrameIds).toContain(1)
    while (pendingFrames.size > 0) {
      const nextPendingFrame = pendingFrames.entries().next()
      if (nextPendingFrame.done) {
        break
      }
      const [frameId, callback] = nextPendingFrame.value
      pendingFrames.delete(frameId)
      callback(0)
    }
    const second = '/repo/docs/second.md'
    expect(store.getState().pendingEditorReveal).toEqual(reveal(second, second, 9))
  })

  it('reveals active-runtime markdown line anchors on the owner-qualified tab id', async () => {
    const store = createEditorStore()
    const guide = '/repo/docs/guide.md'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store under test reads only these fields of the partial state.
    store.setState({
      settings: { activeRuntimeEnvironmentId: 'env-active' } as AppState['settings'],
      // The server's rows are stamped as they land; focus alone never names a file's owner.
      worktreesByRepo: {
        'wt-1': [
          makeWorktree({
            id: 'wt-1',
            repoId: 'wt-1',
            path: '/repo',
            hostId: 'runtime:env-active',
            runtimeOwnerEnvironmentId: 'env-active'
          })
        ]
      },
      openFiles: [editorTab(guide, { ...repoPath('docs/guide.md'), runtimeEnvironmentId: null })]
    } as Partial<AppState>)
    const activeRuntimeFileId = ownedEditorFileId(guide, 'wt-1', 'env-active')

    await activate(store, './guide.md#L10')

    expect(store.getState().markdownViewMode[activeRuntimeFileId]).toBe('source')
    expect(store.getState().markdownViewMode[guide]).toBeUndefined()
    expect(store.getState().pendingEditorReveal).toEqual(reveal(guide, activeRuntimeFileId, 10))
  })

  it('sets line-anchor source mode on the owner-qualified target id', async () => {
    const store = createEditorStore()
    openRepoFile(store, 'docs/note.md')
    openRepoFile(
      store,
      'docs/note.md',
      { worktreeId: FLOATING_TERMINAL_WORKTREE_ID, runtimeEnvironmentId: null },
      { suppressActiveRuntimeFallback: true }
    )
    const floatingFileId = ownedEditorFileId(NOTE, FLOATING_TERMINAL_WORKTREE_ID, null)

    await activate(store, './note.md#L3', {
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      runtimeEnvironmentId: null
    })

    expect(store.getState().markdownViewMode[floatingFileId]).toBe('source')
    expect(store.getState().markdownViewMode[NOTE]).toBeUndefined()
    expect(store.getState().pendingEditorReveal).toEqual(reveal(NOTE, floatingFileId, 3))
  })

  it('delegates external links to the owner-aware dispatcher with the source worktree', async () => {
    const store = createEditorStore()
    await activate(store, 'https://example.com')
    expect(openOwnedHttpLinkMock).toHaveBeenCalledWith(
      'https://example.com/',
      expect.objectContaining({ worktreeId: 'wt-1', sourceOwner: { kind: 'local' } })
    )
    expect(openUrlMock).not.toHaveBeenCalled()
    expect(store.getState().openFiles).toEqual([])
  })

  it('does not rescan legacy owner state when the source owner is explicit', async () => {
    const store = createEditorStore()
    for (const key of ['openFiles', 'repos', 'worktreesByRepo', 'folderWorkspaces'] as const) {
      Object.defineProperty(store.getState(), key, {
        configurable: true,
        get: () => {
          throw new Error(`explicit owner must not read ${key}`)
        }
      })
    }

    await activate(store, 'https://example.com', { sourceOwner: { kind: 'local' } })

    expect(openOwnedHttpLinkMock).toHaveBeenCalledWith(
      'https://example.com/',
      expect.objectContaining({ worktreeId: 'wt-1', sourceOwner: { kind: 'local' } })
    )
  })

  it.each([
    ['in-worktree file links', './image.png', '/repo/docs/image.png', 'docs/image.png'],
    [
      'explicit file URLs inside the worktree',
      'file:///repo/docs/image.png',
      '/repo/docs/image.png',
      'docs/image.png'
    ],
    [
      'explicit file URLs outside the worktree, as user-named tabs,',
      'file:///tmp/image.png',
      '/tmp/image.png',
      '/tmp/image.png'
    ]
  ])('opens %s in Quirky', async (_name, href, filePath, relativePath) => {
    const store = createEditorStore()
    await activate(store, href)
    expect(store.getState().openFiles).toEqual([previewTab(filePath, { relativePath })])
    expect(openFileUriMock).not.toHaveBeenCalled()
  })

  it('reveals line targets for non-markdown file links', async () => {
    const store = createEditorStore()
    const viewer = '/repo/src/PdfViewer.tsx'
    await activate(store, '../src/PdfViewer.tsx:142:7')

    expect(store.getState().openFiles).toEqual([
      previewTab(viewer, { relativePath: 'src/PdfViewer.tsx' })
    ])
    expect(store.getState().pendingEditorReveal).toEqual(reveal(viewer, viewer, 142, 7))
  })

  it('blocks external file URLs from SSH markdown sources', async () => {
    const store = createEditorStore()
    seedSshRepo(store)

    await activate(store, 'file:///tmp/image.png')

    expect(store.getState().openFiles).toEqual([])
    expect(toastErrorMock).toHaveBeenCalledWith(
      'Opening remote paths in the local OS is not available.'
    )
  })

  it('activates same-file line anchors via setActiveFile without opening a new tab', async () => {
    const store = createEditorStore()
    openRepoFile(store, 'docs/note.md')
    const openCountBefore = store.getState().openFiles.length

    await activate(store, './note.md#L3')

    expect(store.getState().openFiles).toHaveLength(openCountBefore)
    expect(store.getState().markdownViewMode[NOTE]).toBe('source')
    expect(store.getState().pendingEditorReveal?.line).toBe(3)
  })
})

it('drops a heading anchor armed by an earlier link open so a later open does not jump', () => {
  const store = createEditorTabsStore()
  store.setState({ pendingMarkdownAnchor: { fileId: '/repo/docs/guide.md', anchor: 'install' } })

  openRepoFile(store, 'docs/guide.md')

  expect(store.getState().openFiles.map((file) => file.filePath)).toEqual(['/repo/docs/guide.md'])
  expect(store.getState().pendingMarkdownAnchor).toBeNull()
})
