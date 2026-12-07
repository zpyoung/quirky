import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Workstream,
  WorkstreamGetResult
} from '../../../shared/fork-workstreams/workstream-types'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../../shared/fork-workstreams/capability'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import type { AppState } from '../store/types'
import { createTestStore } from '../store/slices/store-test-helpers'
import { wireWorkstreamsIpcEvents } from './wire-workstreams-ipc-events'

const runtimeRpc = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callRuntimeRpc: runtimeRpc.callRuntimeRpc
}))

function makeWorkstream(id: string, overrides: Partial<Workstream> = {}): Workstream {
  return {
    id,
    schemaVersion: 1,
    name: id,
    slug: id,
    ownerHostId: 'local',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/branch',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: `folder:${id}-home`, folderPath: `/ws/${id}` },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: `run-${id}`,
    members: [],
    todos: [],
    activity: [],
    ...overrides
  }
}

function pairedHostState(capabilities: string[]) {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slice reads only `id` from a runtime environment.
    runtimeEnvironments: [{ id: 'env-1' }] as unknown as AppState['runtimeEnvironments'],
    runtimeStatusByEnvironmentId: new Map([
      [
        'env-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slice reads only `status.capabilities` from a host status.
        { status: { capabilities }, checkedAt: 1 } as unknown as RuntimeEnvironmentStatus
      ]
    ])
  }
}

function got(workstream: Workstream, liveWorkerCount = 0): WorkstreamGetResult {
  return { workstream, liveWorkerCount }
}

function makeBridge(workstreams: Workstream[]) {
  let onChanged: ((event: { id: string }) => void) | null = null
  const byId = new Map(workstreams.map((workstream) => [workstream.id, workstream]))
  const get = vi.fn(async ({ id }: { id: string }) => {
    const workstream = byId.get(id)
    if (!workstream) {
      throw new Error('workstream_not_found')
    }
    return got(workstream, 2)
  })
  const bridge = {
    list: vi.fn(async () => ({
      workstreams: [...byId.values()].map((workstream) => ({
        id: workstream.id,
        name: workstream.name,
        tracker: workstream.tracker,
        archivedAt: workstream.archivedAt,
        rollup: { needsYou: 0, working: 0, done: 0 },
        liveWorkerCount: 2,
        home: workstream.home,
        orchestrator: { agentSessionId: null, state: workstream.orchestrator.state }
      }))
    })),
    get,
    onChanged: vi.fn((callback: (event: { id: string }) => void) => {
      onChanged = callback
      return () => {
        onChanged = null
      }
    })
  }
  return {
    bridge,
    byId,
    emitChanged: (id: string) => onChanged?.({ id })
  }
}

function installBridge(bridge: unknown): void {
  vi.stubGlobal('window', { api: { workstreams: bridge } })
}

describe('workstreams slice', () => {
  beforeEach(() => {
    runtimeRpc.callRuntimeRpc.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fills the slice, live worker counts and the hydrated flag from the bridge', async () => {
    const fake = makeBridge([makeWorkstream('ws_a'), makeWorkstream('ws_b')])
    installBridge(fake.bridge)
    const store = createTestStore()

    await store.getState().hydrateWorkstreams()

    expect(Object.keys(store.getState().workstreamsById).sort()).toEqual(['ws_a', 'ws_b'])
    expect(store.getState().liveWorkerCountById).toEqual({ ws_a: 2, ws_b: 2 })
    expect(store.getState().workstreamsHydrated).toBe(true)
  })

  it('stays empty and hydrated when the window has no bridge', async () => {
    const store = createTestStore()

    await store.getState().hydrateWorkstreams()

    expect(store.getState().workstreamsById).toEqual({})
    expect(store.getState().workstreamsHydrated).toBe(true)
  })

  it('keeps archived workstreams out of the store', async () => {
    const fake = makeBridge([
      makeWorkstream('ws_a'),
      makeWorkstream('ws_old', { archivedAt: '2026-02-01T00:00:00.000Z' })
    ])
    installBridge(fake.bridge)
    const store = createTestStore()

    await store.getState().hydrateWorkstreams()
    expect(Object.keys(store.getState().workstreamsById)).toEqual(['ws_a'])

    fake.byId.set('ws_a', makeWorkstream('ws_a', { archivedAt: '2026-03-01T00:00:00.000Z' }))
    await store.getState().applyWorkstream('ws_a')
    expect(store.getState().workstreamsById).toEqual({})
  })

  describe('orchestrator chat tabs in the home workspace', () => {
    const home = 'folder:ws_a-home'
    const withSession = (
      agentSessionId: string,
      overrides: Partial<Workstream> = {}
    ): Workstream => {
      const base = makeWorkstream('ws_a')
      return { ...base, orchestrator: { ...base.orchestrator, agentSessionId }, ...overrides }
    }
    const chatTab = (entityId: string) => ({
      id: `agent-session:${entityId}`,
      entityId,
      groupId: 'group-1',
      worktreeId: home,
      contentType: 'agent-session' as const,
      agentSessionAgent: 'claude' as const,
      label: 'ws_a',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    })
    const showTabs = (
      store: ReturnType<typeof createTestStore>,
      sessionIds: string[],
      activeSessionId: string | null
    ) => {
      const closeUnifiedTab = vi.fn((_tabId: string, _opts?: object) => null)
      const activateTab = vi.fn()
      store.setState({
        closeUnifiedTab,
        activateTab,
        activeWorktreeId: home,
        unifiedTabsByWorktree: { [home]: sessionIds.map(chatTab) },
        groupsByWorktree: {
          [home]: [
            {
              id: 'group-1',
              worktreeId: home,
              activeTabId: activeSessionId ? `agent-session:${activeSessionId}` : null,
              tabOrder: sessionIds.map((id) => `agent-session:${id}`)
            }
          ]
        }
      })
      return { closeUnifiedTab, activateTab }
    }

    it('moves focus to the new session tab and closes the focused replaced one', async () => {
      const fake = makeBridge([withSession('old')])
      installBridge(fake.bridge)
      const store = createTestStore()
      await store.getState().hydrateWorkstreams()
      const { closeUnifiedTab, activateTab } = showTabs(store, ['old', 'new'], 'old')

      fake.byId.set('ws_a', withSession('new'))
      await store.getState().applyWorkstream('ws_a')

      expect(activateTab).toHaveBeenCalledWith('agent-session:new', {
        worktreeId: home,
        recordFocus: false
      })
      expect(closeUnifiedTab).toHaveBeenCalledWith('agent-session:old', {
        preserveWorktreeSelection: true
      })
    })

    it('keeps the replaced tab until a tab for the new session appears', async () => {
      const fake = makeBridge([withSession('old')])
      installBridge(fake.bridge)
      const store = createTestStore()
      const unsubscribe = wireWorkstreamsIpcEvents(store)
      await vi.waitFor(() => expect(store.getState().workstreamsHydrated).toBe(true))
      const { closeUnifiedTab } = showTabs(store, ['old'], 'old')

      fake.byId.set('ws_a', withSession('new'))
      await store.getState().applyWorkstream('ws_a')
      expect(closeUnifiedTab).not.toHaveBeenCalled()

      store.setState({ unifiedTabsByWorktree: { [home]: ['old', 'new'].map(chatTab) } })

      expect(closeUnifiedTab).toHaveBeenCalledWith('agent-session:old', {
        preserveWorktreeSelection: true
      })
      unsubscribe()
    })

    it('sweeps every earlier orchestrator tab across several restarts and spares user chats', async () => {
      const fake = makeBridge([withSession('s1')])
      installBridge(fake.bridge)
      const store = createTestStore()
      await store.getState().hydrateWorkstreams()
      fake.byId.set('ws_a', withSession('s2'))
      await store.getState().applyWorkstream('ws_a')
      fake.byId.set('ws_a', withSession('s3'))
      await store.getState().applyWorkstream('ws_a')
      const { closeUnifiedTab } = showTabs(store, ['s1', 's2', 's3', 'user-chat'], 's2')

      store.getState().sweepOrchestratorTabs()

      expect(closeUnifiedTab.mock.calls.map(([tabId]) => tabId).sort()).toEqual([
        'agent-session:s1',
        'agent-session:s2'
      ])
    })

    it('sweeps tabs of the earlier session when an archived workstream is reopened', async () => {
      const fake = makeBridge([withSession('old')])
      installBridge(fake.bridge)
      const store = createTestStore()
      await store.getState().hydrateWorkstreams()
      fake.byId.set('ws_a', withSession('old', { archivedAt: '2026-03-01T00:00:00.000Z' }))
      await store.getState().applyWorkstream('ws_a')
      expect(store.getState().workstreamsById).toEqual({})
      const { closeUnifiedTab } = showTabs(store, ['old', 'new', 'user-chat'], null)

      fake.byId.set('ws_a', withSession('new'))
      await store.getState().applyWorkstream('ws_a')

      expect(closeUnifiedTab.mock.calls.map(([tabId]) => tabId)).toEqual(['agent-session:old'])
    })
  })

  it('refetches only the pushed id when the bridge reports a change', async () => {
    const fake = makeBridge([makeWorkstream('ws_a'), makeWorkstream('ws_b')])
    installBridge(fake.bridge)
    const store = createTestStore()
    const unsubscribe = wireWorkstreamsIpcEvents(store)
    await vi.waitFor(() => expect(store.getState().workstreamsHydrated).toBe(true))
    fake.bridge.get.mockClear()

    fake.byId.set('ws_a', makeWorkstream('ws_a', { name: 'renamed' }))
    fake.emitChanged('ws_a')

    await vi.waitFor(() => expect(store.getState().workstreamsById.ws_a.name).toBe('renamed'))
    expect(fake.bridge.get).toHaveBeenCalledTimes(1)
    expect(fake.bridge.get).toHaveBeenCalledWith({ id: 'ws_a' })
    expect(store.getState().workstreamsById.ws_b.name).toBe('ws_b')
    unsubscribe()
  })

  it('re-seeds once a paired host that advertises workstreams shows up', async () => {
    const remote = makeWorkstream('ws_remote')
    runtimeRpc.callRuntimeRpc.mockImplementation(async (_target, method: string) =>
      method === 'workstream.list'
        ? { workstreams: [{ id: 'ws_remote', archivedAt: null }] }
        : got(remote)
    )
    installBridge(makeBridge([makeWorkstream('ws_local')]).bridge)
    const store = createTestStore()
    const unsubscribe = wireWorkstreamsIpcEvents(store)
    await vi.waitFor(() => expect(store.getState().workstreamsHydrated).toBe(true))
    expect(Object.keys(store.getState().workstreamsById)).toEqual(['ws_local'])

    store.setState(pairedHostState([WORKSTREAMS_RUNTIME_CAPABILITY]))

    await vi.waitFor(() =>
      expect(Object.keys(store.getState().workstreamsById).sort()).toEqual([
        'ws_local',
        'ws_remote'
      ])
    )
    unsubscribe()
  })

  it('removes a workstream from the store on request', async () => {
    installBridge(makeBridge([makeWorkstream('ws_a')]).bridge)
    const store = createTestStore()
    await store.getState().hydrateWorkstreams()

    store.getState().removeWorkstreamFromStore('ws_a')

    expect(store.getState().workstreamsById).toEqual({})
    expect(store.getState().liveWorkerCountById).toEqual({})
  })

  it('sends a mutation on a local workstream through the bridge, then refetches it', async () => {
    const fake = makeBridge([makeWorkstream('ws_local')])
    const setLiaisonEnabled = vi.fn().mockResolvedValue({})
    installBridge({ ...fake.bridge, setLiaisonEnabled })
    const store = createTestStore()
    await store.getState().hydrateWorkstreams()
    fake.bridge.get.mockClear()

    await store
      .getState()
      .runWorkstreamMutation('ws_local', 'setLiaisonEnabled', { id: 'ws_local', enabled: true })

    expect(setLiaisonEnabled).toHaveBeenCalledWith({ id: 'ws_local', enabled: true })
    expect(fake.bridge.get).toHaveBeenCalledWith({ id: 'ws_local' })
    expect(runtimeRpc.callRuntimeRpc).not.toHaveBeenCalled()
  })

  describe('dashboard tab', () => {
    it('starts on the dashboard tab', () => {
      expect(createTestStore().getState().workstreamDashboardTab).toBe('dashboard')
    })

    it('opens a workstream on the dashboard tab, resetting an earlier tab choice', () => {
      const store = createTestStore()
      store.getState().openWorkstreamDashboard('ws_a', 'orchestrator')

      store.getState().openWorkstreamDashboard('ws_a')

      expect(store.getState().activeWorkstreamDashboardId).toBe('ws_a')
      expect(store.getState().workstreamDashboardTab).toBe('dashboard')
    })

    it('opens a workstream on the requested tab', () => {
      const store = createTestStore()

      store.getState().openWorkstreamDashboard('ws_a', 'orchestrator')

      expect(store.getState().workstreamDashboardTab).toBe('orchestrator')
    })

    it('switches the tab without changing which workstream is shown', () => {
      const store = createTestStore()
      store.getState().openWorkstreamDashboard('ws_a')

      store.getState().setWorkstreamDashboardTab('liaison')

      expect(store.getState().workstreamDashboardTab).toBe('liaison')
      expect(store.getState().activeWorkstreamDashboardId).toBe('ws_a')
    })
  })

  describe('paired hosts', () => {
    function pairEnvironment(capabilities: string[] = [WORKSTREAMS_RUNTIME_CAPABILITY]) {
      const store = createTestStore()
      store.setState(pairedHostState(capabilities))
      return store
    }

    it('adds the active workstreams a capable host owns', async () => {
      const remote = makeWorkstream('ws_remote', { ownerHostId: 'runtime:env-1' })
      runtimeRpc.callRuntimeRpc.mockImplementation(async (_target, method: string) =>
        method === 'workstream.list'
          ? {
              workstreams: [
                { id: 'ws_remote', archivedAt: null },
                { id: 'ws_remote_old', archivedAt: '2026-02-01T00:00:00.000Z' }
              ]
            }
          : got(remote, 1)
      )
      installBridge(makeBridge([makeWorkstream('ws_local')]).bridge)
      const store = pairEnvironment()

      await store.getState().hydrateWorkstreams()

      expect(Object.keys(store.getState().workstreamsById).sort()).toEqual([
        'ws_local',
        'ws_remote'
      ])
      expect(store.getState().liveWorkerCountById.ws_remote).toBe(1)
    })

    it.each(['method_not_found', 'forbidden'])(
      'contributes nothing when the host answers %s',
      async (code) => {
        runtimeRpc.callRuntimeRpc.mockRejectedValue(
          new RuntimeRpcCallError({ id: '1', ok: false, error: { code, message: code } })
        )
        installBridge(makeBridge([makeWorkstream('ws_local')]).bridge)
        const store = pairEnvironment()

        await store.getState().hydrateWorkstreams()

        expect(Object.keys(store.getState().workstreamsById)).toEqual(['ws_local'])
        expect(store.getState().workstreamsHydrated).toBe(true)
      }
    )

    it('skips a host that does not advertise the capability', async () => {
      installBridge(makeBridge([makeWorkstream('ws_local')]).bridge)
      const store = pairEnvironment([])

      await store.getState().hydrateWorkstreams()

      expect(runtimeRpc.callRuntimeRpc).not.toHaveBeenCalled()
      expect(Object.keys(store.getState().workstreamsById)).toEqual(['ws_local'])
    })

    it('refetches a remote workstream from its owning host', async () => {
      const remote = makeWorkstream('ws_remote')
      runtimeRpc.callRuntimeRpc.mockImplementation(async (_target, method: string) =>
        method === 'workstream.list'
          ? { workstreams: [{ id: 'ws_remote', archivedAt: null }] }
          : got(remote)
      )
      const store = pairEnvironment()
      await store.getState().hydrateWorkstreams()
      runtimeRpc.callRuntimeRpc.mockClear()
      runtimeRpc.callRuntimeRpc.mockResolvedValue(got(makeWorkstream('ws_remote', { name: 'new' })))

      await store.getState().applyWorkstream('ws_remote')

      expect(runtimeRpc.callRuntimeRpc).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'env-1' },
        'workstream.get',
        { id: 'ws_remote' }
      )
      expect(store.getState().workstreamsById.ws_remote.name).toBe('new')
    })

    it('sends a mutation to the host that owns the workstream, then refetches it from there', async () => {
      const remote = makeWorkstream('ws_remote')
      runtimeRpc.callRuntimeRpc.mockImplementation(async (_target, method: string) =>
        method === 'workstream.list'
          ? { workstreams: [{ id: 'ws_remote', archivedAt: null }] }
          : got(remote)
      )
      const store = pairEnvironment()
      await store.getState().hydrateWorkstreams()
      runtimeRpc.callRuntimeRpc.mockReset()
      runtimeRpc.callRuntimeRpc.mockImplementation(async (_target, method: string) =>
        method === 'workstream.get' ? got(makeWorkstream('ws_remote', { name: 'new' })) : {}
      )
      const local = { setLiaisonEnabled: vi.fn() }
      installBridge({ ...makeBridge([]).bridge, ...local })

      await store
        .getState()
        .runWorkstreamMutation('ws_remote', 'setLiaisonEnabled', { id: 'ws_remote', enabled: true })

      const target = { kind: 'environment', environmentId: 'env-1' }
      expect(runtimeRpc.callRuntimeRpc.mock.calls).toEqual([
        [target, 'workstream.setLiaisonEnabled', { id: 'ws_remote', enabled: true }],
        [target, 'workstream.get', { id: 'ws_remote' }]
      ])
      expect(local.setLiaisonEnabled).not.toHaveBeenCalled()
      expect(store.getState().workstreamsById.ws_remote.name).toBe('new')
    })

    it('publishes the owning environment of a paired workstream and drops it on removal', async () => {
      runtimeRpc.callRuntimeRpc.mockImplementation(async (_target, method: string) =>
        method === 'workstream.list'
          ? { workstreams: [{ id: 'ws_remote', archivedAt: null }] }
          : got(makeWorkstream('ws_remote'))
      )
      installBridge(makeBridge([makeWorkstream('ws_local')]).bridge)
      const store = pairEnvironment()

      await store.getState().hydrateWorkstreams()

      expect(store.getState().workstreamOwnerEnvironmentById).toEqual({ ws_remote: 'env-1' })

      store.getState().removeWorkstreamFromStore('ws_remote')

      expect(store.getState().workstreamOwnerEnvironmentById).toEqual({})
    })

    it('does not refetch when the owning host rejects the mutation', async () => {
      const remote = makeWorkstream('ws_remote')
      runtimeRpc.callRuntimeRpc.mockImplementation(async (_target, method: string) =>
        method === 'workstream.list'
          ? { workstreams: [{ id: 'ws_remote', archivedAt: null }] }
          : got(remote)
      )
      const store = pairEnvironment()
      await store.getState().hydrateWorkstreams()
      runtimeRpc.callRuntimeRpc.mockReset()
      runtimeRpc.callRuntimeRpc.mockRejectedValue(new Error('decision_state'))

      await expect(
        store.getState().runWorkstreamMutation('ws_remote', 'ruleAdd', {
          id: 'ws_remote',
          text: 'api before web'
        })
      ).rejects.toThrow('decision_state')

      expect(runtimeRpc.callRuntimeRpc).toHaveBeenCalledTimes(1)
    })
  })
})
