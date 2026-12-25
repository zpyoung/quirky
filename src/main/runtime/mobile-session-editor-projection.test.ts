import { describe, expect, it } from 'vitest'
import { ownedEditorFileId } from '../../shared/workspace-session-pane-ownership'
import type { WorkspaceSessionState } from '../../shared/workspace-session-state-types'
import {
  buildHeadlessMobileSessionEditorTabs,
  retireHeadlessEditorTab
} from './mobile-session-editor-projection'

const WT = 'repo-1::/Users/dev/quirky'
const FILE = '/Users/dev/quirky/notes.ts'

/** A persisted editor tab whose unified tab names its file by the owned id. */
function ownedSession(): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: WT,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    openFilesByWorktree: {
      [WT]: [{ filePath: FILE, relativePath: 'notes.ts', worktreeId: WT, language: 'typescript' }]
    },
    unifiedTabs: {
      [WT]: [
        {
          id: 'tab-1',
          entityId: ownedEditorFileId(FILE, WT, undefined),
          groupId: 'group-1',
          worktreeId: WT,
          contentType: 'editor',
          label: 'notes.ts',
          customLabel: null,
          color: '#ff0000',
          sortOrder: 0,
          createdAt: 0,
          isPinned: true
        }
      ]
    },
    tabGroups: {
      [WT]: [{ id: 'group-1', worktreeId: WT, activeTabId: 'tab-1', tabOrder: ['tab-1'] }]
    }
  }
}

function activeOwnedSession(): WorkspaceSessionState {
  return {
    ...ownedSession(),
    activeTabTypeByWorktree: { [WT]: 'editor' },
    activeFileIdByWorktree: { [WT]: ownedEditorFileId(FILE, WT, undefined) }
  }
}

describe('headless editor tabs under an owned id', () => {
  it('lists and retires the unified tab', () => {
    const session = ownedSession()
    expect(buildHeadlessMobileSessionEditorTabs(WT, session)).toEqual([
      expect.objectContaining({ id: 'tab-1', filePath: FILE, color: '#ff0000', isPinned: true })
    ])
    const retired = retireHeadlessEditorTab(session, WT, { id: 'tab-1', filePath: FILE })
    expect(retired?.unifiedTabs?.[WT]).toEqual([])
    expect(retired?.tabGroups?.[WT]?.[0]?.tabOrder).toEqual([])
  })

  it('does not list a row mirrored from a paired host', () => {
    const session = ownedSession()
    session.openFilesByWorktree = {
      [WT]: [
        {
          filePath: FILE,
          relativePath: 'notes.ts',
          worktreeId: WT,
          language: 'typescript',
          runtimeEnvironmentId: 'peer',
          mirroredFromRuntimeSession: true
        }
      ]
    }
    expect(buildHeadlessMobileSessionEditorTabs(WT, session)).toEqual([])
  })

  it('shows it as the active file', () => {
    expect(buildHeadlessMobileSessionEditorTabs(WT, activeOwnedSession())).toEqual([
      expect.objectContaining({ id: 'tab-1', isActive: true })
    ])
  })

  it('clears the active file when it retires', () => {
    const retired = retireHeadlessEditorTab(activeOwnedSession(), WT, {
      id: 'tab-1',
      filePath: FILE
    })

    expect(retired?.activeFileIdByWorktree?.[WT]).toBeNull()
  })
})

describe('one unsaved file in two splits of a headless host', () => {
  function splitSession(): WorkspaceSessionState {
    const base = activeOwnedSession()
    const view = base.unifiedTabs![WT]![0]!
    return {
      ...base,
      openFilesByWorktree: {
        [WT]: [
          {
            filePath: FILE,
            relativePath: 'notes.ts',
            worktreeId: WT,
            language: 'typescript',
            dirtyDraftContent: 'draft'
          }
        ]
      },
      unifiedTabs: { [WT]: [view, { ...view, id: 'tab-2', groupId: 'group-2' }] },
      tabGroups: {
        [WT]: [
          { id: 'group-1', worktreeId: WT, activeTabId: 'tab-1', tabOrder: ['tab-1'] },
          { id: 'group-2', worktreeId: WT, activeTabId: 'tab-2', tabOrder: ['tab-2'] }
        ]
      }
    }
  }

  it.each([
    ['tab-1', 'tab-2'],
    ['tab-2', 'tab-1']
  ])('closing %s keeps the draft in %s, which then refuses to close', (closed, kept) => {
    const session = splitSession()
    const retired = retireHeadlessEditorTab(session, WT, { id: closed, filePath: FILE })

    expect(retired?.openFilesByWorktree).toEqual(session.openFilesByWorktree)
    expect(retired?.activeFileIdByWorktree).toEqual(session.activeFileIdByWorktree)
    expect(retired?.unifiedTabs?.[WT]?.map((tab) => tab.id)).toEqual([kept])
    expect(retired?.tabGroups?.[WT]?.flatMap((group) => group.tabOrder)).toEqual([kept])
    expect(() => retireHeadlessEditorTab(retired!, WT, { id: kept, filePath: FILE })).toThrow(
      'editor_tab_has_unsaved_draft'
    )
  })
})

const ENV = 'env-1'

/** A runtime-environment and a local file at one path: the runtime one listed first and owned. */
function twoOwnerSession(): WorkspaceSessionState {
  const base = ownedSession()
  const file = { filePath: FILE, relativePath: 'notes.ts', worktreeId: WT, language: 'typescript' }
  const tab = base.unifiedTabs![WT]![0]!
  return {
    ...base,
    openFilesByWorktree: {
      [WT]: [{ ...file, runtimeEnvironmentId: ENV, dirtyDraftContent: 'runtime draft' }, file]
    },
    unifiedTabs: {
      [WT]: [
        { ...tab, id: 'tab-local', entityId: FILE, color: null, isPinned: false },
        { ...tab, id: 'tab-runtime', entityId: ownedEditorFileId(FILE, WT, ENV) }
      ]
    },
    tabGroups: {
      [WT]: [
        {
          id: 'group-1',
          worktreeId: WT,
          activeTabId: 'tab-local',
          tabOrder: ['tab-local', 'tab-runtime']
        }
      ]
    },
    activeTabIdByWorktree: { [WT]: 'tab-local' },
    activeTabTypeByWorktree: { [WT]: 'editor' },
    activeFileIdByWorktree: { [WT]: FILE }
  }
}

describe('two owners of one path on a headless host', () => {
  it("lists each record under its own owner's tab", () => {
    expect(buildHeadlessMobileSessionEditorTabs(WT, twoOwnerSession())).toEqual([
      expect.objectContaining({ id: 'tab-runtime', isDirty: true, isActive: false }),
      expect.objectContaining({ id: 'tab-local', isDirty: false, isActive: true })
    ])
  })

  it('retiring the runtime tab keeps the local record, its tab and the active file', () => {
    const retired = retireHeadlessEditorTab(
      twoOwnerSession(),
      WT,
      { id: 'tab-runtime', filePath: FILE },
      true
    )

    expect(retired?.openFilesByWorktree?.[WT]).toEqual([
      twoOwnerSession().openFilesByWorktree?.[WT]?.[1]
    ])
    expect(retired?.unifiedTabs?.[WT]?.map((tab) => tab.id)).toEqual(['tab-local'])
    expect(retired?.activeFileIdByWorktree?.[WT]).toBe(FILE)
    expect(retired?.activeTabIdByWorktree?.[WT]).toBe('tab-local')
  })

  it("retiring the local tab ignores the runtime record's draft and keeps that record", () => {
    const retired = retireHeadlessEditorTab(twoOwnerSession(), WT, {
      id: 'tab-local',
      filePath: FILE
    })

    expect(retired?.openFilesByWorktree?.[WT]?.map((file) => file.runtimeEnvironmentId)).toEqual([
      ENV
    ])
    expect(retired?.unifiedTabs?.[WT]?.map((tab) => tab.id)).toEqual(['tab-runtime'])
    expect(retired?.activeFileIdByWorktree?.[WT]).toBeNull()
  })

  it('retires nothing for a tab id neither owner is listed under', () => {
    expect(
      retireHeadlessEditorTab(twoOwnerSession(), WT, { id: 'tab-gone', filePath: FILE }, true)
    ).toBeNull()
  })
})

describe('buildHeadlessMobileSessionEditorTabs untitled notes', () => {
  it('lists a restored untitled note as untitled, so a phone cannot save it unnamed', () => {
    const file = (name: string, extra: Record<string, unknown> = {}) => ({
      filePath: `/repo/${name}`,
      relativePath: name,
      worktreeId: WT,
      language: 'markdown',
      ...extra
    })
    const session = {
      ...ownedSession(),
      openFilesByWorktree: { [WT]: [file('untitled.md', { isUntitled: true }), file('notes.md')] }
    }
    const tabs = buildHeadlessMobileSessionEditorTabs(WT, session)

    expect(tabs.map((tab) => tab.type === 'markdown' && tab.isUntitled)).toEqual([true, undefined])
  })
})
