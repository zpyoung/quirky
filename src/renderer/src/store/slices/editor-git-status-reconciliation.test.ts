import { describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import { createEditorStore } from './editor-slice-test-harness'
import { openRepoFile } from './editor-tab-fixture'
import { makeFolderWorkspace } from './worktrees-slice-test-fixtures'
import type {
  GitConflictOperation,
  GitStatusEntry,
  GitStatusResult
} from '../../../../shared/git-status-types'
import type { GitBranchChangeEntry } from '../../../../shared/git-diff-compare-types'

type EditorStore = ReturnType<typeof createEditorStore>

const conflictEntry = {
  path: 'src/conflict.ts',
  status: 'modified',
  area: 'unstaged',
  conflictKind: 'both_modified',
  conflictStatus: 'unresolved',
  conflictStatusSource: 'git'
} as const
const stagedConflictFile: GitStatusEntry = {
  path: 'src/conflict.ts',
  status: 'modified',
  area: 'staged'
}
const resolvedLocally = {
  path: 'src/conflict.ts',
  status: 'modified',
  area: 'staged',
  conflictKind: 'both_modified',
  conflictStatus: 'resolved_locally',
  conflictStatusSource: 'session'
}
const cappedListing: Partial<GitStatusResult> & { entries: GitStatusEntry[] } = {
  entries: [{ path: 'generated/a.ts', status: 'untracked', area: 'untracked' }],
  didHitLimit: true,
  statusLength: 2
}

function setStatus(
  store: EditorStore,
  conflictOperation: GitConflictOperation,
  entries: GitStatusEntry[],
  patch: Partial<GitStatusResult> = {},
  worktreeId = 'wt-1'
): void {
  store.getState().setGitStatus(worktreeId, { conflictOperation, entries, ...patch })
}

const setHead = (store: EditorStore, head: string) =>
  setStatus(store, 'unknown', [], { head, branch: 'refs/heads/feature' })

function compareSummary(headOid: string | null, patch: Record<string, unknown> = {}) {
  return {
    baseRef: 'refs/remotes/origin/main',
    baseOid: 'base-old',
    compareRef: 'feature',
    headOid,
    mergeBase: 'base-old',
    changedFiles: 0,
    commitsAhead: 0,
    status: 'ready' as const,
    ...patch
  }
}

const loadingSummary = {
  baseRef: 'refs/remotes/origin/main',
  baseOid: null,
  compareRef: 'HEAD',
  headOid: null,
  mergeBase: null,
  changedFiles: 0,
  status: 'loading'
}

function beginCompare(store: EditorStore, key: string, preserveExistingSummary?: boolean): void {
  store
    .getState()
    .beginGitBranchCompareRequest(
      'wt-1',
      key,
      'refs/remotes/origin/main',
      preserveExistingSummary ? { preserveExistingSummary } : undefined
    )
}

function finishCompare(
  store: EditorStore,
  key: string,
  summary: ReturnType<typeof compareSummary>,
  entries: GitBranchChangeEntry[] = []
): void {
  store.getState().setGitBranchCompareResult('wt-1', key, { summary, entries })
}

const summaryOf = (store: EditorStore) => store.getState().gitBranchCompareSummaryByWorktree['wt-1']
const changesOf = (store: EditorStore) => store.getState().gitBranchChangesByWorktree['wt-1']

describe('createEditorSlice conflict status reconciliation', () => {
  it('records clean git status checks with an explicit empty entry list', () => {
    const store = createEditorStore()

    setStatus(store, 'unknown', [], {}, 'wt-clean')

    expect(store.getState().gitStatusByWorktree).toHaveProperty('wt-clean')
    expect(store.getState().gitStatusByWorktree['wt-clean']).toEqual([])
  })

  it('keeps the capped state sticky until a complete result recovers', () => {
    const store = createEditorStore()
    setStatus(store, 'unknown', cappedListing.entries, cappedListing, 'wt-huge')

    expect(store.getState().gitStatusHugeByWorktree['wt-huge']).toEqual({ limit: 1 })

    setStatus(
      store,
      'unknown',
      [{ path: 'src/index.ts', status: 'modified', area: 'unstaged' }],
      {},
      'wt-huge'
    )

    expect(store.getState().gitStatusHugeByWorktree['wt-huge']).toBeUndefined()
  })

  it('keeps the last known changes while git status cannot be read', () => {
    const store = createEditorStore()
    const entries: GitStatusEntry[] = [{ path: 'README.md', status: 'modified', area: 'unstaged' }]
    const readError = 'fatal: .git/index: index file smaller than expected'
    setStatus(store, 'unknown', entries)

    setStatus(store, 'merge', [], { readError })

    expect(store.getState().gitStatusByWorktree['wt-1']).toEqual(entries)
    expect(store.getState().gitConflictOperationByWorktree['wt-1']).toBe('merge')
    expect(store.getState().gitStatusReadErrorByWorktree['wt-1']).toBe(readError)

    setStatus(store, 'unknown', entries)

    expect(store.getState().gitStatusReadErrorByWorktree['wt-1']).toBeUndefined()
  })

  it('preserves omitted conflict state when a capped result is incomplete', () => {
    const store = createEditorStore()
    store.getState().trackConflictPath('wt-huge', conflictEntry.path, conflictEntry.conflictKind)
    store.getState().openConflictFile('wt-huge', '/repo', conflictEntry, 'typescript')
    setStatus(store, 'merge', [conflictEntry], {}, 'wt-huge')

    setStatus(store, 'unknown', cappedListing.entries, cappedListing, 'wt-huge')

    expect(store.getState().trackedConflictPathsByWorktree['wt-huge']).toEqual({
      'src/conflict.ts': 'both_modified'
    })
    expect(store.getState().gitConflictOperationByWorktree['wt-huge']).toBe('merge')
    expect(
      store.getState().openFiles.find((file) => file.relativePath === 'src/conflict.ts')?.conflict
    ).toMatchObject({ conflictKind: 'both_modified', conflictStatus: 'unresolved' })

    setStatus(store, 'unknown', [], {}, 'wt-huge')

    expect(store.getState().trackedConflictPathsByWorktree['wt-huge']).toEqual({})
    expect(store.getState().gitConflictOperationByWorktree['wt-huge']).toBe('unknown')
  })

  it('treats a blank git status HEAD as unknown without invalidating branch compare', () => {
    const store = createEditorStore()
    const summary = compareSummary('head-old')
    setHead(store, 'head-old')
    beginCompare(store, 'req-clean')
    finishCompare(store, 'req-clean', summary)

    setHead(store, '')

    expect(store.getState().gitStatusHeadByWorktree['wt-1']).toBeUndefined()
    expect(summaryOf(store)).toEqual(summary)
  })

  it.each([
    {
      stale: 'clean',
      statusHead: 'head-old',
      staleSummary: compareSummary('head-old'),
      fresh: compareSummary('head-new', {
        mergeBase: 'merge-new',
        changedFiles: 1,
        commitsAhead: 1
      }),
      file: { path: 'src/new.ts', status: 'modified' } as const
    },
    {
      stale: 'unborn',
      statusHead: '(initial)',
      staleSummary: compareSummary(null, { mergeBase: null }),
      fresh: compareSummary('head-new', { changedFiles: 1, commitsAhead: 1 }),
      file: { path: 'src/first.ts', status: 'added' } as const
    }
  ])(
    'rejects a stale $stale branch compare after git status reports a newer HEAD',
    ({ statusHead, staleSummary, fresh, file }) => {
      const store = createEditorStore()
      setHead(store, statusHead)
      beginCompare(store, 'req-first')
      finishCompare(store, 'req-first', staleSummary)
      beginCompare(store, 'req-refresh', true)

      setHead(store, 'head-new')
      finishCompare(store, 'req-refresh', staleSummary)

      expect(summaryOf(store)).toEqual(loadingSummary)
      expect(changesOf(store)).toEqual([])
      expect(store.getState().gitBranchCompareRequestKeyByWorktree['wt-1']).toBe('req-refresh')

      finishCompare(store, 'req-refresh', fresh, [{ ...file }])

      expect(summaryOf(store)).toEqual(fresh)
      expect(changesOf(store)).toEqual([file])
    }
  )

  it('accepts an unborn branch compare when git status reports the initial branch marker', () => {
    const store = createEditorStore()
    const unbornSummary = compareSummary(null, { mergeBase: null })

    beginCompare(store, 'req-unborn')
    setHead(store, '(initial)')
    finishCompare(store, 'req-unborn', unbornSummary)

    expect(summaryOf(store)).toEqual(unbornSummary)
    expect(changesOf(store)).toEqual([])
  })

  it('keeps loading branch compare state when an older HEAD result arrives', () => {
    const store = createEditorStore()

    beginCompare(store, 'req-stale')
    setHead(store, 'head-new')
    finishCompare(store, 'req-stale', compareSummary('head-old'))

    expect(summaryOf(store)).toEqual(loadingSummary)
    expect(changesOf(store)).toBeUndefined()
  })

  it.each([
    { name: 'accepts a newer branch compare before git status catches up', refresh: false },
    {
      name: 'preserves a newer branch compare when an unchanged older status refresh returns',
      refresh: true
    }
  ])('$name', ({ refresh }) => {
    const store = createEditorStore()
    const summary = compareSummary('head-new', { changedFiles: 1, commitsAhead: 1 })
    setHead(store, 'head-old')
    beginCompare(store, 'req-newer')
    finishCompare(store, 'req-newer', summary, [{ path: 'src/new.ts', status: 'modified' }])
    if (refresh) {
      setHead(store, 'head-old')
    }

    expect(summaryOf(store)).toEqual(summary)
    expect(changesOf(store)).toEqual([{ path: 'src/new.ts', status: 'modified' }])
  })

  it('clears ignored path cache when status refresh omits ignored paths', () => {
    const store = createEditorStore()

    setStatus(store, 'unknown', [], { ignoredPaths: ['dist/', '.env'] })
    expect(store.getState().gitIgnoredPathsByWorktree['wt-1']).toEqual(['dist/', '.env'])

    setStatus(store, 'unknown', [])

    expect(store.getState().gitIgnoredPathsByWorktree['wt-1']).toEqual([])
  })

  it('tracks unresolved conflicts when opened through the conflict-safe entry point', () => {
    const store = createEditorStore()

    store.getState().openConflictFile('wt-1', '/repo', conflictEntry, 'typescript')
    setStatus(store, 'merge', [stagedConflictFile])

    expect(store.getState().trackedConflictPathsByWorktree['wt-1']).toEqual({
      'src/conflict.ts': 'both_modified'
    })
    expect(store.getState().gitStatusByWorktree['wt-1']).toEqual([resolvedLocally])
  })

  function selectConflict(store: EditorStore, worktreeId: string): void {
    store
      .getState()
      .openConflictReview(
        worktreeId,
        '/repo',
        [{ path: 'src/conflict.ts', conflictKind: 'both_modified' }],
        'live-summary'
      )
    store
      .getState()
      .openConflictReviewFile(
        `${worktreeId}::conflict-review`,
        worktreeId,
        '/repo',
        conflictEntry,
        'typescript'
      )
  }

  const reviewOf = (store: EditorStore, worktreeId = 'wt-1') =>
    store.getState().openFiles.find((file) => file.id === `${worktreeId}::conflict-review`)

  it('keeps the conflict review active when selecting a conflict from its tree', () => {
    const store = createEditorStore()

    selectConflict(store, 'wt-1')

    expect(store.getState().activeFileId).toBe('wt-1::conflict-review')
    expect(reviewOf(store)?.conflictReview?.selectedFileId).toBe('/repo/src/conflict.ts')
    expect(store.getState().openFiles).toContainEqual(
      expect.objectContaining({
        id: '/repo/src/conflict.ts',
        mode: 'edit',
        conflict: expect.objectContaining({ conflictStatus: 'unresolved' })
      })
    )
  })

  describe('selecting a conflict whose file is already open', () => {
    const SERVER_WORKSPACE = folderWorkspaceKey('server-folder')
    const FILE = '/repo/src/conflict.ts'

    /** A folder workspace on paired server env-1, or a plain local worktree. */
    function storeFor(onServer: boolean) {
      const store = createEditorStore()
      if (onServer) {
        store.setState({
          folderWorkspaces: [
            makeFolderWorkspace({
              id: 'server-folder',
              projectGroupId: 'server-group',
              folderPath: '/repo',
              connectionId: null
            })
          ],
          projectGroups: [
            {
              id: 'server-group',
              name: 'Server',
              parentPath: '/repo',
              connectionId: null,
              executionHostId: 'runtime:env-1',
              parentGroupId: null,
              createdFrom: 'folder-scan',
              tabOrder: 0,
              isCollapsed: false,
              color: null,
              createdAt: 1,
              updatedAt: 1
            }
          ]
        })
      }
      return { store, worktreeId: onServer ? SERVER_WORKSPACE : 'wt-1' }
    }

    const openConflictedFile = (store: EditorStore, worktreeId: string) =>
      openRepoFile(store, 'src/conflict.ts', { worktreeId })

    const copiesOf = (store: EditorStore) =>
      store
        .getState()
        .openFiles.filter((file) => file.filePath === FILE)
        .map((file) => [file.id, file.runtimeEnvironmentId ?? null])

    it('reuses an open server file instead of opening a second copy', () => {
      const { store, worktreeId } = storeFor(true)
      const fileId = openConflictedFile(store, worktreeId)
      expect(fileId).not.toBe(FILE)

      selectConflict(store, worktreeId)

      expect(copiesOf(store)).toEqual([[fileId, 'env-1']])
      expect(store.getState().openFiles.find((file) => file.id === fileId)?.conflict).toMatchObject(
        { conflictStatus: 'unresolved' }
      )
      expect(reviewOf(store, worktreeId)?.conflictReview?.selectedFileId).toBe(fileId)
    })

    it('names a server file it opens itself so a later open reuses it', () => {
      const { store, worktreeId } = storeFor(true)
      selectConflict(store, worktreeId)
      const fileId = openConflictedFile(store, worktreeId)

      expect(copiesOf(store)).toEqual([[fileId, 'env-1']])
    })

    it('still reuses an open local file under its path', () => {
      const { store, worktreeId } = storeFor(false)
      const fileId = openConflictedFile(store, worktreeId)
      expect(fileId).toBe(FILE)

      selectConflict(store, worktreeId)

      expect(copiesOf(store)).toEqual([[FILE, null]])
      expect(reviewOf(store)?.conflictReview?.selectedFileId).toBe(FILE)
    })
  })

  const unresolved: GitStatusEntry = {
    path: 'src/conflict.ts',
    status: 'modified',
    area: 'unstaged',
    conflictKind: 'both_modified',
    conflictStatus: 'unresolved'
  }

  function trackedMergeConflict() {
    const store = createEditorStore()
    store.getState().trackConflictPath('wt-1', 'src/conflict.ts', 'both_modified')
    setStatus(store, 'merge', [unresolved])
    return store
  }

  it('marks tracked conflicts as resolved locally after live conflict state disappears', () => {
    const store = trackedMergeConflict()

    setStatus(store, 'merge', [stagedConflictFile])

    expect(store.getState().gitStatusByWorktree['wt-1']).toEqual([resolvedLocally])
  })

  it('clears tracked conflict continuity on abort-like transitions', () => {
    const store = trackedMergeConflict()
    const aborted: GitStatusEntry = {
      path: 'src/conflict.ts',
      status: 'modified',
      area: 'unstaged'
    }

    setStatus(store, 'unknown', [{ ...aborted }])

    expect(store.getState().gitStatusByWorktree['wt-1']).toEqual([aborted])
    expect(store.getState().trackedConflictPathsByWorktree['wt-1']).toEqual({})
  })
})

const MERGE_BASE = '1f3c0d9a5b6e7f8091a2b3c4d5e6f708192a3b4c'

function status(overrides: Partial<GitStatusResult> = {}): GitStatusResult {
  return {
    conflictOperation: 'unknown',
    entries: [{ path: 'src/index.ts', status: 'modified', area: 'unstaged' }],
    head: 'head-1',
    ignoredPaths: [],
    ...overrides
  }
}

type LineTotal = NonNullable<GitStatusResult['branchLineTotal']>

function lineTotal(added: number, removed: number, mergeBase = MERGE_BASE): LineTotal {
  return { added, removed, mergeBase }
}

/** Applies a status carrying `total` and returns it, so a later tick can repeat it. */
function publish(store: EditorStore, total: LineTotal, worktreeId = 'wt-1'): GitStatusResult {
  const tick = status({ branchLineTotal: total })
  store.getState().setGitStatus(worktreeId, tick)
  return tick
}

const totalOf = (store: EditorStore, worktreeId = 'wt-1') =>
  store.getState().gitBranchLineTotalByWorktree[worktreeId]

describe('createEditorSlice branch line total', () => {
  it.each([
    { name: 'stores a total published with the status result', total: lineTotal(8259, 670) },
    { name: 'stores an exact zero total rather than treating it as absent', total: lineTotal(0, 0) }
  ])('$name', ({ total }) => {
    const store = createEditorStore()
    publish(store, { ...total })
    expect(totalOf(store)).toEqual(total)
  })

  it('keeps the published total when a later status omits the field', () => {
    const store = createEditorStore()
    publish(store, lineTotal(24, 3))
    const published = totalOf(store)

    // Why: an omitted field is "not computed on this pass" — a soft-deadline
    // miss or a cooldown — and the host keeps backfilling its cache. Clearing
    // it blanked the chip mid-poll and then flashed it back.
    store.getState().setGitStatus('wt-1', status())

    expect(totalOf(store)).toBe(published)
  })

  it('does not produce a new state object when a status merely omits the total', () => {
    const store = createEditorStore()
    const tick = publish(store, lineTotal(24, 3))
    const before = store.getState()

    store.getState().setGitStatus('wt-1', { ...tick, branchLineTotal: undefined })

    expect(store.getState()).toBe(before)
  })

  it('clears an unavailable total and restores it only after a new exact result', () => {
    const store = createEditorStore()
    publish(store, lineTotal(0, 3))

    store.getState().setGitStatus('wt-1', status({ branchLineTotalUnavailable: MERGE_BASE }))

    expect(totalOf(store)).toBeUndefined()
    store.getState().setGitStatus('wt-1', status())
    expect(totalOf(store)).toBeUndefined()

    publish(store, lineTotal(1, 3))
    expect(totalOf(store)).toEqual(lineTotal(1, 3))
  })

  it('does not clear a newer total when an older fork point becomes unavailable', () => {
    const store = createEditorStore()
    publish(store, lineTotal(2, 1, 'rebased'))

    store.getState().setGitStatus('wt-1', status({ branchLineTotalUnavailable: MERGE_BASE }))

    expect(totalOf(store)).toEqual(lineTotal(2, 1, 'rebased'))
  })

  it('clears a stored total when the listing hits the entry cap', () => {
    const store = createEditorStore()
    publish(store, lineTotal(24, 3))

    store.getState().setGitStatus('wt-1', status(cappedListing))

    expect(store.getState().gitStatusHugeByWorktree['wt-1']).toEqual({ limit: 1 })
    expect(totalOf(store)).toBeUndefined()
  })

  it('never substitutes zero or NaN for a total an old server never sent', () => {
    const store = createEditorStore()

    store.getState().setGitStatus('wt-1', status())

    expect(totalOf(store)).toBeUndefined()
    expect(totalOf(store) ?? null).toBeNull()
  })

  it('keeps totals independent per worktree', () => {
    const store = createEditorStore()
    publish(store, lineTotal(24, 3))
    publish(store, lineTotal(1, 1, 'other'), 'wt-2')

    store.getState().setGitStatus('wt-1', status({ didHitLimit: true, statusLength: 2 }))

    expect(totalOf(store)).toBeUndefined()
    expect(totalOf(store, 'wt-2')).toEqual(lineTotal(1, 1, 'other'))
  })

  it('replaces the total when the fork point moves', () => {
    const store = createEditorStore()
    publish(store, lineTotal(24, 3))

    publish(store, lineTotal(24, 3, 'rebased'))

    expect(totalOf(store)).toEqual(lineTotal(24, 3, 'rebased'))
  })

  it('does not produce a new state object for an unchanged status tick', () => {
    const store = createEditorStore()
    const tick = publish(store, lineTotal(24, 3))
    const before = store.getState()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    store.getState().setGitStatus('wt-1', {
      ...tick,
      entries: [...tick.entries],
      branchLineTotal: lineTotal(24, 3)
    })
    unsubscribe()

    expect(store.getState()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
  })

  it('produces a new state object when only the total changed', () => {
    const store = createEditorStore()
    publish(store, lineTotal(24, 3))
    const before = store.getState()

    publish(store, lineTotal(25, 3))

    expect(store.getState()).not.toBe(before)
    expect(totalOf(store)).toEqual(lineTotal(25, 3))
  })

  // Moving a line from a source file into a test file leaves the totals
  // identical; without the split in the equality check the hover would keep
  // showing the old share.
  it.each([
    { split: 'test' as const, was: { added: 4, removed: 0 }, now: { added: 5, removed: 1 } },
    { split: 'generated' as const, was: { added: 8, removed: 0 }, now: { added: 12, removed: 1 } }
  ])('produces a new state object when only the $split split changed', ({ split, was, now }) => {
    const store = createEditorStore()
    publish(store, { ...lineTotal(24, 3), [split]: was })
    const before = store.getState()

    publish(store, { ...lineTotal(24, 3), [split]: { ...now } })

    expect(store.getState()).not.toBe(before)
    expect(totalOf(store)?.[split]).toEqual(now)
  })

  it('leaves other worktree entries referentially stable when one total changes', () => {
    const store = createEditorStore()
    publish(store, lineTotal(1, 1, 'other'), 'wt-2')
    const otherTotal = totalOf(store, 'wt-2')

    publish(store, lineTotal(24, 3))

    expect(totalOf(store, 'wt-2')).toBe(otherTotal)
  })
})
