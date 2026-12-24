import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerRendererShutdownCheckpointHandler } from '../../../src/main/ipc/renderer-shutdown-checkpoint'
import type { Store } from '../../../src/main/persistence/loading-store/store'
import { buildProfileStateCutoverFixture } from '../../../src/main/persistence/profile-state-cutover-fixture'
import { openTopologyStore } from '../../../src/main/persistence/terminal-topology/terminal-topology-profile-fixture'
import { deriveShutdownReconnectFacts } from '../../../src/main/runtime/terminal/recovery/shutdown-reconnect-facts'
import type { SleepingAgentSessionRecord } from '../../../src/shared/agent-session-resume'
import { getDefaultWorkspaceSession } from '../../../src/shared/constants'
import { toAppSshPtyId } from '../../../src/shared/ssh-pty-id'
import { loadWorkspaceLayout } from '../../../src/shared/workspace-layout/workspace-layout-load'
import type { LayoutCommand } from '../../../src/shared/workspace-layout/workspace-layout-command-types'
import { nameBasedLoadContext } from '../../../src/shared/workspace-layout/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../src/shared/workspace-layout/workspace-layout-save'
import type { parseWorkspaceSession } from '../../../src/shared/workspace-session-schema'
import type { WorkspaceSessionState } from '../../../src/shared/workspace-session-state-types'
import type { buildWorkspaceSessionPayload } from '../../../src/renderer/src/lib/workspace-session'
import type { buildWorkspaceSessionHostSnapshots } from '../../../src/renderer/src/lib/workspace-session-host-persistence'
import type { createTestStore } from '../../../src/renderer/src/store/slices/store-test-helpers'
import type { makeWorktree } from '../../../src/renderer/src/store/slices/worktrees-slice-test-fixtures'
import {
  importReleaseCheckoutModule,
  materializeReleaseCheckout,
  type ReleaseCheckout
} from './release-checkout'
import { quirkyFixture } from './release-fixture-refs'
import { sessionSurvivalItems, type SessionPartitions } from './workspace-session-survival-items'

const ipc = vi.hoisted(() => ({
  on: new Map<string, (event: { returnValue?: unknown }, args: unknown) => void>(),
  handle: new Map<string, () => Promise<unknown>>()
}))
vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: (event: { returnValue?: unknown }, args: unknown) => void) =>
      ipc.on.set(channel, listener),
    handle: (channel: string, listener: () => Promise<unknown>) => ipc.handle.set(channel, listener)
  }
}))
vi.mock('../../../src/main/ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: () => ({ hosts: [] }),
  sshConfigHostsToTargets: () => []
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))

const OLD_REF = quirkyFixture.windowOwnedLayout
const TIMEOUT_MS = 300_000

const LOCAL = 'local'
const SSH = 'ssh:build-host'
const HOSTS = [LOCAL, SSH] as const
const GIT = 'repo-local::/fixture/local'
const FOLDER = 'folder:folder-1'
const REMOTE = 'repo-remote::/fixture/remote'
const leaf = (n: number): string => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`
const SSH_PTY = toAppSshPtyId('build-host', 'relay-1')
// The window holds neither record: only main writes them, so its payload is compared without them.
const MAIN_ONLY_ITEM = /: (?:closed tab record|incarnation of pane) /

type CheckpointRegistration = typeof registerRendererShutdownCheckpointHandler

function sleepingRecord(
  tabId: string,
  leafId: string,
  origin: 'live' | 'quit'
): SleepingAgentSessionRecord {
  const now = Date.now()
  return {
    paneKey: `${tabId}:${leafId}`,
    tabId,
    worktreeId: GIT,
    agent: 'claude',
    providerSession: { key: 'session_id', id: `session-${tabId}` },
    prompt: `resume ${tabId}`,
    state: 'working',
    capturedAt: now,
    updatedAt: now,
    origin
  }
}

function profile(): string {
  const state = buildProfileStateCutoverFixture()
  return JSON.stringify({
    ...state,
    workspaceSession: getDefaultWorkspaceSession(),
    workspaceSessionsByHostId: {},
    projectGroups: [
      {
        id: 'group-1',
        name: 'Folders',
        parentPath: '/fixture',
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    folderWorkspaces: [
      {
        id: 'folder-1',
        projectGroupId: 'group-1',
        name: 'Folder',
        folderPath: '/fixture/folder',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1
      }
    ]
  })
}

async function apply(store: Store, command: LayoutCommand, host: string = LOCAL): Promise<void> {
  const result = await store.applyLayoutCommand(command, [host])
  expect(result, command.type).toMatchObject({ ok: true })
}

function firstGroupId(store: Store): string {
  const id = store.getWorkspaceSession().tabGroups?.[GIT]?.[0]?.id
  if (!id) {
    throw new Error('the first terminal made no tab group')
  }
  return id
}

async function buildLayout(store: Store): Promise<{ left: string; right: string }> {
  const on = { workspace: GIT }
  const terminal = (tabId: string, n: number): LayoutCommand => ({
    ...on,
    type: 'createTerminalTab',
    tabId,
    leafId: leaf(n),
    createdAt: n
  })
  await apply(store, terminal('tab-shell', 1))
  await apply(store, terminal('tab-build', 2))
  await apply(store, terminal('tab-logs', 3))
  await apply(store, {
    ...on,
    type: 'splitPane',
    tabId: 'tab-shell',
    leafId: leaf(1),
    direction: 'vertical',
    ratio: 0.3,
    newLeafId: leaf(4)
  })
  await apply(store, {
    ...on,
    type: 'splitPane',
    tabId: 'tab-shell',
    leafId: leaf(4),
    direction: 'horizontal',
    ratio: 0.7,
    newLeafId: leaf(5)
  })
  await apply(store, {
    ...on,
    type: 'renameTab',
    tabId: 'tab-build',
    kind: 'custom',
    title: 'Build'
  })
  await apply(store, {
    ...on,
    type: 'setTabProps',
    tabId: 'tab-shell',
    isPinned: true,
    terminalDock: { paneKey: `tab-shell:${leaf(1)}`, docked: true, gutterRows: 7 }
  })
  const left = firstGroupId(store)
  await apply(store, {
    ...on,
    type: 'splitGroup',
    tabId: 'tab-logs',
    besideGroupId: left,
    direction: 'right'
  })
  const right = store.getWorkspaceSession().tabGroups?.[GIT]?.find((group) => group.id !== left)?.id
  if (!right) {
    throw new Error('splitting made no second tab group')
  }
  const editor = (tabId: string, name: string, createdAt: number) => ({
    ...on,
    type: 'openEditorTab' as const,
    tabId,
    fileId: `/fixture/local/${name}`,
    contentType: 'editor' as const,
    groupId: left,
    createdAt,
    file: { filePath: `/fixture/local/${name}`, relativePath: name, language: 'markdown' }
  })
  await apply(store, editor('tab-readme', 'README.md', 6))
  await apply(store, editor('tab-untitled', 'untitled.md', 7))
  await apply(store, { ...editor('tab-preview', 'NOTES.md', 8), preview: true })
  await apply(store, {
    ...on,
    type: 'openBrowserTab',
    tabId: 'tab-docs',
    browserTabId: 'browser-docs',
    pageId: 'page-docs',
    groupId: left,
    createdAt: 9,
    browserCreatedAt: 9
  })
  await apply(store, {
    ...on,
    type: 'openPluginTab',
    tabId: 'tab-plugin',
    panelKey: 'plugin:acme.hub/main',
    groupId: right,
    createdAt: 10
  })
  await apply(store, {
    ...on,
    type: 'openSimulatorTab',
    tabId: 'tab-simulator',
    groupId: right,
    createdAt: 11
  })
  await apply(store, {
    ...on,
    type: 'openAgentSessionTab',
    tabId: 'tab-chat',
    sessionId: 'chat-session-1',
    agent: 'claude',
    groupId: right,
    createdAt: 12
  })
  await apply(store, { ...on, type: 'moveTab', tabId: 'tab-readme', toGroupId: left, index: 1 })
  await apply(store, { ...on, type: 'moveTab', tabId: 'tab-chat', toGroupId: right, index: 0 })
  const groupLayout = store.getWorkspaceSession().tabGroupLayouts?.[GIT]
  if (groupLayout?.type !== 'split') {
    throw new Error('the two groups have no split layout')
  }
  await apply(store, {
    ...on,
    type: 'setGroupRatios',
    groupLayout: { ...groupLayout, ratio: 0.65 }
  })
  await apply(store, terminal('tab-scratch', 6))
  await apply(store, {
    ...on,
    type: 'closeTabs',
    tabIds: ['tab-scratch'],
    force: true,
    recordClose: 'user'
  })
  await apply(store, {
    ...on,
    type: 'sleep',
    paneKeys: [`tab-build:${leaf(2)}`],
    records: [sleepingRecord('tab-build', leaf(2), 'live')],
    recordOnly: true
  })

  await apply(store, {
    workspace: FOLDER,
    type: 'createTerminalTab',
    tabId: 'tab-folder',
    leafId: leaf(7),
    createdAt: 13
  })
  await apply(store, {
    workspace: FOLDER,
    type: 'openEditorTab',
    tabId: 'tab-folder-notes',
    fileId: '/fixture/folder/notes.md',
    contentType: 'editor',
    createdAt: 14,
    file: { filePath: '/fixture/folder/notes.md', relativePath: 'notes.md', language: 'markdown' }
  })
  await apply(
    store,
    { workspace: REMOTE, type: 'createTerminalTab', tabId: 'tab-ssh', leafId: leaf(8) },
    SSH
  )

  const bind = async (
    worktreeId: string,
    tabId: string,
    n: number,
    ptyId = `pty-${n}`,
    host: string = LOCAL
  ): Promise<void> => {
    const binding = { worktreeId, tabId, leafId: leaf(n), ptyId, incarnationId: `inc-${n}` }
    expect(await store.persistPtyBinding(binding, host), `binding of ${tabId}`).toBe(true)
  }
  await bind(GIT, 'tab-shell', 1)
  await bind(GIT, 'tab-shell', 4)
  await bind(GIT, 'tab-shell', 5)
  await bind(GIT, 'tab-build', 2)
  await bind(GIT, 'tab-logs', 3)
  await bind(FOLDER, 'tab-folder', 7)
  await bind(REMOTE, 'tab-ssh', 8, SSH_PTY, SSH)
  return { left, right }
}

/** What the window owns in its save: selection, drafts, untitled flags and the page its browser tab shows. */
function windowView(
  host: string,
  stored: WorkspaceSessionState,
  groups: { left: string; right: string }
): WorkspaceSessionState {
  // a window always records the group it shows in each workspace it has open
  const shownGroups = Object.fromEntries(
    Object.entries(stored.tabGroups ?? {}).flatMap(([workspace, [first]]) =>
      first ? [[workspace, first.id]] : []
    )
  )
  if (host !== LOCAL) {
    return { ...stored, activeGroupIdByWorktree: shownGroups }
  }
  const page = {
    id: 'page-docs',
    workspaceId: 'browser-docs',
    worktreeId: GIT,
    url: 'https://example.com/docs',
    title: 'Docs',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 9
  }
  return {
    ...stored,
    activeRepoId: 'repo-local',
    activeWorktreeId: GIT,
    activeTabId: 'tab-shell',
    activeTabIdByWorktree: { [GIT]: 'tab-shell', [FOLDER]: 'tab-folder' },
    activeTabTypeByWorktree: { [GIT]: 'terminal', [FOLDER]: 'terminal' },
    activeFileIdByWorktree: {
      [GIT]: '/fixture/local/README.md',
      [FOLDER]: '/fixture/folder/notes.md'
    },
    activeGroupIdByWorktree: { ...shownGroups, [GIT]: groups.right },
    tabGroups: {
      ...stored.tabGroups,
      [GIT]: (stored.tabGroups?.[GIT] ?? []).map((group) => ({
        ...group,
        activeTabId: group.id === groups.left ? 'tab-shell' : 'tab-logs'
      }))
    },
    openFilesByWorktree: {
      ...stored.openFilesByWorktree,
      [GIT]: (stored.openFilesByWorktree?.[GIT] ?? []).map((file) =>
        file.relativePath === 'untitled.md'
          ? { ...file, isUntitled: true, dirtyDraftContent: 'unsaved note' }
          : file
      )
    },
    browserPagesByWorkspace: { 'browser-docs': [page] },
    browserTabsByWorktree: {
      [GIT]: (stored.browserTabsByWorktree?.[GIT] ?? []).map((tab) => ({
        ...tab,
        activePageId: page.id,
        url: page.url,
        title: page.title
      }))
    }
  }
}

/** A window's quit: every partition staged through main's shutdown handler and made durable. */
async function quit(
  register: CheckpointRegistration,
  store: Parameters<CheckpointRegistration>[0],
  sessions: { state: WorkspaceSessionState; hostId?: string }[],
  ...capture: [Parameters<CheckpointRegistration>[1]?, Parameters<CheckpointRegistration>[2]?]
): Promise<void> {
  register(store, ...capture)
  const event: { returnValue?: unknown } = {}
  ipc.on.get('app:stage-before-unload-sync')?.(event, { sessions, ui: {} })
  expect(event.returnValue).toEqual({ ok: true })
  expect(await ipc.handle.get('app:await-before-unload-checkpoint')?.()).toEqual({ ok: true })
}

async function close(store: Store): Promise<void> {
  await store.flushPendingOrThrowAsync()
  await store.freezeWritesAsync()
}

function partitionsOf(store: Pick<Store, 'getWorkspaceSession'>): SessionPartitions {
  return Object.fromEntries(HOSTS.map((host) => [host, store.getWorkspaceSession(host)]))
}

function expectSurvived(
  stage: string,
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  compared: (name: string) => boolean = () => true
): void {
  const names = new Set([...Object.keys(expected), ...Object.keys(actual)])
  for (const name of [...names].filter(compared)) {
    expect.soft(actual[name], `${stage} lost or changed "${name}"`).toEqual(expected[name])
  }
}

async function releaseExport<T>(checkout: ReleaseCheckout, path: string, name: string): Promise<T> {
  const exported = (await importReleaseCheckoutModule(checkout, path))[name]
  if (typeof exported !== 'function') {
    throw new Error(`${checkout.ref} exports no ${name} from ${path}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pinned build's export of this name; a changed signature fails the test.
  return exported as T
}

async function loadOldBuild(checkout: ReleaseCheckout) {
  // The checkout has no resources/ directory, so the bundled pet images cannot resolve.
  vi.doMock(`${checkout.root}/src/renderer/src/components/pet/pet-models.ts`, () => ({
    DEFAULT_PET_ID: 'claude-the-mage',
    isBundledPetId: () => false
  }))
  vi.doMock(`${checkout.root}/src/main/ssh/config/ssh-config-parser.ts`, () => ({
    loadUserSshConfig: () => ({ hosts: [] }),
    sshConfigHostsToTargets: () => []
  }))
  const store = 'src/renderer/src/store/slices'
  const installWindowApi = await releaseExport<() => unknown>(
    checkout,
    `${store}/store-session-test-harness.ts`,
    'createStoreSessionMockApi'
  )
  installWindowApi()
  return {
    parse: await releaseExport<typeof parseWorkspaceSession>(
      checkout,
      'src/shared/workspace-session-schema.ts',
      'parseWorkspaceSession'
    ),
    openStore: await releaseExport<typeof openTopologyStore>(
      checkout,
      'src/main/persistence/terminal-topology/terminal-topology-profile-fixture.ts',
      'openTopologyStore'
    ),
    registerCheckpoint: await releaseExport<CheckpointRegistration>(
      checkout,
      'src/main/ipc/renderer-shutdown-checkpoint.ts',
      'registerRendererShutdownCheckpointHandler'
    ),
    createWindowStore: await releaseExport<typeof createTestStore>(
      checkout,
      `${store}/store-test-helpers.ts`,
      'createTestStore'
    ),
    makeWorktree: await releaseExport<typeof makeWorktree>(
      checkout,
      `${store}/store-test-helpers.ts`,
      'makeWorktree'
    ),
    bootWindow: await releaseExport<
      (
        windowStore: ReturnType<typeof createTestStore>,
        partitions: { hostId: string; session: WorkspaceSessionState }[]
      ) => Promise<unknown>
    >(
      checkout,
      'src/renderer/src/app-shell/startup-window-view.test-fixture.ts',
      'bootWindowFromPartitions'
    ),
    buildPayload: await releaseExport<typeof buildWorkspaceSessionPayload>(
      checkout,
      'src/renderer/src/lib/workspace-session.ts',
      'buildWorkspaceSessionPayload'
    ),
    splitByHost: await releaseExport<typeof buildWorkspaceSessionHostSnapshots>(
      checkout,
      'src/renderer/src/lib/workspace-session-host-persistence.ts',
      'buildWorkspaceSessionHostSnapshots'
    )
  }
}

type OldBuild = Awaited<ReturnType<typeof loadOldBuild>>

/** The old window starting on the stored partitions, then the save it would make on quit. */
async function oldWindowSave(old: OldBuild, partitions: SessionPartitions) {
  const windowStore = old.createWindowStore()
  const folders: Pick<
    ReturnType<typeof windowStore.getState>,
    'folderWorkspaces' | 'projectGroups'
  > = JSON.parse(profile())
  const worktree = (id: string, repoId: string) =>
    old.makeWorktree({ id, repoId, path: id.slice(repoId.length + 2) })
  windowStore.setState({
    folderWorkspaces: folders.folderWorkspaces,
    projectGroups: folders.projectGroups,
    worktreesByRepo: {
      'repo-local': [worktree(GIT, 'repo-local')],
      'repo-remote': [worktree(REMOTE, 'repo-remote')]
    },
    sshConnectionStates: new Map([
      [
        'build-host',
        { targetId: 'build-host', status: 'connected', error: null, reconnectAttempt: 0 }
      ]
    ])
  })
  await old.bootWindow(
    windowStore,
    Object.entries(partitions).map(([hostId, session]) => ({
      hostId,
      session: structuredClone(session)
    }))
  )
  windowStore.getState().captureAllSleepingAgentSessions('quit')
  const state = windowStore.getState()
  return old.splitByHost(old.buildPayload(state), state)
}

describe(`a session this build saved, opened and saved again by ${OLD_REF.slice(0, 10)}`, () => {
  let directory: string
  let old: OldBuild
  let written: SessionPartitions
  let expected: Record<string, unknown>
  let groups: { left: string; right: string }
  let prepared: Promise<void> | undefined

  const prepare = async (): Promise<void> => {
    directory = mkdtempSync(join(tmpdir(), 'quirky-session-owner-downgrade-'))
    const store = await openTopologyStore(directory, profile())
    groups = await buildLayout(store)
    await quit(
      registerRendererShutdownCheckpointHandler,
      store,
      HOSTS.map((hostId) => ({
        hostId,
        state: windowView(hostId, store.getWorkspaceSession(hostId), groups)
      })),
      (session) =>
        session.tabsByWorktree[GIT]?.some((tab) => tab.id === 'tab-logs')
          ? [sleepingRecord('tab-logs', leaf(3), 'quit')]
          : [],
      (session, partition) =>
        deriveShutdownReconnectFacts(session, {
          isLiveLocalPty: (ptyId) => ptyId.startsWith('pty-'),
          isKnownExited: () => false,
          sshStatusByTargetId: new Map([['build-host', 'connected']]),
          otherPartitions: () =>
            HOSTS.filter((host) => host !== partition).map((host) =>
              store.getWorkspaceSession(host)
            )
        })
    )
    written = structuredClone(partitionsOf(store))
    expected = sessionSurvivalItems(written)
    await close(store)
    old = await loadOldBuild(await materializeReleaseCheckout(OLD_REF))
  }

  // the shared setup installs the host ports a Store needs before each test, not before all
  beforeEach(() => (prepared ??= prepare()), TIMEOUT_MS)

  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  // Guards the comparisons below: an item missing here would survive every one of them.
  it('holds every item the downgrade is judged on', () => {
    const git = `${LOCAL} ${GIT}`
    expect(expected).toMatchObject({
      [`${git}: tab order of group ${groups.left}`]: [
        'tab-shell',
        'tab-readme',
        'tab-build',
        'tab-untitled',
        'tab-preview',
        'tab-docs'
      ],
      [`${git}: tab order of group ${groups.right}`]: [
        'tab-chat',
        'tab-logs',
        'tab-plugin',
        'tab-simulator'
      ],
      [`${git}: group layout`]: { type: 'split', ratio: 0.65 },
      [`${git}: panes and ratios of terminal tab-shell`]: {
        ratio: 0.3,
        second: { ratio: 0.7 }
      },
      [`${git}: bindings of terminal tab-shell`]: {
        [leaf(1)]: 'pty-1',
        [leaf(4)]: 'pty-4',
        [leaf(5)]: 'pty-5'
      },
      [`${git}: custom title of terminal tab-build`]: 'Build',
      [`${git}: tab tab-shell`]: {
        isPinned: true,
        terminalDock: { [`tab-shell:${leaf(1)}`]: { docked: true, gutterRows: 7 } }
      },
      [`${git}: tab tab-preview`]: { isPreview: true },
      [`${git}: editor file /fixture/local/untitled.md`]: {
        isUntitled: true,
        draft: 'unsaved note'
      },
      [`${git}: browser tab browser-docs`]: { url: 'https://example.com/docs' },
      [`${LOCAL} ${FOLDER}: terminal order`]: ['tab-folder'],
      [`${LOCAL} ${FOLDER}: active group`]: expect.any(String),
      [`${LOCAL} ${FOLDER}: active file`]: '/fixture/folder/notes.md',
      [`${SSH} ${REMOTE}: active group`]: expect.any(String),
      [`${SSH} ${REMOTE}: bindings of terminal tab-ssh`]: { [leaf(8)]: SSH_PTY },
      [`${LOCAL}: closed tab record tab-scratch`]: { worktreeId: GIT },
      [`${LOCAL}: sleeping agent tab-build:${leaf(2)}`]: { origin: 'live' },
      [`${LOCAL}: sleeping agent tab-logs:${leaf(3)}`]: { origin: 'quit' },
      [`${LOCAL}: incarnation of pane tab-shell:${leaf(1)}`]: 'inc-1',
      [`${SSH}: relay sessions to reattach`]: { 'tab-ssh': SSH_PTY },
      'SSH targets to reconnect': ['build-host']
    })
    expect(expected[`${LOCAL}: workspaces to reconnect`]).toEqual([FOLDER, GIT].sort())
  })

  it('passes the old session parser whole', () => {
    const parsed = Object.fromEntries(
      HOSTS.map((host) => {
        const result = old.parse(written[host])
        if (!result.ok) {
          throw new Error(`the old parser rejected ${host}: ${result.error}`)
        }
        return [host, result.value]
      })
    )
    expectSurvived('the old parser', expected, sessionSurvivalItems(parsed))
  })

  it(
    'is loaded whole by the old Store and shown whole by the old window',
    async () => {
      const store = await old.openStore(directory)
      const loaded = structuredClone(partitionsOf(store))
      await close(store)
      expectSurvived('the old Store', expected, sessionSurvivalItems(loaded))

      const snapshots = await oldWindowSave(old, loaded)
      const shown = Object.fromEntries(
        snapshots.map(({ hostId, state }) => [hostId ?? LOCAL, state])
      )
      expectSurvived(
        'the old window',
        expected,
        sessionSurvivalItems(shown),
        (name) => !MAIN_ONLY_ITEM.test(name)
      )
    },
    TIMEOUT_MS
  )

  it(
    'comes back whole after the old build saves it and this build reads it again',
    async () => {
      const oldStore = await old.openStore(directory)
      const snapshots = await oldWindowSave(old, partitionsOf(oldStore))
      await quit(old.registerCheckpoint, oldStore, snapshots)
      await close(oldStore)

      const store = await openTopologyStore(directory)
      const stored = structuredClone(partitionsOf(store))
      await close(store)
      expectSurvived('this Store after the old save', expected, sessionSurvivalItems(stored))

      const relaid = Object.fromEntries(
        HOSTS.map((host) => [
          host,
          saveWorkspaceLayout(loadWorkspaceLayout(host, stored[host], nameBasedLoadContext()))
        ])
      )
      expectSurvived('this Loader after the old save', expected, sessionSurvivalItems(relaid))
    },
    TIMEOUT_MS
  )
})
