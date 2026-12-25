import { afterEach, describe, expect, it, vi } from 'vitest'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import {
  claimCombinedDiffView,
  clearCombinedDiffViewMemory,
  listCombinedDiffDrafts,
  readCombinedDiffViewMemory,
  releaseCombinedDiffView,
  rememberCombinedDiffView,
  type CombinedDiffViewLease
} from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { rememberCombinedDiffDraft } from '@/components/editor/combined-diff/remember-view/combined-diff-draft.test-fixture'
import { showClosedUnsavedFilesToast } from '@/components/editor/closed-unsaved-files-toast'
import { createTestStore, makeWorktree } from './store-test-helpers'
import { buildWorktreePurgeState } from './worktrees/teardown/worktree-purge-state'
import { applyRemoveWorktreeSuccessState } from './worktrees/teardown/remove-worktree-store-cleanup'
import { buildWorktreeRenameState } from './worktrees/session/worktree-identity-rename-state'

vi.mock('@/components/editor/closed-unsaved-files-toast', () => ({
  showClosedUnsavedFilesToast: vi.fn()
}))

const removed = 'repo::/workspace/deleted'
const kept = 'repo::/workspace/kept'

function mountDiff(worktreeId: string): { key: string; lease: CombinedDiffViewLease } {
  const key = `${worktreeId}::all-diffs::uncommitted::pane`
  const lease = claimCombinedDiffView(key, worktreeId)
  rememberCombinedDiffView(lease, {
    view: {
      entrySignature: 'entries',
      gitStatusSignature: '',
      sections: [
        {
          key: 'source',
          path: 'source.ts',
          status: 'modified',
          originalContent: 'before'.repeat(1000),
          modifiedContent: 'after'.repeat(1000),
          collapsed: false,
          loading: false,
          dirty: false,
          diffResult: null,
          largeDiffRenderLimit: null
        }
      ],
      sectionHeights: {},
      loadedIndices: [0]
    },
    scrollTop: 42,
    scrollAnchor: { key: 'source', offset: 0 }
  })
  return { key, lease }
}

function seedDiff(worktreeId: string): string {
  const { key, lease } = mountDiff(worktreeId)
  releaseCombinedDiffView(lease)
  return key
}

afterEach(() => {
  clearCombinedDiffViewMemory()
  vi.mocked(showClosedUnsavedFilesToast).mockReset()
})

describe('removed workspace diff memory', () => {
  it('preserves cached bodies and scroll through rename, then releases them on deletion', () => {
    const key = seedDiff(removed)
    const keptKey = seedDiff(kept)
    const renamed = 'repo::/workspace/renamed'
    const store = createTestStore()
    const sections = readCombinedDiffViewMemory(key)?.view?.sections
    store.setState(buildWorktreeRenameState(store.getState(), removed, renamed))
    expect(readCombinedDiffViewMemory(key)).toMatchObject({
      worktreeId: renamed,
      scrollTop: 42,
      scrollAnchor: { key: 'source', offset: 0 }
    })
    expect(readCombinedDiffViewMemory(key)?.view?.sections).toBe(sections)
    buildWorktreePurgeState(store.getState(), [removed])
    expect(readCombinedDiffViewMemory(key)).toBeDefined()
    buildWorktreePurgeState(store.getState(), [renamed])
    expect(readCombinedDiffViewMemory(key)).toBeUndefined()
    expect(readCombinedDiffViewMemory(keptKey)).toBeDefined()
  })

  it.each(['listing', 'explicit'] as const)(
    'releases cached file bodies on %s removal and preserves another workspace',
    (path) => {
      const removedKey = seedDiff(removed)
      const keptKey = seedDiff(kept)
      const overlappingKey = seedDiff(`${removed}::all-diffs::nested-directory`)
      const store = createTestStore()
      if (path === 'listing') {
        store.setState(buildWorktreePurgeState(store.getState(), [removed]))
      } else {
        applyRemoveWorktreeSuccessState(store.setState, removed, new Set())
      }
      expect(readCombinedDiffViewMemory(removedKey)).toBeUndefined()
      expect(readCombinedDiffViewMemory(keptKey)).toBeDefined()
      expect(readCombinedDiffViewMemory(overlappingKey)).toBeDefined()
    }
  )

  it.each(['listing', 'explicit', 'folder'] as const)(
    'offers unsaved View all changes edits back on %s removal',
    async (path) => {
      const workspaceId = path === 'folder' ? folderWorkspaceKey('folder-1') : removed
      const store = createTestStore()
      rememberCombinedDiffDraft('view-1', '/workspace/deleted', 'src/a.ts', workspaceId)
      rememberCombinedDiffDraft('view-2', '/workspace/deleted', 'src/a.ts', workspaceId)
      rememberCombinedDiffDraft('view-3', '/workspace/kept', 'src/b.ts', kept)

      if (path === 'listing') {
        store.setState((s) =>
          buildWorktreePurgeState(s, [hostWorktreeTarget({ id: workspaceId, hostId: 'local' })])
        )
      } else if (path === 'explicit') {
        applyRemoveWorktreeSuccessState(store.setState, workspaceId, new Set())
      } else {
        store.getState().purgeWorktreeTerminalState([workspaceId])
      }

      await vi.dynamicImportSettled()
      expect(showClosedUnsavedFilesToast).toHaveBeenCalledExactlyOnceWith(
        [{ filePath: '/workspace/deleted/src/a.ts', dirtyDraftContent: 'draft' }],
        expect.any(Function)
      )
      expect(listCombinedDiffDrafts().map((draft) => draft.worktreeId)).toEqual([kept])
    }
  )

  it('ignores the unmount write of a viewer whose workspace was already removed', () => {
    const { key, lease } = mountDiff(removed)
    const store = createTestStore()
    applyRemoveWorktreeSuccessState(store.setState, removed, new Set())
    releaseCombinedDiffView(lease)
    rememberCombinedDiffView(lease, { scrollTop: 7, scrollAnchor: { key: 'source', offset: 3 } })
    expect(readCombinedDiffViewMemory(key)).toBeUndefined()
    // A workspace recreated under the same id starts fresh once its viewer mounts.
    rememberCombinedDiffView(claimCombinedDiffView(key, removed), { scrollTop: 7 })
    expect(readCombinedDiffViewMemory(key)).toEqual({ worktreeId: removed, scrollTop: 7 })
  })

  it('protects a mounted viewer from LRU eviction until release', () => {
    const { key, lease } = mountDiff(kept)
    const memory = readCombinedDiffViewMemory(key)
    expect(memory).toBeDefined()
    const oldestInactiveKey = seedDiff('repo::/workspace/other-0')
    for (let index = 1; index < 20; index += 1) {
      seedDiff(`repo::/workspace/other-${index}`)
    }
    expect(readCombinedDiffViewMemory(key)).toBe(memory)
    expect(readCombinedDiffViewMemory(oldestInactiveKey)).toBeUndefined()
    releaseCombinedDiffView(lease)
    seedDiff('repo::/workspace/other-20')
    expect(readCombinedDiffViewMemory(key)).toBeUndefined()
    rememberCombinedDiffView(lease, { scrollTop: 9 })
    expect(readCombinedDiffViewMemory(key)).toEqual({ worktreeId: kept, scrollTop: 9 })
  })

  it('keeps cached views when a different host still owns the same workspace id', () => {
    const key = seedDiff(removed)
    const store = createTestStore()
    store.setState({
      worktreesByRepo: {
        repo: [
          makeWorktree({ id: removed, repoId: 'repo', hostId: 'local' }),
          makeWorktree({ id: removed, repoId: 'repo', hostId: 'runtime:remote' })
        ]
      }
    })
    buildWorktreePurgeState(store.getState(), [
      hostWorktreeTarget({ id: removed, hostId: 'runtime:remote' })
    ])
    expect(readCombinedDiffViewMemory(key)?.scrollTop).toBe(42)
  })

  it('releases folder workspace views using their recorded owner', () => {
    const workspaceId = folderWorkspaceKey('folder-1')
    const key = seedDiff(workspaceId)
    const store = createTestStore()
    buildWorktreePurgeState(store.getState(), [workspaceId])
    expect(readCombinedDiffViewMemory(key)).toBeUndefined()
  })
})
