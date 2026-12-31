import { beforeEach, expect, it, vi } from 'vitest'
import type * as BrowserFocusModule from '@/components/browser-pane/host-guest/browser-focus'
import { createStoreCascadesMockApi } from '@/store/slices/store-cascades-test-harness'
import { makeWorktree } from '@/store/slices/store-test-helpers'
import { TEST_REPO as BASE_REPO } from '@/store/slices/worktrees-slice-test-fixtures'
import { getDefaultSettings, QUIRKY_BROWSER_PARTITION } from '../../../shared/constants'
import type { BrowserSessionProfile } from '../../../shared/browser-workspace-types'
import type { Repo } from '../../../shared/repo-types'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'
import { getWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import {
  createBrowserLinkTestStore,
  WORKSPACE,
  type BrowserLinkTestStore
} from './browser-link-open.test-fixture'
import { openProjectRepository, ProjectWorkspaceUnavailableError } from './open-project-repository'
import { beginLinkOpenRequest } from './link-open-request'

const mocks = vi.hoisted(() => ({ getState: vi.fn(), subscribe: vi.fn(), createRemote: vi.fn() }))
vi.mock('@/store', () => ({
  useAppStore: { getState: mocks.getState, subscribe: mocks.subscribe }
}))
vi.mock('@/runtime/web-runtime-browser-creation', () => ({
  createWebRuntimeSessionBrowserTab: mocks.createRemote
}))
vi.mock('@/components/browser-pane/host-guest/browser-focus', async (importOriginal) => ({
  ...(await importOriginal<typeof BrowserFocusModule>()),
  requestBrowserFocus: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }))
const prepareSshWorkspacePartition = vi.fn()
const sessionEnsureManagedProfile = vi.fn()
const openExternal = vi.fn()
Object.assign(createStoreCascadesMockApi(), {
  browser: {
    prepareSshWorkspacePartition,
    sessionEnsureManagedProfile,
    notifyActiveTabChanged: vi.fn().mockResolvedValue(undefined)
  },
  shell: { openExternal }
})

const HOMEPAGE = 'https://github.com/team/repo'
const TEST_REPO: Repo = {
  ...BASE_REPO,
  repositoryHomepages: [{ remoteName: 'origin', provider: 'github', url: HOMEPAGE }]
}
const main = makeWorktree({
  id: 'repo1::/repo1',
  repoId: TEST_REPO.id,
  hostId: 'local',
  isMainWorktree: true
})
const recent = makeWorktree({ id: WORKSPACE, repoId: TEST_REPO.id, hostId: 'local' })
const archived = makeWorktree({
  id: 'repo1::/archived',
  repoId: TEST_REPO.id,
  hostId: 'local',
  isArchived: true
})
const unrelated = makeWorktree({ id: 'other::/main', repoId: 'other', hostId: 'local' })
let store: BrowserLinkTestStore

beforeEach(() => {
  store = createBrowserLinkTestStore()
  store.setState({
    repos: [TEST_REPO],
    worktreesByRepo: { repo1: [main, recent, archived], other: [unrelated] }
  })
  mocks.getState.mockImplementation(store.getState)
  mocks.subscribe.mockImplementation(store.subscribe)
  mocks.createRemote.mockReset().mockResolvedValue(false)
  prepareSshWorkspacePartition.mockReset()
  sessionEnsureManagedProfile.mockReset()
  openExternal.mockClear()
})

it('chooses the active checkout even when a sibling was visited more recently', async () => {
  store.setState({ lastVisitedAtByWorktreeId: { [getWorktreeHostIdentity(main)]: 10 } })
  await openProjectRepository(TEST_REPO, HOMEPAGE)
  expect(store.getState().browserTabsByWorktree[recent.id]?.[0]?.url).toBe(HOMEPAGE)
  expect(store.getState().browserTabsByWorktree[main.id]).toBeUndefined()
})

it('chooses the last visit on this host, not archived rows, unrelated rows or a twin’s visit', async () => {
  const twin = { ...main, hostId: 'runtime:other' as const }
  store.setState({
    activeWorktreeId: unrelated.id,
    worktreesByRepo: { repo1: [main, twin, recent, archived], other: [unrelated] },
    lastVisitedAtByWorktreeId: {
      [main.id]: 99,
      [getWorktreeHostIdentity(twin)]: 99,
      [getWorktreeHostIdentity(recent)]: 10,
      [archived.id]: 100,
      [unrelated.id]: 110
    }
  })
  await openProjectRepository(TEST_REPO, HOMEPAGE)
  expect(store.getState().activeWorktreeId).toBe(recent.id)
  expect(store.getState().browserTabsByWorktree[main.id]).toBeUndefined()
})

it('falls back to main when only a same-ID active twin exists on another host', async () => {
  const twin = { ...recent, hostId: 'runtime:other' as const }
  store.setState({
    activeWorkspaceExecutionHostId: twin.hostId,
    worktreesByRepo: { repo1: [main, recent, twin] }
  })
  await openProjectRepository(TEST_REPO, HOMEPAGE)
  expect(store.getState().activeWorktreeId).toBe(main.id)
  expect(store.getState().browserTabsByWorktree[recent.id]).toBeUndefined()
})

it('reuses only the homepage in another live group and leaves the issue page intact', async () => {
  const issueUrl = `${HOMEPAGE}/issues/42`
  const issue = store.getState().createBrowserTab(WORKSPACE, issueUrl, {
    targetGroupId: 'c',
    executionHostId: 'local',
    browserRuntimeEnvironmentId: null,
    activate: true
  })
  const homepage = store
    .getState()
    .createBrowserTab(WORKSPACE, 'https://GITHUB.com:443/team/repo', {
      targetGroupId: 'b',
      executionHostId: 'local',
      browserRuntimeEnvironmentId: null,
      activate: false
    })
  await openProjectRepository(TEST_REPO, HOMEPAGE)
  const state = store.getState()
  expect(state.activeBrowserTabId).toBe(homepage.id)
  expect(state.activeGroupIdByWorktree[WORKSPACE]).toBe('b')
  expect(state.browserTabsByWorktree[WORKSPACE]?.map((tab) => tab.id)).toEqual([
    issue.id,
    homepage.id
  ])
  expect(state.browserPagesByWorkspace[issue.id]?.[0]?.url).toBe(issueUrl)
})

it('opens a new homepage rather than reusing an issue, other login, or twin’s page', async () => {
  const twin = { ...recent, hostId: 'runtime:other' as const }
  store.setState({ worktreesByRepo: { repo1: [recent, twin] } })
  for (const options of [
    { url: `${HOMEPAGE}/issues/42`, executionHostId: 'local' as const },
    { url: HOMEPAGE, executionHostId: 'local' as const, sessionProfileId: 'other-profile' },
    { url: HOMEPAGE, executionHostId: twin.hostId }
  ]) {
    store.getState().createBrowserTab(WORKSPACE, options.url, {
      ...options,
      targetGroupId: 'b',
      browserRuntimeEnvironmentId: null,
      activate: false
    })
  }
  await openProjectRepository(TEST_REPO, HOMEPAGE)
  const state = store.getState()
  expect(state.browserTabsByWorktree[WORKSPACE]).toHaveLength(4)
  expect(state.browserTabsByWorktree[WORKSPACE]?.[3]).toMatchObject({
    url: HOMEPAGE,
    id: state.activeBrowserTabId
  })
  expect(state.activeWorkspaceExecutionHostId).toBe('local')
})

it('targets the clicked server even when its local twin is selected, without selecting it on failure', async () => {
  const remote = { ...TEST_REPO, executionHostId: 'runtime:server' as const }
  store.setState({
    repos: [TEST_REPO, remote],
    worktreesByRepo: {
      repo1: [recent, { ...recent, hostId: remote.executionHostId, isMainWorktree: true }]
    },
    runtimeStatusByEnvironmentId: new Map([
      [
        'server',
        {
          checkedAt: 1,
          status: {
            runtimeId: 'server',
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            capabilities: [BROWSER_SCREENCAST_RUNTIME_CAPABILITY]
          }
        }
      ]
    ])
  })
  await expect(openProjectRepository(remote, HOMEPAGE)).rejects.toThrow(
    'Workspace browser unavailable'
  )
  expect(mocks.createRemote).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: 'server',
      worktreeId: WORKSPACE,
      focusOnCreate: false,
      selectWorktree: false
    })
  )
  expect(store.getState().activeWorkspaceExecutionHostId).toBe('local')
  expect(store.getState().browserTabsByWorktree[WORKSPACE]).toBeUndefined()
})

it('rejects a stale project row instead of navigating a live same-ID copy', async () => {
  const remote = { ...TEST_REPO, executionHostId: 'runtime:removed' as const }
  await expect(openProjectRepository(remote, HOMEPAGE)).rejects.toBeInstanceOf(
    ProjectWorkspaceUnavailableError
  )
  expect(store.getState().browserTabsByWorktree[WORKSPACE]).toBeUndefined()
})

it('rejects a non-homepage even if it is present in corrupted host metadata', async () => {
  const url = `${HOMEPAGE}/issues/42`
  store.setState({
    repos: [
      { ...TEST_REPO, repositoryHomepages: [{ remoteName: 'origin', provider: 'github', url }] }
    ]
  })
  await expect(openProjectRepository(TEST_REPO, url)).rejects.toThrow(
    'Workspace browser unavailable'
  )
  expect(store.getState().browserTabsByWorktree[WORKSPACE]).toBeUndefined()
})

it('rejects a URL no longer listed on the live project, even if passed with a stale row', async () => {
  store.setState({ repos: [{ ...TEST_REPO, repositoryHomepages: [] }] })
  await expect(openProjectRepository(TEST_REPO, HOMEPAGE)).rejects.toThrow(
    'Workspace browser unavailable'
  )
  expect(store.getState().browserTabsByWorktree[WORKSPACE]).toBeUndefined()
})

it.each(['removed homepage', 'replaced homepage', 'changed profile'] as const)(
  'does not create or reveal an SSH page after preflight with a %s',
  async (change) => {
    const ssh = { ...TEST_REPO, executionHostId: 'ssh:checkout' as const }
    store.setState({
      repos: [ssh],
      activeWorktreeId: unrelated.id,
      worktreesByRepo: { repo1: [{ ...main, hostId: ssh.executionHostId }], other: [unrelated] }
    })
    const preparation = Promise.withResolvers<{ partition: string }>()
    prepareSshWorkspacePartition.mockReturnValue(preparation.promise)
    const opening = openProjectRepository(ssh, HOMEPAGE)
    expect(prepareSshWorkspacePartition).toHaveBeenCalledOnce()
    if (change === 'changed profile') {
      store.setState({
        settings: {
          ...getDefaultSettings('/home/test'),
          browserDefaultProfileIdByHostId: { local: 'new-profile' }
        }
      })
    } else {
      store.setState({
        repos: [
          {
            ...ssh,
            repositoryHomepages:
              change === 'removed homepage'
                ? []
                : [{ remoteName: 'origin', provider: 'github', url: `${HOMEPAGE}-other` }]
          }
        ]
      })
    }
    preparation.resolve({ partition: 'persist:ssh' })
    await expect(opening).rejects.toThrow('Workspace browser unavailable')
    expect(store.getState().activeWorktreeId).toBe(unrelated.id)
    expect(store.getState().browserTabsByWorktree[main.id]).toBeUndefined()
  }
)

it('leaves the current workspace visible when the destination SSH browser cannot prepare', async () => {
  const ssh = { ...TEST_REPO, executionHostId: 'ssh:checkout' as const }
  store.setState({
    repos: [ssh],
    activeWorktreeId: unrelated.id,
    worktreesByRepo: { repo1: [{ ...main, hostId: ssh.executionHostId }], other: [unrelated] }
  })
  prepareSshWorkspacePartition.mockRejectedValue(new Error('SSH forwarding failed'))
  await expect(openProjectRepository(ssh, HOMEPAGE)).rejects.toThrow(
    'Workspace browser unavailable'
  )
  expect(prepareSshWorkspacePartition).toHaveBeenCalledWith(
    expect.objectContaining({ targetId: 'checkout' })
  )
  expect(store.getState().activeWorktreeId).toBe(unrelated.id)
  expect(store.getState().browserTabsByWorktree[main.id]).toBeUndefined()
  expect(openExternal).not.toHaveBeenCalled()
})

it('selects the asserted SSH twin without reusing an identical local page', async () => {
  const ssh = { ...TEST_REPO, executionHostId: 'ssh:checkout' as const }
  store.setState({
    repos: [ssh, TEST_REPO],
    worktreesByRepo: {
      repo1: [recent, { ...recent, hostId: ssh.executionHostId, isMainWorktree: true }]
    }
  })
  const local = store.getState().createBrowserTab(WORKSPACE, HOMEPAGE, {
    targetGroupId: 'c',
    executionHostId: 'local',
    browserRuntimeEnvironmentId: null,
    activate: true
  })
  prepareSshWorkspacePartition.mockResolvedValue({ partition: 'persist:ssh' })
  await openProjectRepository(ssh, HOMEPAGE)

  const state = store.getState()
  expect(state.activeWorkspaceExecutionHostId).toBe(ssh.executionHostId)
  expect(state.browserTabsByWorktree[WORKSPACE]).toHaveLength(2)
  expect(state.activeBrowserTabId).not.toBe(local.id)
  expect(
    state.unifiedTabsByWorktree[WORKSPACE]?.find((tab) => tab.entityId === state.activeBrowserTabId)
  ).toMatchObject({ executionHostId: ssh.executionHostId })
})

it.each(['repo', 'worktree'] as const)(
  'waits for the first managed %s profile before preparing the SSH homepage',
  async (scope) => {
    const ssh = { ...TEST_REPO, executionHostId: 'ssh:checkout' as const }
    store.setState({
      repos: [ssh],
      activeWorktreeId: unrelated.id,
      worktreesByRepo: { repo1: [{ ...main, hostId: ssh.executionHostId }], other: [unrelated] },
      settings: { ...getDefaultSettings('/home/test'), browserProfileScope: scope }
    })
    const materialization = Promise.withResolvers<BrowserSessionProfile>()
    sessionEnsureManagedProfile.mockReturnValue(materialization.promise)
    prepareSshWorkspacePartition.mockResolvedValue({ partition: 'persist:ssh-managed' })

    const opening = openProjectRepository(ssh, HOMEPAGE)
    expect(prepareSshWorkspacePartition).not.toHaveBeenCalled()
    expect(store.getState().activeWorktreeId).toBe(unrelated.id)
    materialization.resolve({
      id: 'minted-by-main',
      scope: 'isolated',
      partition: 'persist:quirky-browser-session-minted-by-main',
      label: 'Managed checkout profile',
      source: null,
      owner: { kind: scope, id: scope === 'repo' ? ssh.id : main.id }
    })
    await opening

    expect(
      prepareSshWorkspacePartition.mock.calls.map(([request]) => request.browserProfileId)
    ).toEqual(['minted-by-main'])
    expect(store.getState().browserTabsByWorktree[main.id]?.[0]).toMatchObject({
      sessionProfileId: 'minted-by-main',
      url: HOMEPAGE
    })
    expect(store.getState().activeWorktreeId).toBe(main.id)
  }
)

it.each(['failed', 'scope-changed', 'superseded'] as const)(
  'does not prepare or reveal a managed SSH homepage when materialization is %s',
  async (change) => {
    const ssh = { ...TEST_REPO, executionHostId: 'ssh:checkout' as const }
    const settings = getDefaultSettings('/home/test')
    store.setState({
      repos: [ssh],
      activeWorktreeId: unrelated.id,
      worktreesByRepo: { repo1: [{ ...main, hostId: ssh.executionHostId }], other: [unrelated] },
      settings: { ...settings, browserProfileScope: 'repo' }
    })
    const materialization = Promise.withResolvers<BrowserSessionProfile | null>()
    sessionEnsureManagedProfile.mockReturnValue(materialization.promise)
    prepareSshWorkspacePartition.mockResolvedValue({ partition: 'persist:ssh-managed' })
    const opening = openProjectRepository(ssh, HOMEPAGE)
    if (change === 'scope-changed') {
      store.setState({ settings: { ...settings, browserProfileScope: 'worktree' } })
    }
    if (change === 'superseded') {
      beginLinkOpenRequest()
    }
    materialization.resolve(
      change === 'failed'
        ? null
        : {
            id: 'minted-by-main',
            scope: 'isolated',
            partition: 'persist:quirky-browser-session-minted-by-main',
            label: 'Managed checkout profile',
            source: null,
            owner: { kind: 'repo', id: ssh.id }
          }
    )

    await (change === 'superseded'
      ? expect(opening).resolves.toBeUndefined()
      : expect(opening).rejects.toThrow('Workspace browser unavailable'))
    expect(prepareSshWorkspacePartition).not.toHaveBeenCalled()
    expect(store.getState().activeWorktreeId).toBe(unrelated.id)
    expect(store.getState().browserTabsByWorktree[main.id]).toBeUndefined()
  }
)

it.each(['unloaded', 'loaded'] as const)(
  'reuses a toolbar Default tab after verifying the SSH route with an %s catalog',
  async (catalog) => {
    const ssh = { ...TEST_REPO, executionHostId: 'ssh:checkout' as const }
    store.setState({
      repos: [ssh],
      activeWorkspaceExecutionHostId: ssh.executionHostId,
      worktreesByRepo: { repo1: [{ ...recent, hostId: ssh.executionHostId }] },
      browserSessionProfilesByHostId:
        catalog === 'unloaded'
          ? {}
          : {
              [ssh.executionHostId]: [
                {
                  id: 'default',
                  scope: 'default',
                  partition: QUIRKY_BROWSER_PARTITION,
                  label: 'Default',
                  source: null
                }
              ]
            }
    })
    const toolbar = store.getState().createBrowserTab(WORKSPACE, HOMEPAGE, {
      targetGroupId: 'c',
      executionHostId: ssh.executionHostId,
      browserRuntimeEnvironmentId: null,
      sessionProfileId: 'default',
      sessionPartition: QUIRKY_BROWSER_PARTITION,
      activate: true
    })
    const differentProfile = store.getState().createBrowserTab(WORKSPACE, HOMEPAGE, {
      targetGroupId: 'c',
      executionHostId: ssh.executionHostId,
      browserRuntimeEnvironmentId: null,
      sessionProfileId: 'isolated',
      sessionPartition: QUIRKY_BROWSER_PARTITION,
      activate: true
    })
    prepareSshWorkspacePartition.mockResolvedValue({ partition: 'persist:ssh-default' })

    await openProjectRepository(ssh, HOMEPAGE)

    expect(prepareSshWorkspacePartition).toHaveBeenCalledWith(
      expect.objectContaining({ targetId: 'checkout', browserProfileId: 'default' })
    )
    expect(store.getState().browserTabsByWorktree[WORKSPACE]?.map((tab) => tab.id)).toEqual([
      toolbar.id,
      differentProfile.id
    ])
    expect(store.getState().activeBrowserTabId).toBe(toolbar.id)
  }
)

it('does not create or reveal a page when a later open supersedes the SSH preflight', async () => {
  const ssh = { ...TEST_REPO, executionHostId: 'ssh:checkout' as const }
  store.setState({
    repos: [ssh],
    activeWorktreeId: unrelated.id,
    worktreesByRepo: { repo1: [{ ...main, hostId: ssh.executionHostId }], other: [unrelated] }
  })
  const preparation = Promise.withResolvers<{ partition: string }>()
  prepareSshWorkspacePartition.mockReturnValue(preparation.promise)
  const opening = openProjectRepository(ssh, HOMEPAGE)
  beginLinkOpenRequest()
  preparation.resolve({ partition: 'persist:ssh' })
  await opening
  expect(store.getState().activeWorktreeId).toBe(unrelated.id)
  expect(store.getState().browserTabsByWorktree[main.id]).toBeUndefined()
})
