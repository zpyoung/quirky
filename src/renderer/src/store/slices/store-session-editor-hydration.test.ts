import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session-state-types'
import { createTestStore } from './store-test-helpers'
import { createStoreSessionMockApi } from './store-session-test-harness'
import { bootStore, savedSession } from './store-session-hydration-fixture'
import { WT1, viewOf, groupOf } from './store-workspace-scenario-fixture'

createStoreSessionMockApi()
const FLOATING = FLOATING_TERMINAL_WORKTREE_ID
const NOTE = '/quirky/userData/floating-workspace/note.md'
const README = '/path/wt1/README.md'
const INDEX = '/path/wt1/src/index.ts'
const APP = '/path/wt1/src/app.ts'

function ownedEditorFileId(
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined
): string {
  const runtimeKey = runtimeEnvironmentId?.trim() || 'local'
  return `editor:${encodeURIComponent(worktreeId)}:${encodeURIComponent(runtimeKey)}:${encodeURIComponent(filePath)}`
}

type Store = ReturnType<typeof createTestStore>

const floatingStore = (): Store => {
  const store = createTestStore()
  store.setState({ activeWorktreeId: FLOATING })
  return store
}

const bootActive = (): Store => bootStore([WT1], { activeWorktreeId: WT1 })

function savedFile(
  filePath: string,
  relativePath: string,
  language = 'typescript',
  worktreeId = WT1
) {
  return { filePath, relativePath, worktreeId, language }
}

const floatingFile = (filePath: string, relativePath: string) => ({
  ...savedFile(filePath, relativePath, 'markdown', FLOATING),
  runtimeEnvironmentId: null
})

function hydrate(store: Store, session: Partial<WorkspaceSessionState>) {
  store.getState().hydrateEditorSession(savedSession({ activeWorktreeId: WT1, ...session }))
  return store.getState()
}

/** One editor workspace whose only group shows `views` in order. */
function sessionWithViews(
  worktreeId: string,
  groupId: string,
  views: string[],
  recentTabIds: string[]
) {
  return {
    activeTabTypeByWorktree: { [worktreeId]: 'editor' as const },
    unifiedTabs: {
      [worktreeId]: views.map((id, index) => ({
        ...viewOf(worktreeId, groupId, id, id, 'editor'),
        sortOrder: index,
        createdAt: index + 1
      }))
    },
    tabGroups: {
      [worktreeId]: [{ ...groupOf(worktreeId, groupId, views), recentTabIds }]
    },
    activeGroupIdByWorktree: { [worktreeId]: groupId }
  }
}

function hydrateTabsAndEditor(store: Store, session: Partial<WorkspaceSessionState>) {
  const saved = savedSession(session)
  store.getState().hydrateTabsSession(saved)
  store.getState().hydrateEditorSession(saved)
  return store.getState()
}

describe('hydrateEditorSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('restores edit-mode files from persisted session', () => {
    // Why the store is preset: hydrateEditorSession reads activeWorktreeId from it (set by hydrateWorkspaceSession), not the raw session.
    const s = hydrate(bootActive(), {
      openFilesByWorktree: {
        [WT1]: [
          savedFile(INDEX, 'src/index.ts'),
          { ...savedFile(README, 'README.md', 'markdown'), isPreview: true }
        ]
      },
      activeFileIdByWorktree: { [WT1]: INDEX },
      activeTabTypeByWorktree: { [WT1]: 'editor' },
      markdownFrontmatterVisible: { [README]: false }
    })

    expect(s.openFiles).toHaveLength(2)
    expect(s.openFiles[0].filePath).toBe(INDEX)
    expect(s.openFiles[0].mode).toBe('edit')
    expect(s.openFiles[0].isDirty).toBe(false)
    expect(s.openFiles[1].isPreview).toBe(true)
    expect(s.markdownFrontmatterVisible).toEqual({ [README]: false })
    expect(s.activeFileId).toBe(INDEX)
    expect(s.activeTabType).toBe('editor')
  })

  it('restores floating workspace markdown files without a repo worktree', () => {
    const fileId = ownedEditorFileId(NOTE, FLOATING, null)

    const s = hydrate(floatingStore(), {
      activeRepoId: null,
      activeWorktreeId: FLOATING,
      openFilesByWorktree: {
        [FLOATING]: [{ ...floatingFile(NOTE, 'note.md'), dirtyDraftContent: '' }]
      },
      activeFileIdByWorktree: { [FLOATING]: NOTE },
      activeTabTypeByWorktree: { [FLOATING]: 'editor' }
    })

    expect(s.openFiles).toEqual([
      expect.objectContaining({
        id: fileId,
        filePath: NOTE,
        worktreeId: FLOATING,
        runtimeEnvironmentId: null,
        isDirty: true
      })
    ])
    expect(s.editorDrafts).toEqual({ [fileId]: '' })
    expect(s.markdownFrontmatterVisible).toEqual({})
    expect(s.activeFileIdByWorktree[FLOATING]).toBe(fileId)
  })

  // Pre-flip sessions stored `true` for the (then non-default) visible state.
  it.each([
    [
      'migrates hydrated front-matter visibility to owner-qualified editor file ids',
      false,
      { [ownedEditorFileId(NOTE, FLOATING, null)]: false }
    ],
    [
      'drops legacy visible=true front-matter entries so upgraded sessions fall back to the visible default',
      true,
      {}
    ]
  ])('%s', (_title, stored, restored) => {
    const s = hydrate(floatingStore(), {
      activeRepoId: null,
      activeWorktreeId: FLOATING,
      openFilesByWorktree: { [FLOATING]: [floatingFile(NOTE, 'note.md')] },
      activeFileIdByWorktree: { [FLOATING]: NOTE },
      activeTabTypeByWorktree: { [FLOATING]: 'editor' },
      markdownFrontmatterVisible: { [NOTE]: stored }
    })

    // strict, so a leftover key holding undefined does not pass as absent
    expect(s.markdownFrontmatterVisible).toStrictEqual(restored)
  })

  it('falls back to the floating workspace file id when duplicate paths are owner-qualified', () => {
    const s = hydrate(bootStore([WT1], { activeWorktreeId: FLOATING }), {
      activeWorktreeId: FLOATING,
      openFilesByWorktree: {
        [WT1]: [savedFile(README, 'README.md', 'markdown')],
        [FLOATING]: [floatingFile(README, 'README.md')]
      },
      activeFileIdByWorktree: { [WT1]: README, [FLOATING]: README },
      activeTabTypeByWorktree: { [WT1]: 'editor', [FLOATING]: 'editor' }
    })

    const floatingActiveFileId = s.activeFileIdByWorktree[FLOATING]
    expect(floatingActiveFileId).not.toBe(README)
    expect(
      s.openFiles.some((file) => file.id === floatingActiveFileId && file.worktreeId === FLOATING)
    ).toBe(true)
  })

  it('keeps same-path local and runtime legacy references on their original owners', () => {
    const runtimeEnvironmentId = 'runtime-1'
    const runtimeFileId = ownedEditorFileId(APP, WT1, runtimeEnvironmentId)
    const file = savedFile(APP, 'src/app.ts')

    const s = hydrateTabsAndEditor(bootActive(), {
      activeWorktreeId: WT1,
      openFilesByWorktree: { [WT1]: [file, { ...file, runtimeEnvironmentId }] },
      activeFileIdByWorktree: { [WT1]: APP },
      ...sessionWithViews(WT1, 'group-1', [APP, runtimeFileId], [runtimeFileId, APP])
    })

    expect(s.openFiles).toEqual([
      expect.objectContaining({
        id: APP,
        filePath: APP,
        worktreeId: WT1,
        runtimeEnvironmentId: undefined
      }),
      expect.objectContaining({
        id: runtimeFileId,
        filePath: APP,
        worktreeId: WT1,
        runtimeEnvironmentId
      })
    ])
    expect(s.activeFileIdByWorktree[WT1]).toBe(APP)
    expect(s.unifiedTabsByWorktree[WT1]?.map((tab) => tab.id)).toEqual([APP, runtimeFileId])
    expect(s.unifiedTabsByWorktree[WT1]?.map((tab) => tab.entityId)).toEqual([APP, runtimeFileId])
    expect(s.groupsByWorktree[WT1]?.[0]).toEqual(
      expect.objectContaining({
        activeTabId: APP,
        tabOrder: [APP, runtimeFileId],
        recentTabIds: [runtimeFileId, APP]
      })
    )
  })

  it('drops a duplicate persisted file that would restore under an already used id', () => {
    const file = { ...savedFile(APP, 'src/app.ts'), runtimeEnvironmentId: 'runtime-1' }

    // The schema allows a repeated (path, worktree, runtime) tuple; both entries resolve to one owned id.
    const s = hydrate(bootActive(), {
      openFilesByWorktree: { [WT1]: [file, { ...file }] },
      activeFileIdByWorktree: {},
      activeTabTypeByWorktree: { [WT1]: 'editor' }
    })

    expect(s.openFiles.map((open) => open.id)).toEqual([ownedEditorFileId(APP, WT1, 'runtime-1')])
  })

  const floatingReadme = ownedEditorFileId(README, FLOATING, null)

  it.each([
    [
      'keeps floating owner-qualified editor ids aligned with restored unified tabs',
      floatingReadme
    ],
    ['migrates legacy floating unified tab file-path references to the hydrated owner id', README]
  ])('%s', (_title, storedId) => {
    const s = hydrateTabsAndEditor(floatingStore(), {
      activeRepoId: null,
      activeWorktreeId: FLOATING,
      openFilesByWorktree: { [FLOATING]: [floatingFile(README, 'README.md')] },
      activeFileIdByWorktree: { [FLOATING]: storedId },
      ...sessionWithViews(FLOATING, 'floating-group-1', [storedId], [storedId])
    })

    expect(s.openFiles).toEqual([
      expect.objectContaining({ id: floatingReadme, filePath: README, worktreeId: FLOATING })
    ])
    expect(s.activeFileIdByWorktree[FLOATING]).toBe(floatingReadme)
    expect(s.unifiedTabsByWorktree[FLOATING]).toEqual([
      expect.objectContaining({ id: floatingReadme, entityId: floatingReadme })
    ])
    expect(s.groupsByWorktree[FLOATING]).toEqual([
      expect.objectContaining({
        activeTabId: floatingReadme,
        tabOrder: [floatingReadme],
        recentTabIds: [floatingReadme]
      })
    ])
  })

  it('re-detects restored file languages instead of trusting stale session data', () => {
    const notebook = '/path/wt1/notebooks/example.ipynb'

    const s = hydrate(bootActive(), {
      openFilesByWorktree: { [WT1]: [savedFile(notebook, 'notebooks/example.ipynb', 'json')] },
      activeFileIdByWorktree: { [WT1]: notebook },
      activeTabTypeByWorktree: { [WT1]: 'editor' }
    })

    expect(s.openFiles[0]).toEqual(
      expect.objectContaining({ filePath: notebook, language: 'notebook' })
    )
  })

  it('does nothing when no editor files are persisted', () => {
    const s = hydrate(createTestStore(), { activeRepoId: null, activeWorktreeId: null })

    expect(s.openFiles).toHaveLength(0)
    expect(s.activeFileId).toBeNull()
    expect(s.activeTabType).toBe('terminal')
  })

  it('clears stale editor markers when no edit-mode files restore for the active worktree', () => {
    const s = hydrate(bootStore([WT1], { activeWorktreeId: WT1, activeTabType: 'editor' }), {
      activeFileIdByWorktree: { [WT1]: `${WT1}::diff::unstaged::src/index.ts` },
      activeTabTypeByWorktree: { [WT1]: 'editor' }
    })

    expect(s.openFiles).toHaveLength(0)
    expect(s.activeFileId).toBeNull()
    expect(s.activeTabType).toBe('terminal')
    expect(s.activeFileIdByWorktree[WT1]).toBeUndefined()
    expect(s.activeTabTypeByWorktree[WT1]).toBeUndefined()
  })

  it('promotes the first restored edit file if persisted activeFileId is missing', () => {
    const s = hydrate(bootActive(), {
      openFilesByWorktree: { [WT1]: [savedFile(INDEX, 'src/index.ts')] },
      // Points to a file that no longer exists in the restored set
      activeFileIdByWorktree: { [WT1]: '/path/wt1/gone.ts' },
      activeTabTypeByWorktree: { [WT1]: 'editor' }
    })

    expect(s.openFiles).toHaveLength(1)
    expect(s.activeFileId).toBe(INDEX)
    expect(s.activeTabType).toBe('editor')
    expect(s.activeFileIdByWorktree[WT1]).toBe(INDEX)
    expect(s.activeTabTypeByWorktree[WT1]).toBe('editor')
  })

  it('filters out files for deleted worktrees', () => {
    const gone = 'repo1::/path/gone'
    const goneFile = '/path/gone/src/app.ts'

    const s = hydrate(bootActive(), {
      openFilesByWorktree: {
        [WT1]: [savedFile(INDEX, 'src/index.ts')],
        [gone]: [savedFile(goneFile, 'src/app.ts', 'typescript', gone)]
      },
      activeFileIdByWorktree: { [WT1]: INDEX, [gone]: goneFile },
      activeTabTypeByWorktree: { [WT1]: 'editor', [gone]: 'editor' }
    })

    expect(s.openFiles).toHaveLength(1)
    expect(s.openFiles[0].worktreeId).toBe(WT1)
    expect(s.activeFileIdByWorktree[gone]).toBeUndefined()
    expect(s.activeTabTypeByWorktree[gone]).toBeUndefined()
  })
})
