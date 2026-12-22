import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as AgentStatusModule from '@/lib/agent-status'
import { makePaneKey } from '../../../shared/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '../../../shared/terminal-surface-id'
import type { Tab } from '../../../shared/tab-types'
import type {
  PublishedEditorFile,
  PublishedTab
} from '../../../shared/workspace-layout/workspace-layout-published'
import { createStoreSessionMockApi } from '../store/slices/store-session-test-harness'
import { _resetServerPublishedTabsForTests } from './server-layout-frame-client-view'
import {
  CAPABLE,
  ENV,
  HOST_GROUP,
  LEAF_ID,
  NOW,
  SECOND_LEAF_ID,
  WT,
  createFakeLayoutStreams,
  createServerHarness,
  mirrorSnapshot,
  serverLayout,
  serverTerminalTab,
  sessionTabs,
  settle,
  surface,
  type TestStore
} from './server-layout-frames.test-fixture'
import { _resetLayoutOwnerPaneIntentsForTests } from './layout-owner-pane-intents'
import {
  recordWebSessionFocusIntent,
  resetWebSessionFocusIntentForTests
} from './web-session-focus-intent'
import { resetFrameDrawnServerWorkspacesForTests } from './web-session-tabs-sync/frame-drawn-server-workspaces'
import { resetMirroredTerminalHandlesForTests } from './web-session-tabs-sync/mirrored-terminal-handle-index'
import { resetWebSessionTabsSyncTestState } from './web-session-tabs-sync-test-harness'

type Subscribe = (...args: never[]) => { close: () => void }
const hoisted = vi.hoisted((): { owners: Map<string, string>; subscribe: Subscribe | null } => ({
  owners: new Map(),
  subscribe: null
}))

vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/agent-status', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentStatusModule>()
  return { ...actual, detectAgentStatusFromTitle: vi.fn().mockReturnValue(null) }
})
vi.mock('./runtime-layout-client', () => ({
  subscribeRuntimeLayout: (...args: never[]) => hoisted.subscribe!(...args)
}))
vi.mock('./web-session-tabs-sync/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string) =>
    hoisted.owners.get(key) ?? null
}))

createStoreSessionMockApi()

const streams = createFakeLayoutStreams()
hoisted.subscribe = streams.subscribe

const TAB_1 = toWebTerminalSurfaceTabId('host-tab-1')
const TAB_2 = toWebTerminalSurfaceTabId('host-tab-2')
const CLIENT_GROUP = 'client-group'
const { setServers, mirroredStore, install, uninstallAll } = createServerHarness(hoisted)

const terminalOne = serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')
const terminalTwo = serverTerminalTab('host-tab-2', SECOND_LEAF_ID, 'server-pty-2')

/** A workspace the server's frames draw, with the tabs it publishes now. */
async function drawnStore(tabs: PublishedTab[]): Promise<{
  store: TestStore
  publish: (
    tabs: PublishedTab[],
    editorFiles?: PublishedEditorFile[],
    browserPageIds?: string[]
  ) => Promise<void>
}> {
  const store = mirroredStore()
  install(store)
  setServers(store, [CAPABLE])
  const stream = streams.openTo(ENV)
  let seq = 0
  const publish = async (
    next: PublishedTab[],
    editorFiles: PublishedEditorFile[] = [],
    browserPageIds: string[] = []
  ): Promise<void> => {
    seq += 1
    streams.send(stream, {
      type: 'snapshot',
      workspaces: [
        {
          key: WT,
          layout: {
            ...serverLayout(next),
            editorFiles,
            browserTabs: browserPageIds.map((id) => ({
              id,
              sessionProfileId: null,
              pageIds: [id],
              createdAt: NOW
            }))
          }
        }
      ],
      seq,
      epoch: 'e'
    })
    await settle()
  }
  await publish(tabs)
  return { store, publish }
}

const BLANK_PAGE = {
  url: 'about:blank',
  title: '',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null
}

const serverBrowserTab = (pageId: string): PublishedTab => ({
  id: pageId,
  kind: 'browser',
  entityId: pageId,
  executionHostId: 'local',
  createdAt: NOW,
  customTitle: null,
  color: null
})

function addClientTab(store: TestStore, tab: Partial<Tab> & Pick<Tab, 'id' | 'contentType'>): void {
  const state = store.getState()
  store.setState({
    unifiedTabsByWorktree: {
      ...state.unifiedTabsByWorktree,
      [WT]: [
        ...state.unifiedTabsByWorktree[WT]!,
        {
          entityId: tab.id,
          groupId: HOST_GROUP,
          worktreeId: WT,
          label: tab.id,
          customLabel: null,
          color: null,
          sortOrder: 9,
          createdAt: NOW,
          ...tab
        }
      ]
    },
    groupsByWorktree: {
      ...state.groupsByWorktree,
      [WT]: state.groupsByWorktree[WT]!.map((group) => ({
        ...group,
        tabOrder: [...group.tabOrder, tab.id],
        activeTabId: tab.id
      }))
    }
  })
}

const shownIds = (store: TestStore): string[] =>
  (store.getState().unifiedTabsByWorktree[WT] ?? []).map((tab) => tab.id)

beforeEach(() => {
  hoisted.owners.clear()
  streams.all.length = 0
  resetWebSessionTabsSyncTestState()
  resetFrameDrawnServerWorkspacesForTests()
  resetMirroredTerminalHandlesForTests()
  resetWebSessionFocusIntentForTests()
  _resetServerPublishedTabsForTests()
  _resetLayoutOwnerPaneIntentsForTests()
})
afterEach(uninstallAll)

describe('a paired client’s own view of a workspace server frames draw', () => {
  it('keeps a tab only this client has, still showing, when the server adds one of its own', async () => {
    const { store, publish } = await drawnStore([terminalOne])
    addClientTab(store, { id: 'plugin-tab', contentType: 'plugin', entityId: 'plugin:acme/main' })

    await publish([terminalOne, terminalTwo])

    expect(shownIds(store).toSorted()).toEqual([TAB_1, TAB_2, 'plugin-tab'].toSorted())
    const [group] = store.getState().groupsByWorktree[WT]!
    expect(group!.activeTabId).toBe('plugin-tab')
    expect(store.getState().activeTabTypeByWorktree[WT]).toBe('plugin')
  })

  it('keeps the unsaved draft of a file it opened before the server took the workspace', async () => {
    const { store, publish } = await drawnStore([terminalOne])
    const filePath = '/repo/README.md'
    addClientTab(store, { id: 'editor-tab', contentType: 'editor', entityId: filePath })
    store.setState({
      openFiles: [
        {
          id: filePath,
          filePath,
          relativePath: 'README.md',
          worktreeId: WT,
          language: 'markdown',
          isDirty: true,
          mode: 'edit'
        }
      ],
      editorDrafts: { [filePath]: 'unsaved text' }
    })
    const served: PublishedTab = {
      id: 'editor-tab',
      kind: 'editor',
      entityId: filePath,
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }
    const editorFiles = [{ filePath, relativePath: 'README.md', language: 'markdown' }]

    await publish([terminalOne, served], editorFiles)
    await publish([terminalOne, served, terminalTwo], editorFiles)

    const state = store.getState()
    expect(state.openFiles.map((file) => [file.id, file.isDirty])).toEqual([[filePath, true]])
    expect(state.editorDrafts).toEqual({ [filePath]: 'unsaved text' })
    const tab = state.unifiedTabsByWorktree[WT]!.find((entry) => entry.id === 'editor-tab')
    expect(tab?.entityId).toBe(filePath)
  })

  it('drops a tab the server published once it leaves the frames', async () => {
    const plugin: PublishedTab = {
      id: 'server-plugin',
      kind: 'plugin',
      entityId: 'plugin:acme/main',
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }
    const { store, publish } = await drawnStore([terminalOne, plugin])
    expect(shownIds(store)).toContain('server-plugin')

    await publish([terminalOne])

    expect(shownIds(store)).toEqual([TAB_1])
  })

  it('adds a server terminal as one that owes no spawn here', async () => {
    const { store, publish } = await drawnStore([terminalOne])

    await publish([terminalOne, terminalTwo])

    const added = store.getState().tabsByWorktree[WT]!.find((row) => row.id === TAB_2)
    // Why: a row owing a spawn keeps a hidden worktree from being parked.
    expect(added?.pendingActivationSpawn).toBeUndefined()
    expect(added?.restoredFromSession).toBeUndefined()
  })

  it('leaves a tab in the group this client moved it to', async () => {
    const { store, publish } = await drawnStore([terminalOne, terminalTwo])
    const state = store.getState()
    const [group] = state.groupsByWorktree[WT]!
    store.setState({
      groupsByWorktree: {
        ...state.groupsByWorktree,
        [WT]: [
          { ...group!, tabOrder: [TAB_1], activeTabId: TAB_1 },
          { id: CLIENT_GROUP, worktreeId: WT, tabOrder: [TAB_2], activeTabId: TAB_2 }
        ]
      },
      layoutByWorktree: {
        ...state.layoutByWorktree,
        [WT]: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: group!.id },
          second: { type: 'leaf', groupId: CLIENT_GROUP }
        }
      }
    })

    await publish([terminalOne, { ...terminalTwo, customTitle: 'renamed on the server' }])

    expect(
      store.getState().groupsByWorktree[WT]!.map((entry) => [entry.id, entry.tabOrder])
    ).toEqual([
      [group!.id, [TAB_1]],
      [CLIENT_GROUP, [TAB_2]]
    ])
    const moved = store.getState().unifiedTabsByWorktree[WT]!.find((tab) => tab.id === TAB_2)
    expect(moved).toMatchObject({ groupId: CLIENT_GROUP, customLabel: 'renamed on the server' })
  })

  it('shows the tab this client created, whichever stream names it first', async () => {
    const { store, publish } = await drawnStore([terminalOne])
    recordWebSessionFocusIntent({ environmentId: ENV }, WT, 'host-tab-2')
    mirrorSnapshot(
      store,
      ENV,
      sessionTabs(
        [
          surface('host-tab-1', LEAF_ID, 'terminal-1'),
          surface('host-tab-2', SECOND_LEAF_ID, 'terminal-2')
        ],
        2
      )
    )
    expect(shownIds(store)).toEqual([TAB_1])

    await publish([terminalOne, terminalTwo])

    expect(store.getState().groupsByWorktree[WT]![0]!.activeTabId).toBe(TAB_2)
  })

  it('keeps this client’s tab for a page the server hosts, and names other pages the server’s', async () => {
    const { store, publish } = await drawnStore([terminalOne])
    addClientTab(store, { id: 'own-tab', contentType: 'browser', entityId: 'own-workspace' })
    store.setState({
      browserTabsByWorktree: {
        [WT]: [
          {
            ...BLANK_PAGE,
            id: 'own-workspace',
            worktreeId: WT,
            activePageId: 'own-page',
            pageIds: ['own-page'],
            createdAt: NOW
          }
        ]
      },
      browserPagesByWorkspace: {
        'own-workspace': [
          {
            ...BLANK_PAGE,
            id: 'own-page',
            workspaceId: 'own-workspace',
            worktreeId: WT,
            createdAt: NOW
          }
        ]
      },
      remoteBrowserPageHandlesByPageId: {
        'own-page': { environmentId: ENV, remotePageId: 'own-page', staged: true }
      }
    })

    await publish(
      [terminalOne, serverBrowserTab('own-page'), serverBrowserTab('other-page')],
      [],
      ['own-page', 'other-page']
    )

    const state = store.getState()
    expect(shownIds(store).toSorted()).toEqual([TAB_1, 'other-page', 'own-tab'].toSorted())
    expect(state.browserPagesByWorkspace['own-page']).toBeUndefined()
    expect(state.browserPagesByWorkspace['other-page']).toMatchObject([
      { id: 'other-page', browserRuntimeEnvironmentId: ENV, remoteBrowserPageId: 'other-page' }
    ])
  })

  it('counts the shown tab as visited, so closing a newer one returns to it', async () => {
    const { store, publish } = await drawnStore([terminalOne, terminalTwo])
    await publish([terminalOne, { ...terminalTwo, customTitle: 'renamed' }])

    const [group] = store.getState().groupsByWorktree[WT]!
    expect(group!.recentTabIds?.at(-1)).toBe(group!.activeTabId)
  })

  it('names a server’s composer dock by this client’s tab id', async () => {
    const { store } = await drawnStore([
      {
        ...terminalOne,
        terminalDockByPaneKey: {
          [makePaneKey('host-tab-1', LEAF_ID)]: { docked: true, gutterRows: 6 }
        }
      }
    ])
    expect(store.getState().unifiedTabsByWorktree[WT]![0]!.terminalDockByPaneKey).toEqual({
      [makePaneKey(TAB_1, LEAF_ID)]: { docked: true, gutterRows: 6 }
    })
  })
})
