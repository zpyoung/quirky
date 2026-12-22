import { describe, expect, it } from 'vitest'
import { createEditorStore } from './editor-slice-test-harness'
import type { AppState } from '../types'
import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary
} from '../../../../shared/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../shared/git-status-types'

const changed = (path: string, area: GitStatusEntry['area']): GitStatusEntry => ({
  path,
  status: 'modified',
  area
})

const branchSummary: GitBranchCompareSummary = {
  baseRef: 'origin/main',
  baseOid: 'base-oid',
  compareRef: 'HEAD',
  headOid: 'head-oid',
  mergeBase: 'merge-base-oid',
  changedFiles: 1,
  status: 'ready'
}

function storeWithStatus(entries: GitStatusEntry[], conflictOperation: 'merge' | 'unknown') {
  const store = createEditorStore()
  store.getState().setGitStatus('wt-1', { conflictOperation, entries })
  return store
}

function expectFirstFile(store: ReturnType<typeof createEditorStore>, expected: object): void {
  expect(store.getState().openFiles[0]).toEqual(expect.objectContaining(expected))
}

describe('createEditorSlice combined diff exclusions', () => {
  it('stores skipped unresolved conflicts on combined diff tabs', () => {
    const store = storeWithStatus(
      [
        {
          ...changed('src/conflict.ts', 'unstaged'),
          conflictKind: 'both_modified',
          conflictStatus: 'unresolved'
        },
        changed('src/normal.ts', 'unstaged')
      ],
      'merge'
    )
    store.getState().openAllDiffs('wt-1', '/repo')

    expectFirstFile(store, {
      id: 'wt-1::all-diffs::uncommitted',
      skippedConflicts: [{ path: 'src/conflict.ts', conflictKind: 'both_modified' }]
    })
  })

  it('uses a supplied combined diff entry snapshot instead of the whole area', () => {
    const normalEntry = changed('src/normal.ts', 'unstaged')
    const store = storeWithStatus(
      [
        {
          ...changed('src/resolved.ts', 'unstaged'),
          conflictKind: 'both_modified',
          conflictStatus: 'resolved_locally'
        },
        normalEntry
      ],
      'merge'
    )
    store.getState().openAllDiffs('wt-1', '/repo', undefined, 'unstaged', [normalEntry])

    expectFirstFile(store, {
      id: 'wt-1::all-diffs::uncommitted::unstaged',
      uncommittedEntriesSnapshot: [normalEntry],
      skippedConflicts: []
    })
  })

  it('includes untracked files in the all changes snapshot', () => {
    const entries: GitStatusEntry[] = [
      changed('src/staged.ts', 'staged'),
      { path: 'src/new.ts', status: 'untracked', area: 'untracked' }
    ]
    const store = storeWithStatus([...entries], 'unknown')
    store.getState().openAllDiffs('wt-1', '/repo')

    expectFirstFile(store, {
      id: 'wt-1::all-diffs::uncommitted',
      uncommittedEntriesSnapshot: entries
    })
  })

  it('opens all changes with uncommitted and committed branch snapshots', () => {
    const localEntry = changed('src/local.ts', 'unstaged')
    const branchEntry: GitBranchChangeEntry = { path: 'src/committed.ts', status: 'modified' }
    const store = storeWithStatus([localEntry], 'unknown')
    store.setState({
      gitBranchCompareSummaryByWorktree: { 'wt-1': branchSummary },
      gitBranchChangesByWorktree: { 'wt-1': [branchEntry] }
    })
    store.getState().openAllDiffs('wt-1', '/repo')

    expectFirstFile(store, {
      id: 'wt-1::all-diffs::uncommitted',
      diffSource: 'combined-all',
      uncommittedEntriesSnapshot: [localEntry],
      branchEntriesSnapshot: [branchEntry],
      branchCompare: expect.objectContaining({
        baseRef: 'origin/main',
        baseOid: 'base-oid',
        headOid: 'head-oid',
        mergeBase: 'merge-base-oid'
      })
    })
  })
})

describe('createEditorSlice openBranchDiff', () => {
  it('derives a runtime owner for branch diffs from the worktree host', () => {
    const store = createEditorStore()
    const worktreeId = 'repo-1::/srv/repo/worktree'
    store.setState({
      repos: [{ id: 'repo-1', executionHostId: 'runtime:env-1' }] as unknown as AppState['repos'],
      worktreesByRepo: {
        'repo-1': [{ id: worktreeId, repoId: 'repo-1', hostId: 'runtime:env-1' }]
      } as unknown as AppState['worktreesByRepo']
    })

    store
      .getState()
      .openBranchDiff(
        worktreeId,
        '/srv/repo/worktree',
        { path: 'src/file.ts', status: 'modified' },
        { ...branchSummary, baseRef: 'main' },
        'typescript'
      )

    expectFirstFile(store, {
      diffSource: 'branch',
      filePath: '/srv/repo/worktree/src/file.ts',
      runtimeEnvironmentId: 'env-1'
    })
  })
})
