// @vitest-environment happy-dom
import { StrictMode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree, TEST_REPO } from '@/store/slices/worktrees-slice-test-fixtures'
import { createCompatibleRuntimeStatusResponseIfNeeded } from '@/runtime/runtime-compatibility-test-fixture'
import type { DirEntry } from '../../../../shared/filesystem-entry-types'
import {
  dirEntryPageAfter,
  dirListingTooLargeForRemoteMessage,
  FILE_READ_DIR_MAX_PAGE_ENTRIES as PAGE,
  type DirEntryCursor
} from '../../../../shared/file-dir-page'
import { FILE_READ_DIR_PAGED_RUNTIME_CAPABILITY } from '../../../../shared/files-runtime-capabilities'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import { FileExplorerRow } from './FileExplorerRow'
import { FileExplorerVirtualRows } from './FileExplorerVirtualRows'
import { getExplorerEffectiveExpanded } from './file-explorer-display-root'
import { visit } from './file-explorer-element-tree-test-harness'
import { createFileExplorerRowProjection } from './file-explorer-row-projection'
import { directoryNode } from './file-explorer-tree-node-test-fixtures'
import { useFileExplorerTreeLoadEffects } from './use-file-explorer-tree-load-effects'
import { useFileExplorerTree } from './useFileExplorerTree'
import { useFileExplorerVisibleRowProjection } from './useFileExplorerVisibleRowProjection'

const WT = 'repo1::/repo'
const OTHER_WT = 'repo1::/other'
const initialState = useAppStore.getInitialState()

const file = (name: string): DirEntry => ({ name, isDirectory: false, isSymlink: false })
const link = (isDirectory = true): DirEntry => ({ name: 'link', isDirectory, isSymlink: true })

/** Stands in for the disk on both transports; `read` is keyed by absolute path. */
const read = vi.fn<(path: string) => Promise<DirEntry[]>>()
const readPaths = () => read.mock.calls.map(([path]) => path)

function hold(): (entries?: DirEntry[]) => void {
  const gate = Promise.withResolvers<DirEntry[]>()
  read.mockReturnValueOnce(gate.promise)
  return (entries = []) => gate.resolve(entries)
}

const readDir = vi.fn(({ dirPath }: { dirPath: string }) => read(dirPath))

async function runtimeCall(args: {
  method: string
  params?: { relativePath: string; after?: DirEntryCursor; limit?: number }
}) {
  const status = createCompatibleRuntimeStatusResponseIfNeeded(args)
  if (status || !args.params) {
    return status
  }
  const { relativePath, after, limit } = args.params
  const entries = await read(relativePath ? `/repo/${relativePath}` : '/repo')
  if (limit) {
    return { ok: true, result: dirEntryPageAfter(entries, after, limit) }
  }
  return entries.length > PAGE
    ? {
        ok: false,
        error: { code: 'too_large', message: dirListingTooLargeForRemoteMessage(entries.length) }
      }
    : { ok: true, result: entries }
}

function seedHost(hostId: ExecutionHostId = 'local') {
  const worktree = (id: string) => makeWorktree({ id, repoId: 'repo1', path: '/repo', hostId })
  useAppStore.setState({
    repos: [{ ...TEST_REPO, path: '/repo', executionHostId: hostId }],
    worktreesByRepo: { repo1: [worktree(WT), worktree(OTHER_WT)] },
    runtimeStatusByEnvironmentId: new Map()
  })
}

beforeEach(() => {
  read.mockReset().mockResolvedValue([])
  readDir.mockClear()
  useAppStore.setState(initialState, true)
  seedHost()
  Object.assign(window, {
    api: { fs: { readDir }, runtimeEnvironments: { call: runtimeCall } }
  })
})
afterEach(cleanup)

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

function renderTree(expanded = new Set<string>()) {
  return renderHook(({ worktreeId }) => useFileExplorerTree('/repo', expanded, worktreeId), {
    initialProps: { worktreeId: WT }
  })
}
type Tree = ReturnType<typeof renderTree>['result']

const load = (tree: Tree, path: string, depth = 0, force = false) =>
  act(async () => void (await tree.current.loadDir(path, depth, { force })))
const refresh = async (tree: Tree) => {
  let outcome = ''
  await act(async () => {
    outcome = await tree.current.refreshTree()
  })
  return outcome
}
const names = (tree: Tree, path: string) =>
  tree.current.dirCache[path].children.map((child) => child.name)

/** The tree wired to its load effects and row projection, as FileExplorer mounts them. */
function renderExplorer({ strict = false, expanded = new Set<string>() } = {}) {
  const projections = new Set<unknown>()
  const resetSelection = vi.fn()
  const clearNameFilter = vi.fn()
  const hook = renderHook(
    (props: { visible: boolean; expanded: Set<string> }) => {
      const tree = useFileExplorerTree('/repo', props.expanded, WT)
      useFileExplorerTreeLoadEffects({
        ...tree,
        visibleFilesWorktreePath: props.visible ? '/repo' : null,
        expanded: props.expanded,
        resetSelection,
        clearNameFilter,
        workspaceKey: 'workspace-1'
      })
      const { rowProjection } = useFileExplorerVisibleRowProjection(
        WT,
        '/repo',
        tree.dirCache,
        props.expanded,
        false,
        true
      )
      projections.add(rowProjection)
      return tree
    },
    {
      initialProps: { visible: true, expanded },
      wrapper: strict ? StrictMode : undefined
    }
  )
  return { ...hook, rebuilds: () => projections.size }
}

it('stops a retired tree before its root response can launch expanded-directory reads', async () => {
  seedHost('runtime:host-a')
  const release = hold()
  const hook = renderTree(new Set(['/repo/subdir']))
  let outcome!: Promise<string>
  act(() => {
    outcome = hook.result.current.refreshTree()
  })
  await settle()
  hook.unmount()
  release()
  expect(await outcome).toBe('superseded')
  expect(read).toHaveBeenCalledTimes(1)
})

it('cancels queued remote directory reads when an expanded refresh is retired', async () => {
  seedHost('runtime:host-a')
  const gate = Promise.withResolvers<DirEntry[]>()
  read.mockImplementation((path) => (path === '/repo' ? Promise.resolve([]) : gate.promise))
  const hook = renderTree(new Set(Array.from({ length: 20 }, (_, i) => `/repo/dir-${i}`)))
  let outcome!: Promise<string>
  act(() => {
    outcome = hook.result.current.refreshTree()
  })
  await settle()
  expect(read).toHaveBeenCalledTimes(9)
  hook.unmount()
  gate.resolve([])
  expect(await outcome).toBe('superseded')
  expect(read).toHaveBeenCalledTimes(9)
})

it('restarts the initial read after StrictMode retires the first effect lifetime', async () => {
  read.mockResolvedValue([file('fresh.txt')])
  const hook = renderExplorer({ strict: true })
  await settle()
  expect(names(hook.result, '/repo')).toEqual(['fresh.txt'])
  expect(hook.result.current.loadingDirPaths.size).toBe(0)
})

it('preserves the same host tree when Files is hidden and reopened', async () => {
  read.mockResolvedValue([file('fresh.txt')])
  const hook = renderExplorer()
  await settle()
  hook.rerender({ visible: false, expanded: new Set() })
  hook.rerender({ visible: true, expanded: new Set() })
  await settle()
  expect(read).toHaveBeenCalledTimes(1)
  expect(names(hook.result, '/repo')).toEqual(['fresh.txt'])
})

it('rebuilds the row projection once per refresh and marks the directory loading throughout', async () => {
  read.mockResolvedValue([file('index.ts')])
  const hook = renderExplorer({ expanded: new Set(['/repo/src']) })
  await settle()
  const before = hook.rebuilds()
  const release = hold()
  let pending!: Promise<void>
  act(() => {
    pending = hook.result.current.refreshDir('/repo/src')
  })
  await settle()
  expect(hook.result.current.loadingDirPaths.has('/repo/src')).toBe(true)
  expect(hook.rebuilds()).toBe(before)
  await act(async () => {
    release([file('index.ts')])
    await pending
  })
  expect(hook.result.current.loadingDirPaths.has('/repo/src')).toBe(false)
  expect(hook.rebuilds()).toBe(before + 1)
})

it('rebuilds the row projection once for the first read of an uncached directory', async () => {
  const hook = renderExplorer()
  await settle()
  const release = hold()
  hook.rerender({ visible: true, expanded: new Set(['/repo/src']) })
  await settle()
  expect(hook.result.current.loadingDirPaths.has('/repo/src')).toBe(true)
  const whileLoading = hook.rebuilds()
  release([file('index.ts')])
  await settle()
  expect(hook.result.current.loadingDirPaths.has('/repo/src')).toBe(false)
  expect(names(hook.result, '/repo/src')).toEqual(['index.ts'])
  expect(hook.rebuilds()).toBe(whileLoading + 1)
})

it('does not stack a second read on an expanded dir the loading set already owns', async () => {
  const release = hold()
  const hook = renderExplorer()
  await settle()
  release()
  await settle()
  const releaseSrc = hold()
  hook.rerender({ visible: true, expanded: new Set(['/repo/src']) })
  hook.rerender({ visible: true, expanded: new Set(['/repo/src']) })
  expect(readPaths()).toEqual(['/repo', '/repo/src'])
  releaseSrc()
  await settle()
  // an empty listing is still owed a read once nothing is in flight
  hook.rerender({ visible: true, expanded: new Set(['/repo/src']) })
  await settle()
  expect(readPaths()).toEqual(['/repo', '/repo/src', '/repo/src'])
})

it('does not force a second read on a stale dir whose read is still in flight', async () => {
  read.mockResolvedValue([file('index.ts')])
  const hook = renderExplorer({ expanded: new Set(['/repo/src']) })
  await settle()
  hook.rerender({ visible: true, expanded: new Set() })
  const release = hold()
  act(() => void hook.result.current.refreshDir('/repo/src'))
  await act(async () => void (await hook.result.current.refreshTree()))
  expect(hook.result.current.isDirStale('/repo/src')).toBe(true)
  read.mockClear()
  hook.rerender({ visible: true, expanded: new Set(['/repo/src']) })
  expect(read).not.toHaveBeenCalled()
  await act(async () => release())
})

it('renders the folder spinner from the loading dir set', () => {
  const isLoading = (loadingDirPaths: Set<string>) => {
    // SAFETY: the element tree is inspected, never mounted, so row handlers are never read.
    const props = {
      virtualizer: {
        getTotalSize: () => 26,
        getVirtualItems: () => [{ index: 0, key: 'src', start: 0 }]
      },
      inlineInputIndex: -1,
      rowProjection: createFileExplorerRowProjection([directoryNode]),
      folderStatusByRelativePath: new Map(),
      statusByRelativePath: new Map(),
      ignoredByRelativePath: new Set(),
      expanded: new Set([directoryNode.path]),
      selectedPaths: new Set(),
      canAddFolderAsProject: () => false,
      loadingDirPaths
    } as unknown as Parameters<typeof FileExplorerVirtualRows>[0]
    let found: unknown
    visit(FileExplorerVirtualRows(props), (node) => {
      if (node.type === FileExplorerRow) {
        found = node.props.isLoading
      }
    })
    return found
  }
  expect(isLoading(new Set([directoryNode.path]))).toBe(true)
  expect(isLoading(new Set())).toBe(false)
})

it.each(['Host unavailable', ''])(
  'preserves cached children on refresh failure (%j) and recovers',
  async (message) => {
    const dir = '/repo/packages/app'
    const { result } = renderTree(getExplorerEffectiveExpanded(new Set(), dir))
    read.mockResolvedValueOnce([file('before.ts')])
    await load(result, dir, 1)
    read.mockImplementation(async (path) => {
      if (path === dir) {
        throw new Error(message)
      }
      return []
    })
    await refresh(result)
    expect(result.current.dirCache[dir]).toMatchObject({
      error: message,
      children: [{ relativePath: 'packages/app/before.ts', depth: 2 }]
    })
    read.mockResolvedValue([file('after.ts')])
    await refresh(result)
    expect(result.current.dirCache[dir].error).toBeUndefined()
    expect(result.current.dirCache[dir].children[0]).toMatchObject({
      relativePath: 'packages/app/after.ts',
      depth: 2
    })
  }
)

it('distinguishes an unreadable scoped directory from an empty one and allows forced retry', async () => {
  const { result } = renderTree()
  read.mockRejectedValueOnce(new Error('Permission denied'))
  await load(result, '/repo/app')
  expect(result.current.rootError).toBeNull()
  expect(result.current.dirCache['/repo/app'].error).toBe('Permission denied')
  await act(() => result.current.refreshDir('/repo/app'))
  expect(result.current.dirCache['/repo/app']).toMatchObject({ children: [] })
  expect(result.current.dirCache['/repo/app'].error).toBeUndefined()
})

it('lists a big remote folder a page at a time and keeps every listed row on refresh', async () => {
  seedHost('runtime:host-a')
  useAppStore.setState({
    // SAFETY: the paging check reads only the verified capabilities.
    runtimeStatusByEnvironmentId: new Map([
      [
        'host-a',
        {
          status: { capabilities: [FILE_READ_DIR_PAGED_RUNTIME_CAPABILITY] },
          checkedAt: 0
        } as never
      ]
    ])
  })
  const big = Array.from({ length: PAGE * 2 + 1 }, (_, i) => file(`f${String(i).padStart(5, '0')}`))
  read.mockImplementation(async (path) => (path === '/repo/big' ? big : []))
  const { result } = renderTree(new Set(['/repo/big']))
  const listed = () => result.current.dirCache['/repo/big'].children.length

  await load(result, '/repo/big')
  expect(listed()).toBe(PAGE)
  await act(() => result.current.loadMoreDir('/repo/big'))
  expect(listed()).toBe(PAGE * 2)
  expect(names(result, '/repo/big').at(-1)).toBe(big[PAGE * 2 - 1].name)

  await act(() => result.current.refreshDir('/repo/big'))
  expect(listed()).toBe(PAGE * 2)
  await refresh(result)
  expect(listed()).toBe(PAGE * 2)
  await act(() => result.current.loadMoreDir('/repo/big'))
  expect(listed()).toBe(PAGE * 2 + 1)
  expect(result.current.dirCache['/repo/big'].more).toBeUndefined()

  await load(result, '/repo')
  read.mockClear()
  await act(() => result.current.loadMoreDir('/repo'))
  expect(read).not.toHaveBeenCalled()
})

it('marks only the collapsed cached dirs a full refresh skipped, until a read or a reset', async () => {
  const expanded = new Set(['/repo/open'])
  const { result } = renderTree(expanded)
  await load(result, '/repo/open')
  read.mockResolvedValueOnce([file('gone.ts')])
  await load(result, '/repo/src')
  expect(result.current.isDirStale('/repo/src')).toBe(false)

  read.mockClear()
  await refresh(result)
  expect(readPaths()).toEqual(['/repo', '/repo/open'])
  expect(result.current.isDirStale('/repo')).toBe(false)
  expect(result.current.isDirStale('/repo/open')).toBe(false)
  expect(result.current.isDirStale('/repo/src')).toBe(true)
  expect(names(result, '/repo/src')).toEqual(['gone.ts'])

  await load(result, '/repo/src', 0, true)
  expect(result.current.isDirStale('/repo/src')).toBe(false)
  expect(names(result, '/repo/src')).toEqual([])

  await refresh(result)
  expect(result.current.isDirStale('/repo/src')).toBe(true)
  await act(async () => result.current.resetAndLoad())
  expect(result.current.isDirStale('/repo/src')).toBe(false)
})

it('keeps a mark a superseded refresh never verified, even once the dir is expanded', async () => {
  const expanded = new Set<string>()
  const hook = renderTree(expanded)
  await load(hook.result, '/repo/src')
  await refresh(hook.result)
  expanded.add('/repo/src')
  hook.rerender({ worktreeId: WT })

  const release = hold()
  let outcome!: Promise<string>
  act(() => {
    outcome = hook.result.current.refreshTree()
  })
  await act(async () => {
    void hook.result.current.refreshDir('/repo')
    release()
    expect(await outcome).toBe('superseded')
  })
  expect(hook.result.current.isDirStale('/repo/src')).toBe(true)
})

it('does not read the expanded dirs when the root read failed', async () => {
  const { result } = renderTree(new Set(['/repo/a', '/repo/b']))
  read.mockRejectedValue(new Error('ETIMEDOUT'))
  expect(await refresh(result)).toBe('root-unreadable')
  expect(readPaths()).toEqual(['/repo'])
})

it('keeps the rendered cache bound to its loaded workspace until reset', async () => {
  const hook = renderTree()
  await load(hook.result, '/repo', -1)
  expect(hook.result.current.sourceWorkspaceId).toBe(WT)
  hook.rerender({ worktreeId: OTHER_WT })
  expect(hook.result.current.sourceWorkspaceId).toBe(WT)
  await act(async () => hook.result.current.resetAndLoad())
  await settle()
  expect(hook.result.current.sourceWorkspaceId).toBe(OTHER_WT)
})

it('keeps a deferred alias read stale after collapse and a structural refresh', async () => {
  const expanded = new Set(['/repo/link'])
  const hook = renderTree(expanded)
  read.mockResolvedValueOnce([link()])
  await load(hook.result, '/repo', -1)

  const releaseAlias = hold()
  let pendingAlias!: Promise<boolean>
  act(() => {
    pendingAlias = hook.result.current.loadDir('/repo/link', 0)
  })
  expanded.clear()
  hook.rerender({ worktreeId: WT })
  const releaseRoot = hold()
  let outcome!: Promise<string>
  act(() => {
    outcome = hook.result.current.refreshTree()
  })
  await act(async () => {
    releaseAlias([file('old.ts')])
    await pendingAlias
    releaseRoot([link()])
    await outcome
  })
  expect(hook.result.current.isDirStale('/repo/link')).toBe(true)

  read.mockResolvedValueOnce([file('fresh.ts')])
  expanded.add('/repo/link')
  hook.rerender({ worktreeId: WT })
  await load(hook.result, '/repo/link', 0, true)
  expect(names(hook.result, '/repo/link')).toEqual(['fresh.ts'])
  expect(hook.result.current.isDirStale('/repo/link')).toBe(false)
})

it('an older expanded wave cannot clear newer collapsed alias staleness', async () => {
  const expanded = new Set(['/repo/link'])
  const hook = renderTree(expanded)
  read.mockResolvedValueOnce([file('old.ts')])
  await load(hook.result, '/repo/link')
  const alias = Promise.withResolvers<DirEntry[]>()
  read.mockImplementation((path) => (path === '/repo/link' ? alias.promise : Promise.resolve([])))
  let older!: Promise<string>
  act(() => {
    older = hook.result.current.refreshTree()
  })
  await settle()
  expanded.clear()
  hook.rerender({ worktreeId: WT })
  await refresh(hook.result)
  expect(hook.result.current.isDirStale('/repo/link')).toBe(true)
  await act(async () => {
    alias.resolve([file('old.ts')])
    await older
  })
  expect(hook.result.current.isDirStale('/repo/link')).toBe(true)
})
