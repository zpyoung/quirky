import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import './store-pty-dispatcher-mock-fixture'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import {
  LEAF,
  PANE_KEY,
  answerRuntimeRpc,
  leafLayout,
  reportAgent,
  resetSleepDoubles,
  seedSleepStore
} from './store-sleep-fixture'
import { makeRuntimeOwnedWorktree } from './store-test-helpers'
import { WT1, worktreeAt } from './store-workspace-scenario-fixture'

const mockApi = createStoreCascadesMockApi()

// The audit's case: one repo id + path published by both an SSH host and a managed runtime.
function seedTwin(ptyIds: string[]) {
  const store = seedSleepStore({
    ptyIds,
    tab: { title: 'Codex', ptyId: ptyIds[0] ?? null },
    layout: leafLayout(ptyIds[0]),
    state: {
      worktreesByRepo: {
        repo1: [
          worktreeAt(WT1, { hostId: 'ssh:ssh-1' }),
          makeRuntimeOwnedWorktree({ id: WT1, repoId: 'repo1', path: '/path/wt1' }, 'runtime-1')
        ]
      }
    }
  })
  reportAgent(store, PANE_KEY, {
    state: 'done',
    prompt: 'resume target',
    at: 2000,
    startedAt: 1000,
    session: 'target-session'
  })
  return store
}

type Store = ReturnType<typeof seedTwin>

const runtimeCallsFor = (method: string): unknown[] =>
  mockApi.runtimeEnvironments.call.mock.calls
    .map((call: unknown[]) => call[0])
    .filter((args) => JSON.stringify(args).includes(`"method":"${method}"`))

const onRuntime = (selector: string) => expect.objectContaining({ selector })

const sleep = (store: Store) =>
  store.getState().shutdownWorktreeTerminals(WT1, { keepIdentifiers: true })

const resumeOrigin = (store: Store) =>
  store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]?.origin

const hibernate = (store: Store, ptyId: string, expectedRuntimePtyId?: string) =>
  store.getState().shutdownCompletedAgentPaneForHibernation(WT1, {
    paneKey: PANE_KEY,
    tabId: 'tab-1',
    leafId: LEAF,
    ptyId,
    ...(expectedRuntimePtyId ? { expectedRuntimePtyId } : {})
  })

describe('sleeping a worktree published by an SSH host and a runtime twin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSleepDoubles(mockApi)
  })

  it('sends the sleep to the runtime the PTY names, and clears bindings only after it succeeds', async () => {
    const store = seedTwin(['remote:runtime-1@@pty-1'])
    let releaseSleep: () => void = () => {}
    const sleepGate = new Promise<void>((resolve) => {
      releaseSleep = resolve
    })
    let bindingsDuringSleep: string[] | undefined
    answerRuntimeRpc(mockApi, async ({ method }) => {
      if (method !== 'terminal.sleep') {
        return undefined
      }
      bindingsDuringSleep = store.getState().ptyIdsByTabId['tab-1']
      await sleepGate
      return { stopped: 1, stoppedPtyIds: ['pty-1'], livePtyIds: [], postStopVerified: true }
    })

    const sleeping = sleep(store)
    await vi.waitFor(() => expect(bindingsDuringSleep).toBeDefined())
    expect(bindingsDuringSleep).toEqual(['remote:runtime-1@@pty-1'])
    expect(resumeOrigin(store)).toBe('live')
    releaseSleep()
    await sleeping

    expect(runtimeCallsFor('terminal.sleep')).toEqual([onRuntime('runtime-1')])
    expect(mockApi.pty.kill).not.toHaveBeenCalled()
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([])
    expect(resumeOrigin(store)).toBe('worktree-sleep')
  })

  it('keeps bindings and writes no resume record when the runtime sleep fails', async () => {
    const store = seedTwin(['remote:runtime-1@@pty-1'])
    answerRuntimeRpc(mockApi, ({ method }) => {
      if (method === 'terminal.sleep') {
        throw new Error('runtime unreachable')
      }
      return undefined
    })

    await expect(sleep(store)).rejects.toThrow('runtime unreachable')

    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual(['remote:runtime-1@@pty-1'])
    expect(resumeOrigin(store)).toBe('live')
  })

  it('kills an SSH PTY through its own host and asks no runtime', async () => {
    const store = seedTwin(['ssh:ssh-1@@pty-1'])

    await sleep(store)

    expect(runtimeCallsFor('terminal.sleep')).toEqual([])
    expect(mockApi.pty.kill).toHaveBeenCalledWith('ssh:ssh-1@@pty-1', { keepHistory: true })
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([])
  })

  it.each([
    ['a remote PTY that names no runtime', ['remote:pty-1']],
    ['no bound PTY at all', []],
    ['PTYs split across two runtimes', ['remote:runtime-1@@pty-1', 'remote:runtime-2@@pty-2']]
  ])('refuses, leaving bindings and resume records untouched, for %s', async (_label, ptyIds) => {
    const store = seedTwin(ptyIds)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(sleep(store)).rejects.toThrow('ambiguous_terminal_owner')

    expect(runtimeCallsFor('terminal.sleep')).toEqual([])
    expect(mockApi.pty.kill).not.toHaveBeenCalled()
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual(ptyIds)
    expect(resumeOrigin(store)).toBe('live')
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('hibernating a completed agent pane in a twin-published worktree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSleepDoubles(mockApi)
    answerRuntimeRpc(mockApi, ({ method }) =>
      method === 'terminal.stopExact'
        ? { stoppedPtyIds: ['pty-1'], livePtyIds: ['pty-1'], postStopVerified: true }
        : undefined
    )
  })

  it('stops the pane on the runtime its PTY names', async () => {
    const store = seedTwin(['remote:runtime-1@@pty-1'])

    await hibernate(store, 'remote:runtime-1@@pty-1', 'pty-1')

    expect(runtimeCallsFor('terminal.stopExact')).toEqual([onRuntime('runtime-1')])
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([])
    expect(resumeOrigin(store)).toBe('worktree-sleep')
  })

  it.each([
    ['a remote PTY with no host stop to run', 'remote:runtime-1@@pty-1', undefined],
    ['a remote PTY that names no runtime', 'remote:pty-1', 'pty-1']
  ])('refuses %s without touching bindings', async (_label, ptyId, expectedRuntimePtyId) => {
    const store = seedTwin([ptyId])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(hibernate(store, ptyId, expectedRuntimePtyId)).rejects.toThrow(
      'ambiguous_terminal_owner'
    )

    expect(runtimeCallsFor('terminal.stopExact')).toEqual([])
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([ptyId])
    expect(resumeOrigin(store)).toBe('live')
    warn.mockRestore()
  })
})
