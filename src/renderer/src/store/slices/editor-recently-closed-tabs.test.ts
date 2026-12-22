import { describe, expect, it, vi } from 'vitest'
import {
  createEditorStore,
  createEditorTabsStore,
  ownedEditorFileId
} from './editor-slice-test-harness'
import { openRepoFile } from './editor-tab-fixture'
import type { AppState } from '../types'
import type { Tab } from '../../../../shared/tab-types'

vi.mock('@/runtime/close-mirrored-editor-tab', () => ({
  notifyHostOfMirroredEditorClose: vi.fn()
}))

/** Counts how often store code reads `entityId` off a worktree's unified tabs —
 *  a scan-count proxy that pins complexity without timing the wall clock. */
function withCountedEntityIdReads(tabs: readonly Tab[], onRead: () => void): Tab[] {
  return tabs.map((tab) => {
    const { entityId, ...rest } = tab
    return Object.defineProperty(rest, 'entityId', {
      get: () => {
        onRead()
        return entityId
      },
      enumerable: true,
      configurable: true
    }) as Tab
  })
}

describe('createEditorSlice recently closed editor tabs', () => {
  const mirrored = { runtimeEnvironmentId: 'env-1', mirroredFromRuntimeSession: true }

  function expectReopensAsLocalTab(store: ReturnType<typeof createEditorStore>): void {
    const recent = store.getState().recentlyClosedEditorTabsByWorktree['wt-1']?.[0]
    expect(recent).toMatchObject({ filePath: '/repo/notes.md' })
    expect(recent).not.toHaveProperty('mirroredFromRuntimeSession')

    expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)
    expect(store.getState().openFiles.at(-1)).toMatchObject({ filePath: '/repo/notes.md' })
    expect(store.getState().openFiles.at(-1)).not.toHaveProperty('mirroredFromRuntimeSession')
  }

  it('reopens a closed mirrored editor tab as a local tab', () => {
    const store = createEditorStore()
    const fileId = openRepoFile(store, 'notes.md', mirrored)

    store.getState().closeFile(fileId)

    expectReopensAsLocalTab(store)
  })

  it('reopens close-all mirrored editor tabs as local tabs', () => {
    const store = createEditorStore()
    openRepoFile(store, 'notes.md', mirrored)

    store.getState().closeAllFiles()

    expectReopensAsLocalTab(store)
  })

  it('reopens replaced mirrored preview tabs as local tabs', () => {
    const store = createEditorStore()
    openRepoFile(store, 'notes.md', mirrored, { preview: true })

    openRepoFile(
      store,
      'guide.md',
      { runtimeEnvironmentId: 'env-1' },
      { preview: true, recordReplacedPreview: true }
    )

    expectReopensAsLocalTab(store)
  })

  it('restores the exact same-path owner instead of moving the local editor', () => {
    const store = createEditorTabsStore()
    const localId = openRepoFile(store, 'notes.md')
    const remoteId = openRepoFile(store, 'notes.md', { runtimeEnvironmentId: 'env-1' })
    store.getState().setTabBarOrder('wt-1', [localId, remoteId])

    store.getState().closeFile(remoteId)
    expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)

    const openIds = store.getState().openFiles.map((file) => file.id)
    expect(openIds).toEqual([localId, remoteId])
    expect(store.getState().tabBarOrderByWorktree['wt-1']).toEqual([localId, remoteId])
  })

  it('keeps same-path edit and diff tabs as separate entities on reopen', () => {
    const store = createEditorTabsStore()
    const editId = openRepoFile(store, 'notes.md')
    store.getState().openDiff('wt-1', '/repo/notes.md', 'notes.md', 'markdown', false)
    const diffId = 'wt-1::diff::unstaged::notes.md'
    store.getState().setTabBarOrder('wt-1', [editId, diffId])

    store.getState().closeFile(diffId)
    expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)

    expect(store.getState().openFiles.map((file) => file.id)).toEqual([editId, diffId])
    expect(store.getState().tabBarOrderByWorktree['wt-1']).toEqual([editId, diffId])
  })

  it('keeps close-all editor snapshots positioned for reopen', () => {
    const store = createEditorTabsStore()
    const firstId = openRepoFile(store, 'first.md')
    const middleId = openRepoFile(store, 'middle.md')
    const lastId = openRepoFile(store, 'last.md')
    store.getState().setTabBarOrder('wt-1', [firstId, middleId, lastId])

    store.getState().closeAllFiles()
    expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)

    expect(store.getState().openFiles[0]?.id).toBe(firstId)
    expect(store.getState().tabBarOrderByWorktree['wt-1']).toEqual([firstId])
  })

  it('captures close-all snapshot positions without rescanning tab state per closed tab', () => {
    const countEntityIdReads = (fileCount: number): number => {
      const store = createEditorTabsStore()
      for (let index = 0; index < fileCount; index += 1) {
        openRepoFile(store, `file-${index}.ts`, {}, { preview: false })
      }
      let reads = 0
      store.setState({
        unifiedTabsByWorktree: {
          'wt-1': withCountedEntityIdReads(
            store.getState().unifiedTabsByWorktree['wt-1'] ?? [],
            () => {
              reads += 1
            }
          )
        }
      } as Partial<AppState>)
      reads = 0

      store.getState().closeAllFiles()

      expect(store.getState().openFiles).toHaveLength(0)
      expect(store.getState().recentlyClosedEditorTabsByWorktree['wt-1']?.[0]?.position).toEqual({
        tabBarIndex: 0,
        groupId: expect.any(String),
        groupIndex: 0
      })
      return reads
    }

    // Why: resolving each closed tab's position by rescanning tab order and group membership
    // made close-all cubic — 4x the tabs cost ~64x the scans and froze the renderer for seconds.
    expect(countEntityIdReads(80)).toBeLessThanOrEqual(countEntityIdReads(20) * 8)
  })

  it('reactivates the live tab when a stale reopen id targets an already-open file', () => {
    const store = createEditorTabsStore()
    store.setState({
      worktreesByRepo: {
        'repo-1': [
          { id: 'wt-1', repoId: 'repo-1', path: '/repo' },
          { id: 'wt-2', repoId: 'repo-1', path: '/repo-2' }
        ]
      }
    } as unknown as Partial<AppState>)
    const sharedPath = '/home/me/.zshrc'
    const openShared = (worktreeId: string): string =>
      openRepoFile(store, '.zshrc', {
        filePath: sharedPath,
        worktreeId,
        language: 'shell'
      })

    // Bare path id: nothing else owns this path yet.
    const staleWt1Id = openShared('wt-1')
    expect(staleWt1Id).toBe(sharedPath)
    store.getState().closeFile(staleWt1Id)

    // wt-2 claims the bare id, so wt-1's reopen gets a namespaced id instead.
    const wt2Id = openShared('wt-2')
    expect(wt2Id).toBe(sharedPath)
    const liveWt1Id = openShared('wt-1')
    expect(liveWt1Id).toBe(ownedEditorFileId(sharedPath, 'wt-1', null))
    store.getState().closeFile(wt2Id)
    // Why: closing wt-1's last tab above left the landing state; reopen runs for the on-screen worktree.
    store.setState({ activeWorktreeId: 'wt-1' })

    expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)

    expect(store.getState().openFiles.map((file) => file.id)).toEqual([liveWt1Id])
    expect(store.getState().activeFileId).toBe(liveWt1Id)
    expect(store.getState().activeFileIdByWorktree['wt-1']).toBe(liveWt1Id)
    expect(
      (store.getState().unifiedTabsByWorktree['wt-1'] ?? []).map((tab) => tab.entityId)
    ).toEqual([liveWt1Id])
    expect(store.getState().tabBarOrderByWorktree['wt-1']).toEqual([liveWt1Id])
  })
})
