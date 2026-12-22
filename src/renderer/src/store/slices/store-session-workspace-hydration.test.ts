import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import type { DetectedWorktreeListResult } from '../../../../shared/worktree/types'
import { getDefaultWorkspaceSession } from '../../../../shared/constants'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import { createTestStore, makeTab, makeLayout, TEST_REPO } from './store-test-helpers'
import { createStoreSessionMockApi, makeBrowserTab } from './store-session-test-harness'
import { bootStore, savedSession, sessionWorktree } from './store-session-hydration-fixture'
import { WT1, groupOf, viewOf } from './store-workspace-scenario-fixture'

createStoreSessionMockApi()

const emptyScan = (authoritative: boolean): DetectedWorktreeListResult => ({
  repoId: 'repo1',
  authoritative,
  source: authoritative ? 'git' : 'metadata-fallback',
  worktrees: []
})

/** Hydrate one saved terminal tab for `worktreeId`, which the session also names as active. */
function hydrateOneTab(
  store: ReturnType<typeof createTestStore>,
  worktreeId: string,
  tabId: string
) {
  store.getState().hydrateWorkspaceSession(
    savedSession({
      activeWorktreeId: worktreeId,
      activeTabId: tabId,
      tabsByWorktree: { [worktreeId]: [makeTab({ id: tabId, worktreeId })] },
      terminalLayoutsByTabId: { [tabId]: makeLayout() }
    })
  )
  return store.getState()
}

describe('hydrateWorkspaceSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('filters out tabs for invalid worktree IDs', () => {
    const gone = 'repo1::/path/gone'
    const store = bootStore([WT1])

    store.getState().hydrateWorkspaceSession(
      savedSession({
        activeWorktreeId: gone,
        activeTabId: 'tab-invalid',
        tabsByWorktree: {
          [WT1]: [makeTab({ id: 'tab-valid', worktreeId: WT1 })],
          [gone]: [makeTab({ id: 'tab-invalid', worktreeId: gone })]
        },
        terminalLayoutsByTabId: { 'tab-valid': makeLayout(), 'tab-invalid': makeLayout() }
      })
    )
    const s = store.getState()

    expect(s.tabsByWorktree[WT1]).toHaveLength(1)
    expect(s.tabsByWorktree[WT1][0].id).toBe('tab-valid')
    expect(s.tabsByWorktree[gone]).toBeUndefined()
    expect(s.activeWorktreeId).toBeNull()
    expect(s.activeTabId).toBeNull()
    expect(s.terminalLayoutsByTabId['tab-valid']).toBeDefined()
    expect(s.terminalLayoutsByTabId['tab-invalid']).toBeUndefined()
    // Why: two-phase hydration keeps workspaceSessionReady false until reconnectPersistedTerminals() flips it after eager spawns.
    expect(s.workspaceSessionReady).toBe(false)
  })

  it('hydrates quick command labels from unified tabs back to terminal tabs', () => {
    const store = bootStore([WT1])

    store.getState().hydrateWorkspaceSession(
      savedSession({
        activeWorktreeId: WT1,
        activeTabId: 'tab-1',
        tabsByWorktree: {
          [WT1]: [makeTab({ id: 'tab-1', worktreeId: WT1, title: 'pnpm test' })]
        },
        terminalLayoutsByTabId: { 'tab-1': makeLayout() },
        unifiedTabs: {
          [WT1]: [{ ...viewOf(WT1, 'group-1', 'tab-1'), quickCommandLabel: 'Run tests' }]
        },
        tabGroups: { [WT1]: [groupOf(WT1, 'group-1', ['tab-1'])] }
      })
    )

    expect(store.getState().tabsByWorktree[WT1][0].quickCommandLabel).toBe('Run tests')
  })

  // Why (#1158): empty per-repo worktrees can mean a degraded fetch or reconnect race, and a metadata
  // fallback means the runtime did not prove deletion; neither makes persisted tabs stale.
  it.each([
    ['whose worktrees have not loaded yet', {}],
    [
      'after a non-authoritative worktree fetch',
      { detectedWorktreesByRepo: { repo1: emptyScan(false) } }
    ]
  ])('preserves tabs for a known repo %s', (_title, state) => {
    const s = hydrateOneTab(bootStore([], state), WT1, 'tab1')

    expect(s.tabsByWorktree[WT1]).toHaveLength(1)
    expect(s.tabsByWorktree[WT1][0].id).toBe('tab1')
    expect(s.terminalLayoutsByTabId['tab1']).toBeDefined()
    expect(s.activeWorktreeId).toBe(WT1)
    expect(s.activeTabId).toBe('tab1')
  })

  // Why: once git answers authoritatively an empty list means deleted worktrees, and a removed
  // repo's tabs are genuinely stale; only listed repos get the carve-out.
  it.each([
    [
      'when an authoritative scan reports no matching worktrees',
      'repo1::/path/deleted',
      { detectedWorktreesByRepo: { repo1: emptyScan(true) } }
    ],
    ['for an unknown repo', 'repoGone::/path/wt1', {}]
  ])('drops tabs %s', (_title, worktreeId, state) => {
    const s = hydrateOneTab(bootStore([], state), worktreeId, 'tab-stale')

    expect(s.tabsByWorktree[worktreeId]).toBeUndefined()
    expect(s.terminalLayoutsByTabId['tab-stale']).toBeUndefined()
    expect(s.activeWorktreeId).toBeNull()
    expect(s.activeTabId).toBeNull()
  })

  it('restores valid activeWorktreeId and activeTabId', () => {
    const s = hydrateOneTab(bootStore([WT1]), WT1, 'tab1')

    expect(s.activeWorktreeId).toBe(WT1)
    expect(s.activeTabId).toBe('tab1')
    expect(s.activeRepoId).toBe('repo1')
    // Why: pendingActivationSpawn keeps the mount's reattach/respawn from counting as activity and bouncing the worktree up Recent.
    expect(s.tabsByWorktree[WT1][0].pendingActivationSpawn).toBe(true)
    // Marked ever-activated so a later click doesn't retag and suppress a real codex-restart/new-pane bump.
    expect(s.everActivatedWorktreeIds.has(WT1)).toBe(true)
  })
})

describe('restored folder workspace hydration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('keeps runtime folder workspace tabs, files, and browsers before remote catalogs load', () => {
    const store = createTestStore()
    const folderKey = folderWorkspaceKey('remote-folder')
    const groupId = 'group-folder'
    const editorFileId = '/srv/app/src/App.tsx'
    const browserTab = makeBrowserTab({
      id: 'browser-folder',
      worktreeId: folderKey,
      url: 'https://example.com'
    })
    const viewIds = ['terminal-folder', editorFileId, 'browser-folder']
    const session = {
      ...getDefaultWorkspaceSession(),
      activeWorkspaceKey: folderKey,
      activeWorktreeId: folderKey,
      activeTabId: 'terminal-folder',
      tabsByWorktree: {
        [folderKey]: [makeTab({ id: 'terminal-folder', worktreeId: folderKey })]
      },
      openFilesByWorktree: {
        [folderKey]: [
          {
            filePath: editorFileId,
            relativePath: 'src/App.tsx',
            worktreeId: folderKey,
            language: 'typescript'
          }
        ]
      },
      activeFileIdByWorktree: { [folderKey]: editorFileId },
      browserTabsByWorktree: { [folderKey]: [browserTab] },
      browserPagesByWorkspace: {
        'browser-folder': [
          {
            id: 'browser-page-folder',
            workspaceId: 'browser-folder',
            worktreeId: folderKey,
            url: 'https://example.com',
            title: 'Example',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1
          }
        ]
      },
      activeBrowserTabIdByWorktree: { [folderKey]: 'browser-folder' },
      activeTabTypeByWorktree: { [folderKey]: 'browser' as const },
      unifiedTabs: {
        [folderKey]: [
          viewOf(folderKey, groupId, 'terminal-folder'),
          viewOf(folderKey, groupId, editorFileId, editorFileId, 'editor'),
          viewOf(folderKey, groupId, 'browser-folder', 'browser-folder', 'browser')
        ]
      },
      tabGroups: {
        [folderKey]: [
          { ...groupOf(folderKey, groupId, viewIds, 'browser-folder'), recentTabIds: viewIds }
        ]
      },
      activeGroupIdByWorktree: { [folderKey]: groupId }
    }
    const options = {
      additionalValidWorkspaceKeys: [folderKey],
      runtimeHostIdByWorkspaceSessionKey: { [folderKey]: 'runtime:env-1' as const }
    }

    store.getState().hydrateWorkspaceSession(session, options)
    store.getState().hydrateTabsSession(session, options)
    store.getState().hydrateEditorSession(session, options)
    store.getState().hydrateBrowserSession(session, options)

    const state = store.getState()
    expect(state.activeWorktreeId).toBe(folderKey)
    expect(state.activeWorkspaceKey).toBe(folderKey)
    expect(state.tabsByWorktree[folderKey]?.map((tab) => tab.id)).toEqual(['terminal-folder'])
    expect(state.unifiedTabsByWorktree[folderKey]?.map((tab) => tab.id)).toEqual([
      'terminal-folder',
      editorFileId,
      'browser-folder'
    ])
    expect(state.openFiles.map((file) => file.worktreeId)).toEqual([folderKey])
    expect(state.activeFileIdByWorktree[folderKey]).toBe(editorFileId)
    expect(state.browserTabsByWorktree[folderKey]?.map((tab) => tab.id)).toEqual(['browser-folder'])
    expect(state.browserPagesByWorkspace['browser-folder']?.[0]?.worktreeId).toBe(folderKey)
    expect(state.activeTabTypeByWorktree[folderKey]).toBe('browser')
  })

  it('clears unverified-loss markers for rows retired by scoped hydration', () => {
    const worktreeId = 'repo-a::/target'
    const retainedTab = makeTab({ id: 'tab-retained', worktreeId })
    const retiredTab = makeTab({ id: 'tab-retired', worktreeId })
    const store = createTestStore()
    store.setState({
      repos: [{ ...TEST_REPO, id: 'repo-a', connectionId: 'target-a' }],
      worktreesByRepo: {
        'repo-a': [sessionWorktree(worktreeId, { repoId: 'repo-a', path: '/target' })]
      },
      tabsByWorktree: { [worktreeId]: [retainedTab, retiredTab] },
      unverifiedPtyLossTabIds: {
        [retainedTab.id]: true,
        [retiredTab.id]: true,
        'sibling-marker': true
      }
    })

    store.getState().hydrateWorkspaceSession(
      {
        ...getDefaultWorkspaceSession(),
        activeRepoId: 'repo-a',
        activeWorktreeId: worktreeId,
        activeTabId: retainedTab.id,
        tabsByWorktree: { [worktreeId]: [retainedTab] },
        terminalLayoutsByTabId: {}
      },
      { replaceWorkspaceKeys: [worktreeId] }
    )

    expect(store.getState().unverifiedPtyLossTabIds).toEqual({
      [retainedTab.id]: true,
      'sibling-marker': true
    })
  })
})
