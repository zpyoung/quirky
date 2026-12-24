import { describe, expect, it } from 'vitest'
import { getEditorDisplayLabel } from '@/components/editor/editor-labels'
import { buildEditorSessionData } from '@/lib/workspace-session'
import { createEditorTabsStore } from '@/store/slices/editor-slice-test-harness'
import { buildHydratedTabState } from '@/store/slices/tabs-hydration'
import { getDefaultWorkspaceSession } from '../../../../../shared/constants'

const turn = {
  target: { kind: 'local' },
  sessionId: 'session-1',
  turnId: 'turn-1',
  worktreeId: 'wt-1'
} as const

function tabsOf(store: ReturnType<typeof createEditorTabsStore>) {
  return store.getState().unifiedTabsByWorktree['wt-1'] ?? []
}

describe('openTurnChangesTab', () => {
  it('opens one tab per turn and focuses it when opened again', () => {
    const store = createEditorTabsStore()
    store.getState().openTurnChangesTab(turn)
    const [first] = tabsOf(store)
    store.getState().openTurnChangesTab({ ...turn, turnId: 'turn-2' })
    store.getState().openTurnChangesTab(turn)

    expect(tabsOf(store)).toHaveLength(2)
    expect(store.getState().openFiles).toHaveLength(2)
    expect(store.getState().activeFileId).toBe(first?.entityId)
    expect(store.getState().activeTabType).toBe('editor')
    const [file] = store.getState().openFiles
    expect(file && getEditorDisplayLabel(file)).toBe('Changed during this turn')
  })

  it('uses the given title', () => {
    const store = createEditorTabsStore()
    store.getState().openTurnChangesTab({ ...turn, title: 'Turn 3 changes' })
    const [file] = store.getState().openFiles
    expect(file && getEditorDisplayLabel(file)).toBe('Turn 3 changes')
  })

  it('focuses the tab where it is when another split group is active', () => {
    const store = createEditorTabsStore()
    store.getState().openTurnChangesTab(turn)
    const [opened] = tabsOf(store)
    const other = store.getState().createEmptySplitGroup('wt-1', opened?.groupId ?? '', 'right')
    store.getState().focusGroup('wt-1', other ?? '')

    store.getState().openTurnChangesTab(turn)

    expect(tabsOf(store)).toHaveLength(1)
    expect(store.getState().activeGroupIdByWorktree['wt-1']).toBe(opened?.groupId)
  })

  it('does not come back after a restart', () => {
    const store = createEditorTabsStore()
    store.getState().openTurnChangesTab(turn)
    const state = store.getState()
    const session = {
      ...getDefaultWorkspaceSession(),
      ...buildEditorSessionData(
        state.openFiles,
        state.editorDrafts,
        {},
        state.activeFileIdByWorktree,
        state.activeTabTypeByWorktree
      ),
      unifiedTabs: state.unifiedTabsByWorktree,
      tabGroups: state.groupsByWorktree
    }

    const restored = buildHydratedTabState(session, new Set(['wt-1']))

    expect(session.openFilesByWorktree).toEqual({})
    expect(restored.unifiedTabsByWorktree['wt-1'] ?? []).toEqual([])
  })
})
