import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFilePathRekey } from './editor'
import { openRepoFile } from './editor-tab-fixture'
import type { Tab, TabGroup } from '../../../../shared/tab-types'

// Stage-1 foundation: rekeyOpenFilesForPathChange atomically retargets an open
// edit session across an Quirky-owned move (no close/reopen), preserving all
// id-keyed state and failing closed on collision/stale without mutating.

const openLocal = (relativePath: string, patch: Parameters<typeof openRepoFile>[2] = {}) =>
  openRepoFile(
    useAppStore,
    relativePath,
    { runtimeEnvironmentId: null, ...patch },
    { suppressActiveRuntimeFallback: true }
  )

const openedId = () => useAppStore.getState().openFiles[0]!.id
const openIds = () => useAppStore.getState().openFiles.map((f) => f.id)

function seedEditTab(overrides: Partial<Record<string, unknown>> = {}): void {
  const state = useAppStore.getState()
  const id = openLocal('a.md')
  state.setEditorDraft(id, '20 min of work')
  state.markFileDirty(id, true)
  state.setLastKnownDiskSignature(id, 'sig-a')
  useAppStore.setState((s) => ({
    editorCursorLine: { ...s.editorCursorLine, [id]: 42 },
    markdownViewMode: { ...s.markdownViewMode, [id]: 'rendered' } as never,
    activeFileId: id,
    activeFileIdByWorktree: { ...s.activeFileIdByWorktree, 'wt-1': id },
    tabBarOrderByWorktree: { ...s.tabBarOrderByWorktree, 'wt-1': [id] },
    ...overrides
  }))
}

function rekeyFor(oldId: string, newPath: string, newRel: string): OpenFilePathRekey {
  return {
    oldFileId: oldId,
    newFileId: newPath, // path-derived id for a local tab
    oldFilePath: '/repo/a.md',
    newFilePath: newPath,
    newRelativePath: newRel
  }
}

function rekey(oldId: string, moveOperationId?: string, newPath = '/repo/sub/a.md') {
  return useAppStore.getState().rekeyOpenFilesForPathChange({
    rekeys: [rekeyFor(oldId, newPath, newPath.replace('/repo/', ''))],
    moveOperationId
  })
}

describe('rekeyOpenFilesForPathChange', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('retargets the session preserving draft, dirty, baseline, cursor, view, active, tab bar', () => {
    seedEditTab()
    const oldId = openedId()
    const newPath = '/repo/sub/a.md'

    const result = rekey(oldId)

    expect(result).toEqual({ ok: true })
    const s = useAppStore.getState()
    const moved = s.openFiles[0]!
    expect(moved.id).toBe(newPath)
    expect(moved.filePath).toBe(newPath)
    expect(moved.relativePath).toBe('sub/a.md')
    expect(moved.isDirty).toBe(true)
    expect(moved.lastKnownDiskSignature).toBe('sig-a')
    // id-keyed state migrated to the new id, old key gone.
    expect(s.editorDrafts[newPath]).toBe('20 min of work')
    expect(s.editorDrafts[oldId]).toBeUndefined()
    expect(s.editorCursorLine[newPath]).toBe(42)
    expect(s.editorCursorLine[oldId]).toBeUndefined()
    expect(s.markdownViewMode[newPath]).toBe('rendered')
    expect(s.activeFileId).toBe(newPath)
    expect(s.activeFileIdByWorktree['wt-1']).toBe(newPath)
    expect(s.tabBarOrderByWorktree['wt-1']).toEqual([newPath])
  })

  it('migrates unified tab entityId/id and group order', () => {
    seedEditTab()
    const oldId = openedId()
    const tab: Tab = {
      id: oldId,
      entityId: oldId,
      contentType: 'editor',
      groupId: 'g1',
      title: 'a.md'
    } as never
    const group: TabGroup = {
      id: 'g1',
      tabOrder: [oldId],
      activeTabId: oldId,
      recentTabIds: [oldId]
    } as never
    useAppStore.setState({
      unifiedTabsByWorktree: { 'wt-1': [tab] },
      groupsByWorktree: { 'wt-1': [group] }
    } as never)
    const newPath = '/repo/sub/a.md'

    rekey(oldId)

    const s = useAppStore.getState()
    const movedTab = s.unifiedTabsByWorktree['wt-1']![0]!
    expect(movedTab.entityId).toBe(newPath)
    expect(movedTab.id).toBe(newPath)
    const movedGroup = s.groupsByWorktree['wt-1']![0]!
    expect(movedGroup.tabOrder).toEqual([newPath])
    expect(movedGroup.activeTabId).toBe(newPath)
    expect(movedGroup.recentTabIds).toEqual([newPath])
  })

  it('rejects a collision with a distinct live session and mutates nothing', () => {
    seedEditTab()
    const oldId = openedId()
    // A second, unrelated open tab already lives at the destination id.
    openLocal('sub/a.md')
    const before = openIds()

    const result = rekey(oldId)

    expect(result).toEqual({ ok: false, reason: 'collision' })
    expect(openIds()).toEqual(before)
  })

  it('reports stale when a source id is no longer open, mutating nothing', () => {
    seedEditTab()
    const before = openIds()

    const result = useAppStore.getState().rekeyOpenFilesForPathChange({
      rekeys: [rekeyFor('editor:gone', '/repo/sub/a.md', 'sub/a.md')]
    })

    expect(result).toEqual({ ok: false, reason: 'stale' })
    expect(openIds()).toEqual(before)
  })

  it('consumes untitled status on an explicit rename', () => {
    const oldId = openLocal('untitled.md', { isUntitled: true })

    useAppStore.getState().rekeyOpenFilesForPathChange({
      rekeys: [
        {
          oldFileId: oldId,
          newFileId: '/repo/named.md',
          oldFilePath: '/repo/untitled.md',
          newFilePath: '/repo/named.md',
          newRelativePath: 'named.md',
          consumeUntitled: true
        }
      ]
    })

    const moved = useAppStore.getState().openFiles[0]!
    expect(moved.isUntitled).toBeUndefined()
    expect(moved.filePath).toBe('/repo/named.md')
  })

  it('installs the move-echo provenance on a dirty destination when moveOperationId is set', () => {
    seedEditTab()
    const oldId = openedId()
    const newPath = '/repo/sub/a.md'

    rekey(oldId, 'op-42')

    const moved = useAppStore.getState().openFiles[0]!
    expect(moved.pendingSelfMoveEcho).toEqual({ operationId: 'op-42', targetPath: newPath })
  })

  it('does not verify a tab already showing the changed-on-disk banner', () => {
    seedEditTab()
    const oldId = openedId()
    // A dirty tab that already conflicts with disk keeps its banner.
    useAppStore.getState().setExternalMutation(oldId, 'changed')

    rekey(oldId, 'op-42')

    const moved = useAppStore.getState().openFiles[0]!
    expect(moved.externalMutation).toBe('changed')
    expect(moved.pendingSelfMoveEcho).toBeUndefined()
  })

  it('migrates a pending editor reveal keyed by fileId to the new tab id', () => {
    seedEditTab()
    const oldId = openedId()
    useAppStore.setState({
      pendingEditorReveal: { fileId: oldId, filePath: '/repo/a.md', line: 40, requestId: 1 }
    } as never)

    rekey(oldId)

    const reveal = useAppStore.getState().pendingEditorReveal!
    expect(reveal.fileId).toBe(useAppStore.getState().openFiles[0]!.id)
    expect(reveal.filePath).toBe('/repo/sub/a.md')
  })

  it('does not verify a clean destination', () => {
    seedEditTab()
    const oldId = openedId()
    useAppStore.getState().markFileDirty(oldId, false)

    rekey(oldId, 'op-42')

    const moved = useAppStore.getState().openFiles[0]!
    expect(moved.pendingSelfMoveEcho).toBeUndefined()
  })

  it('detaches a moved tab from the host mirror so the snapshot cannot cull it', () => {
    seedEditTab()
    const oldId = openedId()
    useAppStore.setState((s) => ({
      openFiles: s.openFiles.map((f) =>
        f.id === oldId ? { ...f, mirroredFromRuntimeSession: true } : f
      )
    }))

    rekey(oldId)

    expect(useAppStore.getState().openFiles[0]!.mirroredFromRuntimeSession).toBeUndefined()
  })

  it('leaves a reveal keyed by another worktree file id untouched when only the path matches', () => {
    seedEditTab()
    // A same-path tab in a second worktree: the reveal belongs to it, not to the rekeyed tab.
    openLocal('a.md', { worktreeId: 'wt-2' })
    const rekeyedId = useAppStore.getState().openFiles[0]!.id
    const otherWorktreeId = useAppStore.getState().openFiles[1]!.id
    expect(otherWorktreeId).not.toBe(rekeyedId)
    useAppStore.setState({
      pendingEditorReveal: { fileId: otherWorktreeId, filePath: '/repo/a.md', line: 40 }
    } as never)

    const result = rekey(rekeyedId)

    expect(result).toEqual({ ok: true })
    expect(
      useAppStore.getState().openFiles.find((file) => file.id === '/repo/sub/a.md')
    ).toMatchObject({ filePath: '/repo/sub/a.md' })
    const reveal = useAppStore.getState().pendingEditorReveal!
    expect(reveal.fileId).toBe(otherWorktreeId)
    expect(reveal.filePath).toBe('/repo/a.md')
  })

  it('migrates a pending editor reveal to the new path', () => {
    seedEditTab()
    const oldId = openedId()
    useAppStore.setState({
      pendingEditorReveal: { filePath: '/repo/a.md', requestId: 1 }
    } as never)

    rekey(oldId)

    expect(useAppStore.getState().pendingEditorReveal?.filePath).toBe('/repo/sub/a.md')
  })
})
