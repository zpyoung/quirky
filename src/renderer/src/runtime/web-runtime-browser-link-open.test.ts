import type * as BrowserFocusModule from '@/components/browser-pane/host-guest/browser-focus'
import { requestBrowserFocus } from '@/components/browser-pane/host-guest/browser-focus'
import type { BrowserSessionProfile } from '../../../shared/browser-workspace-types'
import type { ExecutionHostId } from '../../../shared/execution-host'
import type { RuntimeMobileSessionBrowserTab } from '../../../shared/runtime-types'
import { selectBrowserLinkDestination } from '../lib/browser-link-destination'
import { workspaceBrowserLinkDestination } from '../lib/workspace-browser-link-open'
import { applyWebSessionTabsSnapshot } from './web-session-tabs-sync/snapshot-api'
import { makeUnifiedTab } from '../store/slices/store-test-helpers'
import { getDefaultSettings } from '../../../shared/constants'
import { SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY } from '../../../shared/session-tabs-runtime-capabilities'
import {
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { canOfferHttpLinkGroupAction } from '../lib/http-link-in-group-availability'
import { createWebRuntimeSessionBrowserTab } from './web-runtime-browser-creation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SnapshotModule from './web-runtime-session-snapshot'
import { useAppStore } from '../store'
import { openWorkspaceBrowserTabForLink } from '../lib/workspace-browser-tab-open'
import * as workspaceBrowserTabOpen from '../lib/workspace-browser-tab-open'
import { openHttpLink } from '../lib/http-link-routing'
import { captureLinkOpenIntent } from '../lib/link-open-intent'
import { beginLinkOpenRequest } from '../lib/link-open-request'
import { makeWorktree, TEST_REPO } from '../store/slices/worktrees-slice-test-fixtures'
import { resetWebSessionBrowserPlacementsForTests } from './web-session-browser-placement'
import {
  resetWebSessionTabsSyncTestState,
  ENV,
  WT,
  NOW,
  makeSnapshot
} from './web-session-tabs-sync-test-harness'
import {
  G1,
  G2,
  HOST,
  SOURCE,
  AFTER,
  OTHER,
  pendingCreates,
  publishHostSnapshot,
  resetHostPages,
  seedPairedWorktree,
  installRuntimeTransport,
  runtimeStatusesFor,
  wrapperForRemotePage
} from './web-runtime-browser-creation-placement-test-rig'
import { captureWebSessionIntentOwner } from './web-runtime-session-environment'
import { peekWebSessionFocusIntent } from './web-session-focus-intent'

vi.mock('@/components/browser-pane/host-guest/browser-focus', async (importOriginal) => ({
  ...(await importOriginal<typeof BrowserFocusModule>()),
  requestBrowserFocus: vi.fn()
}))
vi.mock('./web-runtime-session-snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof SnapshotModule>()),
  refreshWebRuntimeSessionTabsSnapshot: vi.fn(async () => publishHostSnapshot())
}))

const REMOTE_DEFAULT_PROFILE: BrowserSessionProfile = {
  id: 'default',
  scope: 'default',
  partition: 'persist:remote-default',
  label: 'Default',
  source: null
}

beforeEach(() => {
  resetWebSessionTabsSyncTestState()
  resetWebSessionBrowserPlacementsForTests()
  resetHostPages()
  seedPairedWorktree()
  useAppStore.setState({
    repos: [{ ...TEST_REPO, id: 'repo', executionHostId: HOST }],
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: WT,
          repoId: 'repo',
          path: '/worktree',
          hostId: HOST,
          runtimeOwnerEnvironmentId: ENV
        })
      ]
    }
  })
  installRuntimeTransport()
  vi.mocked(requestBrowserFocus).mockClear()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const URL_TO_OPEN = 'https://example.com/link'

function open(explicit = false) {
  return openWorkspaceBrowserTabForLink({
    workspaceId: WT,
    url: URL_TO_OPEN,
    intent: { kind: 'url' },
    expectedRuntimeEnvironmentId: ENV,
    placementPreference: 'server',
    selectWorktree: false,
    linkContext: {
      linkIntent: captureLinkOpenIntent(useAppStore.getState(), WT, SOURCE.unifiedTabId, {
        explicitSourceGroup: explicit
      }),
      isCurrentRequest: beginLinkOpenRequest()
    }
  })
}

function canOfferGroupAction(): boolean {
  return canOfferHttpLinkGroupAction(useAppStore.getState(), {
    workspaceId: WT,
    sourceTabId: SOURCE.unifiedTabId,
    url: URL_TO_OPEN,
    sourceOwner: { kind: 'runtime', runtimeEnvironmentId: ENV }
  })
}

describe('runtime link opens through staging and materialization', () => {
  it('does not request browser focus after a routed link completes with another pane focused', async () => {
    useAppStore.setState({
      settings: { ...getDefaultSettings('/home/test'), openLinksInApp: true }
    })
    const opening = vi.spyOn(workspaceBrowserTabOpen, 'openWorkspaceBrowserTabForLink')
    openHttpLink(URL_TO_OPEN, {
      worktreeId: WT,
      allowRemoteInApp: true,
      sourceOwner: { kind: 'runtime', runtimeEnvironmentId: ENV },
      linkContext: {
        linkIntent: captureLinkOpenIntent(useAppStore.getState(), WT, SOURCE.unifiedTabId),
        isCurrentRequest: beginLinkOpenRequest()
      }
    })
    await vi.waitFor(() => expect(pendingCreates).toHaveLength(1))
    const owner = captureWebSessionIntentOwner(ENV)
    expect(peekWebSessionFocusIntent(owner, WT)).not.toBeNull()
    useAppStore.getState().focusGroup(WT, G1)
    expect(peekWebSessionFocusIntent(owner, WT)).toBeNull()
    vi.mocked(requestBrowserFocus).mockClear()

    pendingCreates[0]!.resolve('routed-host-page')
    expect(await opening.mock.results[0]!.value).toMatchObject({ status: 'opened' })
    await Promise.resolve()
    await Promise.resolve()

    const browser = wrapperForRemotePage('routed-host-page')!
    expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe(G1)
    expect(
      useAppStore.getState().groupsByWorktree[WT]?.find((group) => group.id === G2)?.activeTabId
    ).toBe(browser.id)
    expect(requestBrowserFocus).not.toHaveBeenCalled()
  })

  it('stages in the visible browser group and returns the reconciled host page identity', async () => {
    const creating = open()
    expect(pendingCreates).toHaveLength(1)
    const provisional = pendingCreates[0]!.params.page
    expect(pendingCreates[0]!.params.targetGroupId).toBe(G2)
    expect(wrapperForRemotePage(provisional!)?.groupId).toBe(G2)
    pendingCreates[0]!.resolve('actual-host-page')
    const outcome = await creating
    expect(outcome).toMatchObject({
      status: 'opened',
      result: { groupId: G2, executionHostId: HOST, worktreeId: WT }
    })
    if (outcome.status !== 'opened') {
      throw new Error('Expected open')
    }
    expect(outcome.result.unifiedTabId).toBe(wrapperForRemotePage('actual-host-page')?.id)
    expect(
      useAppStore.getState().remoteBrowserPageHandlesByPageId[outcome.result.browserPageId]
    ).toMatchObject({ remotePageId: 'actual-host-page', environmentId: ENV })
  })

  it('reuses the neighboring client group when no browser is visible', async () => {
    useAppStore.setState((state) => ({
      groupsByWorktree: {
        [WT]: state.groupsByWorktree[WT]!.map((group) => ({
          ...group,
          activeTabId: `terminal-${group.id}`,
          tabOrder: [...group.tabOrder, `terminal-${group.id}`]
        }))
      },
      unifiedTabsByWorktree: {
        [WT]: [
          ...state.unifiedTabsByWorktree[WT]!,
          ...[G1, G2].map((groupId) =>
            makeUnifiedTab({
              id: `terminal-${groupId}`,
              entityId: `terminal-${groupId}`,
              worktreeId: WT,
              groupId,
              contentType: 'terminal',
              executionHostId: HOST
            })
          )
        ]
      }
    }))
    const layout = useAppStore.getState().layoutByWorktree[WT]
    const creating = open()
    expect(pendingCreates).toHaveLength(1)
    const provisional = pendingCreates[0]!.params.page!
    const staged = wrapperForRemotePage(provisional)!
    expect(staged.groupId).toBe(G2)
    expect(useAppStore.getState().layoutByWorktree[WT]).toEqual(layout)
    pendingCreates[0]!.resolve('neighbor-host-page')
    expect(await creating).toMatchObject({ status: 'opened', result: { groupId: G2 } })
    expect(wrapperForRemotePage('neighbor-host-page')?.groupId).toBe(G2)
  })

  it('refuses new explicit creation before staging when strict peer placement is unproven', async () => {
    const before = useAppStore.getState().unifiedTabsByWorktree
    expect(await open(true)).toEqual({ status: 'unsupported' })
    expect(pendingCreates).toHaveLength(0)
    expect(useAppStore.getState().unifiedTabsByWorktree).toBe(before)
  })

  it('offers explicit runtime reuse only when a matching pinned page proves the route and session', async () => {
    const state = useAppStore.getState()
    useAppStore.setState({
      browserSessionProfilesByHostId: { [HOST]: [REMOTE_DEFAULT_PROFILE] },
      remoteBrowserPageHandlesByPageId: {
        ...state.remoteBrowserPageHandlesByPageId,
        [SOURCE.pageId]: {
          environmentId: ENV,
          remotePageId: SOURCE.pageId,
          browserProfileId: 'default'
        }
      },
      browserTabsByWorktree: {
        [WT]: state.browserTabsByWorktree[WT]!.map((workspace) => ({
          ...workspace,
          sessionProfileId: null,
          sessionPartition: 'persist:remote-default'
        }))
      },
      browserPagesByWorkspace: {
        ...state.browserPagesByWorkspace,
        [SOURCE.workspaceId]: state.browserPagesByWorkspace[SOURCE.workspaceId]!.map((page) => ({
          ...page,
          url: URL_TO_OPEN
        }))
      }
    })
    expect(canOfferGroupAction()).toBe(true)
    expect(await open(true)).toMatchObject({
      status: 'opened',
      result: { browserWorkspaceId: SOURCE.workspaceId, browserPageId: SOURCE.pageId, groupId: G1 }
    })
    expect(pendingCreates).toHaveLength(0)
  })

  it('keeps new explicit creation unavailable even if a session split capability is advertised', async () => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: runtimeStatusesFor([
        BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
        BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY,
        SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY
      ])
    })
    expect(canOfferGroupAction()).toBe(false)
    expect(await open(true)).toEqual({ status: 'unsupported' })
    expect(pendingCreates).toHaveLength(0)
  })

  it('reconciles a page from an older peer that cannot accept a provisional ID', async () => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: runtimeStatusesFor([BROWSER_SCREENCAST_RUNTIME_CAPABILITY])
    })
    const creating = open()
    expect(pendingCreates[0]!.params.page).toBeUndefined()
    pendingCreates[0]!.resolve('legacy-page')
    const outcome = await creating
    expect(outcome).toMatchObject({ status: 'opened', result: { groupId: G2 } })
    if (outcome.status !== 'opened') {
      throw new Error('Expected open')
    }
    expect(
      useAppStore.getState().remoteBrowserPageHandlesByPageId[outcome.result.browserPageId]
        ?.remotePageId
    ).toBe('legacy-page')
  })

  it('a delivery callback failure cannot unwind a page that already materialized', async () => {
    const call = installRuntimeTransport()
    const creating = createWebRuntimeSessionBrowserTab({
      worktreeId: WT,
      environmentId: ENV,
      url: URL_TO_OPEN,
      placementPreference: 'server',
      selectWorktree: false,
      clientTargetGroupId: G2,
      onMaterialized: () => {
        throw new Error('Delivery failed')
      }
    })
    pendingCreates[0]!.resolve('delivered-page')
    await expect(creating).rejects.toThrow('Delivery failed')
    expect(wrapperForRemotePage('delivered-page')).toBeDefined()
    expect(call.mock.calls.some(([request]) => request.method === 'browser.tabClose')).toBe(false)
  })

  it('a newer link clears pending focus intent and suppresses stale success without claiming cancellation', async () => {
    const creating = open()
    const owner = captureWebSessionIntentOwner(ENV)
    expect(peekWebSessionFocusIntent(owner, WT)).not.toBeNull()
    beginLinkOpenRequest()
    expect(peekWebSessionFocusIntent(owner, WT)).toBeNull()
    pendingCreates[0]!.resolve('superseded-host-page')
    expect(await creating).toEqual({ status: 'superseded' })
    expect(wrapperForRemotePage('superseded-host-page')).toBeDefined()
  })

  it('reports the current group after the user moves the staged tab', async () => {
    const creating = open()
    const provisional = pendingCreates[0]!.params.page!
    const staged = wrapperForRemotePage(provisional)!
    useAppStore.getState().moveUnifiedTabToGroup(staged.id, G1)
    pendingCreates[0]!.resolve()
    expect(await creating).toMatchObject({ status: 'opened', result: { groupId: G1 } })
  })
})

let snapshotVersion = 1

describe('runtime link reuse follows the host-confirmed session profile', () => {
  beforeEach(() => {
    snapshotVersion = 1
    useAppStore.setState({
      browserSessionHostIdOverride: 'local',
      settings: getDefaultSettings('/home/test'),
      browserSessionProfilesByHostId: { [HOST]: [REMOTE_DEFAULT_PROFILE] }
    })
  })

  const SSH_HOST = 'ssh:ssh-target'

  function moveWorkspaceToSsh(): void {
    useAppStore.setState((state) => ({
      activeWorkspaceExecutionHostId: SSH_HOST,
      repos: state.repos.map((repo) => ({ ...repo, executionHostId: SSH_HOST })),
      worktreesByRepo: {
        repo: state.worktreesByRepo.repo!.map((worktree) => ({ ...worktree, hostId: SSH_HOST }))
      }
    }))
  }

  function setDefaultProfiles(
    browserDefaultProfileIdByHostId: Partial<Record<ExecutionHostId, string>>
  ): void {
    const settings = useAppStore.getState().settings!
    useAppStore.setState({ settings: { ...settings, browserDefaultProfileIdByHostId } })
  }

  function openFromOther(explicit = false) {
    return openWorkspaceBrowserTabForLink({
      workspaceId: WT,
      url: URL_TO_OPEN,
      intent: { kind: 'url' },
      expectedRuntimeEnvironmentId: ENV,
      placementPreference: 'server',
      selectWorktree: false,
      linkContext: {
        linkIntent: captureLinkOpenIntent(useAppStore.getState(), WT, OTHER.unifiedTabId, {
          explicitSourceGroup: explicit
        })
      }
    })
  }

  function publishProfileSnapshot(profileId: string | undefined): void {
    const tabs: RuntimeMobileSessionBrowserTab[] = [SOURCE, AFTER, OTHER].map((row) => ({
      type: 'browser',
      id: `host-${row.unifiedTabId}`,
      browserPageId: row.pageId,
      browserWorkspaceId: row.workspaceId,
      ...(row === OTHER && profileId ? { browserProfileId: profileId } : {}),
      title: 'Example',
      url: row === OTHER ? URL_TO_OPEN : 'https://example.com/',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: false
    }))
    const snapshot = makeSnapshot(tabs, {
      snapshotVersion: ++snapshotVersion,
      activeTabType: 'browser',
      activeTabId: null
    })
    useAppStore.setState((state) =>
      applyWebSessionTabsSnapshot(state, snapshot, ENV, NOW + snapshotVersion)
    )
  }

  function selectDestination() {
    const state = useAppStore.getState()
    return selectBrowserLinkDestination(
      state,
      workspaceBrowserLinkDestination(
        { workspaceId: WT, url: URL_TO_OPEN, intent: { kind: 'url' } },
        HOST,
        ENV,
        HOST
      ),
      captureLinkOpenIntent(state, WT, OTHER.unifiedTabId, { explicitSourceGroup: true })
    )
  }

  it('keeps the remote default independent of local workspace profiles', async () => {
    useAppStore.setState({
      settings: {
        ...useAppStore.getState().settings!,
        browserProfileScope: 'worktree',
        browserDefaultProfileIdByHostId: { local: 'local-only-profile' }
      }
    })
    const creating = openFromOther()
    const sentProfile = pendingCreates[0]?.params.profileId
    const stagedProfile = useAppStore
      .getState()
      .browserTabsByWorktree[WT]?.find(
        (workspace) => workspace.activePageId === pendingCreates[0]?.params.page
      )?.sessionProfileId
    pendingCreates[0]?.resolve('profile-repro-page')
    expect(await creating).toMatchObject({ status: 'opened' })
    expect(sentProfile).toBeUndefined()
    expect(stagedProfile).toBeNull()
  })

  it.each(['other-profile', undefined])(
    'does not reuse a page published with an incompatible or missing profile (%s)',
    (profileId) => {
      publishProfileSnapshot(profileId)
      expect(selectDestination()).toMatchObject({ status: 'ready', match: null })
    }
  )

  it.each([
    { profileId: null, explicit: false },
    { profileId: 'remote-profile', explicit: false },
    { profileId: null, explicit: true },
    { profileId: 'remote-profile', explicit: true }
  ])(
    'opens with the host-confirmed profile ($profileId, explicit target: $explicit)',
    async ({ profileId, explicit }) => {
      setDefaultProfiles(profileId ? { [HOST]: profileId } : {})
      publishProfileSnapshot(profileId ?? 'default')
      const creating = openFromOther(explicit)
      pendingCreates[0]?.resolve('new-host-page')
      const outcome = await creating
      if (explicit) {
        expect(outcome).toMatchObject({
          status: 'opened',
          result: { browserPageId: OTHER.pageId }
        })
        return
      }
      expect(outcome.status).toBe('opened')
      if (outcome.status !== 'opened') {
        throw new Error('Expected opened link')
      }
      expect(outcome.result.browserPageId).not.toBe(OTHER.pageId)
      expect(
        useAppStore.getState().remoteBrowserPageHandlesByPageId[outcome.result.browserPageId]
      ).toMatchObject({ remotePageId: 'new-host-page', environmentId: ENV })
    }
  )

  it('updates and clears published profile evidence even when page content stays identical', () => {
    publishProfileSnapshot('default')
    expect(selectDestination()).toMatchObject({ match: { browserPageId: OTHER.pageId } })
    const handles = useAppStore.getState().remoteBrowserPageHandlesByPageId
    publishProfileSnapshot('default')
    expect(useAppStore.getState().remoteBrowserPageHandlesByPageId).toBe(handles)
    publishProfileSnapshot('other-profile')
    expect(selectDestination()).toMatchObject({ match: null })
    publishProfileSnapshot('default')
    expect(selectDestination()).toMatchObject({ match: { browserPageId: OTHER.pageId } })
    publishProfileSnapshot(undefined)
    expect(selectDestination()).toMatchObject({ match: null })
  })

  it('uses the paired runtime profile catalog for its SSH-owned workspace', async () => {
    moveWorkspaceToSsh()
    setDefaultProfiles({ [HOST]: 'remote-profile', local: 'local-profile' })
    const creating = openFromOther()
    const sentProfile = pendingCreates[0]?.params.profileId
    pendingCreates[0]?.resolve('ssh-profile-page')
    expect(await creating).toMatchObject({ status: 'opened' })
    expect(sentProfile).toBe('remote-profile')
  })

  it.each(['unchanged', 'different-host', 'different-runtime'] as const)(
    'validates the captured SSH owner after foreground runtime selection (%s)',
    async (ownerChange) => {
      moveWorkspaceToSsh()
      useAppStore.setState((state) => ({
        unifiedTabsByWorktree: {
          [WT]: state.unifiedTabsByWorktree[WT]!.map((tab) => ({
            ...tab,
            executionHostId: SSH_HOST
          }))
        }
      }))
      vi.spyOn(useAppStore.getState(), 'refreshGitHubForWorktreeIfStale').mockImplementation(
        () => undefined
      )
      const creating = openWorkspaceBrowserTabForLink({
        workspaceId: WT,
        url: URL_TO_OPEN,
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: ENV,
        placementPreference: 'server',
        linkContext: {
          linkIntent: captureLinkOpenIntent(useAppStore.getState(), WT, SOURCE.unifiedTabId)
        }
      })
      expect(pendingCreates).toHaveLength(1)
      expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(HOST)
      if (ownerChange === 'different-host') {
        useAppStore.setState((state) => ({
          activeWorkspaceExecutionHostId: 'ssh:other-target',
          worktreesByRepo: {
            repo: [
              ...state.worktreesByRepo.repo!,
              ...state.worktreesByRepo.repo!.map((worktree) => ({
                ...worktree,
                hostId: 'ssh:other-target' as const
              }))
            ]
          }
        }))
      } else if (ownerChange === 'different-runtime') {
        useAppStore.setState((state) => ({
          activeWorkspaceExecutionHostId: SSH_HOST,
          worktreesByRepo: {
            repo: state.worktreesByRepo.repo!.map((worktree) => ({
              ...worktree,
              runtimeOwnerEnvironmentId: 'other-environment'
            }))
          }
        }))
      }
      const remotePageId = `foreground-ssh-${ownerChange}`
      pendingCreates[0]!.resolve(remotePageId)
      const outcome = await creating
      expect(wrapperForRemotePage(remotePageId)).toBeDefined()
      expect(outcome).toMatchObject({
        status: ownerChange === 'unchanged' ? 'opened' : 'refused'
      })
      if (outcome.status === 'opened') {
        expect(outcome.result).toMatchObject({ worktreeId: WT, executionHostId: SSH_HOST })
      }
    }
  )
})
