import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import type * as AgentStatusModule from '@/lib/agent-status'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session-state-types'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import { buildWorkspaceSessionPayload } from '../../lib/workspace-session'
import { createStoreSessionMockApi } from './store-session-test-harness'
import { createTestStore, makeWorktree } from './store-test-helpers'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/agent-status', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentStatusModule>()
  return { ...actual, detectAgentStatusFromTitle: vi.fn().mockReturnValue(null) }
})

createStoreSessionMockApi()

const WORKTREE_ID = 'repo-1::/workspace'
const FILE_PATH = '/workspace/.scratch/preview.png'
const SSH_FOLDER_ID = 'ssh-folder'
const SSH_FOLDER_KEY = folderWorkspaceKey(SSH_FOLDER_ID)
const SSH_FILE_PATH = '/srv/workspace/.scratch/preview.png'

function prepareStore() {
  const store = createTestStore()
  store.setState({
    repos: [
      { id: 'repo-1', path: '/workspace', displayName: 'Repo', badgeColor: '#000', addedAt: 0 }
    ],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace' })]
    },
    activeWorktreeId: WORKTREE_ID
  })
  return store
}

function prepareSshFolderStore() {
  const store = createTestStore()
  store.setState({
    folderWorkspaces: [
      {
        id: SSH_FOLDER_ID,
        projectGroupId: 'ssh-project',
        name: 'SSH folder',
        folderPath: '/srv/workspace',
        connectionId: 'ssh-target',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    activeWorktreeId: SSH_FOLDER_KEY
  })
  return store
}

function corruptSession(worktreeId = WORKTREE_ID, filePath = FILE_PATH): WorkspaceSessionState {
  const persistedFile = {
    filePath,
    relativePath: '.scratch/preview.png',
    worktreeId,
    language: 'image'
  }
  const editorTab = (id: string, sortOrder: number) => ({
    id,
    entityId: filePath,
    groupId: 'group-restored',
    worktreeId,
    contentType: 'editor' as const,
    label: 'preview.png',
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: 1_788_002_466_152
  })
  return {
    activeRepoId: 'repo-1',
    activeWorktreeId: worktreeId,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    openFilesByWorktree: {
      [worktreeId]: [persistedFile, { ...persistedFile }, { ...persistedFile }]
    },
    activeFileIdByWorktree: { [worktreeId]: `editor:stale-pane:${filePath}` },
    activeTabTypeByWorktree: { [worktreeId]: 'editor' },
    unifiedTabs: {
      [worktreeId]: [editorTab('editor-restored-a', 0), editorTab('editor-restored-b', 1)]
    },
    tabGroups: {
      [worktreeId]: [
        {
          id: 'group-restored',
          worktreeId,
          activeTabId: `editor:third-pane:${filePath}`,
          tabOrder: [`editor:third-pane:${filePath}`]
        }
      ]
    },
    activeGroupIdByWorktree: { [worktreeId]: 'group-restored' }
  }
}

function closeAndRestart(
  prepare: typeof prepareStore,
  session: WorkspaceSessionState,
  workspaceId: string
) {
  const store = prepare()
  store.getState().hydrateTabsSession(session)
  store.getState().hydrateEditorSession(session)

  expect.soft(store.getState().openFiles).toHaveLength(1)
  expect.soft(store.getState().unifiedTabsByWorktree[workspaceId]).toHaveLength(1)

  const activeFileId = store.getState().activeFileIdByWorktree[workspaceId]
  expect(activeFileId).toBeTruthy()
  store.getState().closeFile(activeFileId!)

  const persistedAfterClose = buildWorkspaceSessionPayload(store.getState())
  const restartedStore = prepare()
  restartedStore.getState().hydrateTabsSession(persistedAfterClose)
  restartedStore.getState().hydrateEditorSession(persistedAfterClose)
  return restartedStore.getState()
}

type Session = ReturnType<typeof corruptSession>
type PersistedTab = NonNullable<Session['unifiedTabs']>[string][number]

const persistedTabs = (session: Session) => session.unifiedTabs![WORKTREE_ID]!
const group = (id: string, activeTabId: string, tabOrder = [activeTabId]) => ({
  id,
  worktreeId: WORKTREE_ID,
  activeTabId,
  tabOrder
})
const namedTab = (
  base: PersistedTab,
  id: string,
  groupId: string,
  name: string,
  sortOrder: number
): PersistedTab => ({
  ...base,
  id,
  entityId: `/workspace/.scratch/${name}.png`,
  groupId,
  label: `${name}.png`,
  sortOrder
})
const expectedGroup = (id: string, tabOrder: string[], activeTabId?: string) =>
  expect.objectContaining({ id, tabOrder, ...(activeTabId ? { activeTabId } : {}) })

function hydrateTabs(session: Session) {
  const store = prepareStore()
  store.getState().hydrateTabsSession(session)
  return store
}

describe('corrupt editor session restore', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    {
      name: 'does not preserve duplicate records that resurrect a closed editor',
      prepare: prepareStore,
      workspaceId: WORKTREE_ID,
      filePath: FILE_PATH
    },
    {
      name: 'cleans the same corruption for an SSH-hosted folder workspace',
      prepare: prepareSshFolderStore,
      workspaceId: SSH_FOLDER_KEY,
      filePath: SSH_FILE_PATH
    }
  ])('$name', ({ prepare, workspaceId, filePath }) => {
    const restarted = closeAndRestart(prepare, corruptSession(workspaceId, filePath), workspaceId)
    expect(restarted.openFiles).toEqual([])
    expect(restarted.unifiedTabsByWorktree[workspaceId] ?? []).toEqual([])
  })

  it('rewrites group references from a duplicate editor row to the survivor', () => {
    const store = prepareStore()
    const session = corruptSession()
    session.tabGroups![WORKTREE_ID]![0] = {
      ...session.tabGroups![WORKTREE_ID]![0],
      activeTabId: 'editor-restored-b',
      tabOrder: ['editor-restored-b'],
      recentTabIds: ['editor-restored-b']
    }

    store.getState().hydrateTabsSession(session)

    expect(store.getState().unifiedTabsByWorktree[WORKTREE_ID].map((tab) => tab.id)).toEqual([
      'editor-restored-a'
    ])
    expect(store.getState().groupsByWorktree[WORKTREE_ID][0]).toEqual(
      expect.objectContaining({
        activeTabId: 'editor-restored-a',
        tabOrder: ['editor-restored-a'],
        recentTabIds: ['editor-restored-a']
      })
    )
  })

  it('does not redirect a stale alias reference into another group', () => {
    const session = corruptSession()
    const [left, right] = persistedTabs(session)
    session.unifiedTabs![WORKTREE_ID] = [
      { ...left, id: 'editor-group-a-left', groupId: 'group-a' },
      { ...right, id: 'editor-group-a-duplicate', groupId: 'group-a' },
      namedTab(right, 'editor-group-b', 'group-b', 'other', 2)
    ]
    session.tabGroups![WORKTREE_ID] = [
      group('group-a', 'editor-group-a-duplicate', [
        'editor-group-a-left',
        'editor-group-a-duplicate'
      ]),
      // This stale reference must not be rewritten with group-a's alias.
      group('group-b', 'editor-group-b', ['editor-group-a-duplicate', 'editor-group-b'])
    ]

    const store = hydrateTabs(session)

    expect(store.getState().groupsByWorktree[WORKTREE_ID]).toEqual([
      expectedGroup('group-a', ['editor-group-a-left']),
      expectedGroup('group-b', ['editor-group-b'])
    ])
  })

  it('preserves shared editor entities in separate split groups', () => {
    const session = corruptSession()
    const [left, right] = persistedTabs(session)
    session.unifiedTabs![WORKTREE_ID] = [
      { ...left, id: 'editor-left', groupId: 'group-left' },
      { ...right, id: 'editor-right', groupId: 'group-right' }
    ]
    session.tabGroups![WORKTREE_ID] = [
      group('group-left', 'editor-left'),
      group('group-right', 'editor-right')
    ]

    const store = hydrateTabs(session)
    store.getState().hydrateEditorSession(session)

    expect(store.getState().openFiles).toHaveLength(1)
    expect(store.getState().unifiedTabsByWorktree[WORKTREE_ID].map((tab) => tab.id)).toEqual([
      'editor-left',
      'editor-right'
    ])
  })

  it('does not let a globally duplicated id hydrate into another group', () => {
    const session = corruptSession()
    const [left, right] = persistedTabs(session)
    session.unifiedTabs![WORKTREE_ID] = [
      namedTab(left, 'shared-id', 'group-a', 'group-a', 0),
      namedTab(right, 'shared-id', 'group-b', 'group-b', 1),
      namedTab(right, 'group-b-only', 'group-b', 'group-b-only', 2)
    ]
    session.tabGroups![WORKTREE_ID] = [
      group('group-a', 'shared-id'),
      group('group-b', 'shared-id', ['shared-id', 'group-b-only'])
    ]

    const store = hydrateTabs(session)

    expect(store.getState().groupsByWorktree[WORKTREE_ID]).toEqual([
      expectedGroup('group-a', ['shared-id']),
      expectedGroup('group-b', ['group-b-only'], 'group-b-only')
    ])
  })

  it('keeps a stale cross-group reference away from a surviving declared owner', () => {
    const session = corruptSession()
    const [left, right] = persistedTabs(session)
    session.unifiedTabs![WORKTREE_ID] = [
      namedTab(left, 'shared-id', 'group-a', 'shared', 0),
      namedTab(left, 'group-a-only', 'group-a', 'group-a-only', 1),
      namedTab(right, 'group-b-only', 'group-b', 'group-b-only', 2)
    ]
    session.tabGroups![WORKTREE_ID] = [
      group('group-b', 'shared-id', ['shared-id', 'group-b-only']),
      group('group-a', 'group-a-only')
    ]

    const store = hydrateTabs(session)

    expect(store.getState().groupsByWorktree[WORKTREE_ID]).toEqual([
      expectedGroup('group-b', ['group-b-only'], 'group-b-only'),
      expectedGroup('group-a', ['group-a-only', 'shared-id'], 'group-a-only')
    ])
  })
})

it('restores a large editor session without rescanning earlier file owners', () => {
  const store = createTestStore()
  const count = 2_000
  let pathReads = 0
  const files = Array.from({ length: count }, (_, index) => ({
    get filePath() {
      pathReads++
      return `/project/file-${index}.ts`
    },
    relativePath: `file-${index}.ts`,
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    language: 'typescript',
    runtimeEnvironmentId: index % 2 ? ' peer ' : null,
    dirtyDraftContent: `unsaved ${index}`
  }))
  const session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    openFilesByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: files }
  }
  store.setState({ activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID })
  store.getState().hydrateEditorSession(session)
  const state = store.getState()
  expect(state.openFiles).toHaveLength(count)
  expect(pathReads).toBeLessThan(count * 20)
  for (let index = 0; index < count; index++) {
    const file = state.openFiles[index]
    expect(file.filePath).toBe(`/project/file-${index}.ts`)
    expect(state.editorDrafts[file.id]).toBe(`unsaved ${index}`)
  }
  expect(state.activeFileId).toBe(state.openFiles[0].id)
})
