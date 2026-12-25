import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  addWorkspace,
  emptySession,
  leaf
} from '../../shared/workspace-layout/workspace-layout-session.test-fixture'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/workspace-layout-load'
import { nameBasedLoadContext } from '../../shared/workspace-layout/workspace-layout-minted-ids'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import {
  catalog,
  CHAT_LAUNCH,
  fakeSessionHost,
  PROJECT,
  reviewedStartPlugin,
  WORKTREE
} from './plugin-reviewed-starts.test-support'
import { pluginSessionRuntime } from './plugin-session-runtime'
import { dispatchScopedSessionOperation, type SessionOperationMethod } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'

const PANE_KEY = `tab-1:${leaf(1)}`
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

/** One agent that was started in a terminal, whose process and tab a test then changes. */
async function startedAgent() {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-session-inspect-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const session = emptySession()
  addWorkspace(session, WORKTREE, [
    { id: 'group', tabs: [{ id: 'tab-1', leaves: [[leaf(1), 'pty-1']] }] }
  ])
  const terminal = {
    handle: 'term-1',
    worktreeId: WORKTREE,
    worktreePath: '/work/a',
    title: null,
    writable: true
  }
  const now = { listed: [terminal], fresh: [terminal], isFreshRead: true, isRunning: true }
  const closeTab = () => {
    session.tabsByWorktree[WORKTREE] = []
    session.terminalLayoutsByTabId = {}
    session.unifiedTabs = { [WORKTREE]: [] }
    session.tabGroups = { [WORKTREE]: [] }
  }
  const { host } = fakeSessionHost()
  host.call = async (method, params) => {
    switch (method) {
      case 'agent.launchReplay':
        return {
          ok: true,
          result: {
            ...CHAT_LAUNCH,
            outcome: { kind: 'terminal', handle: 'term-1', paneKey: PANE_KEY }
          }
        }
      case 'terminal.agentStatus':
        return {
          ok: true,
          result: { agentStatus: { isRunningAgent: now.isRunning, status: 'idle' } }
        }
      // Closing a sleeping pane ends no process.
      case 'terminal.close':
        now.listed = []
        closeTab()
        return { ok: true, result: { close: { ptyKilled: false } } }
      default: {
        const isFresh = JSON.stringify(params).includes('requireFreshPtyLiveness')
        return isFresh && !now.isFreshRead
          ? { ok: false, code: 'runtime_error', message: 'terminal_liveness_unavailable' }
          : { ok: true, result: { terminals: isFresh ? now.fresh : now.listed } }
      }
    }
  }
  const { isAsleep } = pluginSessionRuntime(
    // SAFETY: whether a pane is asleep is read from the saved tabs alone.
    {
      workspaceTabRecords: () =>
        loadWorkspaceLayoutWithoutReport('local', session, nameBasedLoadContext())
    } as never
  )
  const owner = sessionsOwner(
    // SAFETY: a launch without a model and an inspection read nothing else from the store.
    {
      getFolderWorkspaces: () => [],
      getSettings: () => ({ disabledTuiAgents: [] })
    } as never,
    // SAFETY: the injected host replaces every runtime use.
    {} as never,
    directory,
    { ...host, isAsleep }
  )
  const dispatch = (method: SessionOperationMethod, input: object) =>
    dispatchScopedSessionOperation(
      reviewedStartPlugin(),
      method,
      { projectKey: PROJECT, ...input },
      catalog,
      owner,
      new PluginExecutionLeaseRegistry(),
      () => {}
    )
  await dispatch('sessions.launch', {
    operationId: 'op-1',
    workspaceId: `worktree:${WORKTREE}`,
    agent: 'claude',
    prompt: 'Fix it'
  })
  return {
    now,
    inspect: () => dispatch('sessions.inspect', { sessionId: 'term-1' }),
    stop: () => dispatch('sessions.stop', { operationId: 'stop-1', sessionId: 'term-1' }),
    stopProcess: () => {
      now.listed = []
      now.fresh = []
    },
    sleep: () => {
      session.sleepingAgentSessionsByPaneKey = {
        [PANE_KEY]: {
          paneKey: PANE_KEY,
          tabId: 'tab-1',
          worktreeId: WORKTREE,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'provider-1' },
          prompt: '',
          state: 'done',
          capturedAt: 1,
          updatedAt: 1,
          origin: 'worktree-sleep'
        }
      }
    },
    closeTab
  }
}

it('says an agent whose pane resumes it is asleep, and only while nothing runs there', async () => {
  const { inspect, sleep, stopProcess, closeTab } = await startedAgent()
  sleep()
  expect(await inspect()).toMatchObject({ found: true, state: 'idle' })

  stopProcess()
  expect(await inspect()).toMatchObject({ found: true, state: 'ended', asleep: true })

  closeTab()
  expect(await inspect()).not.toHaveProperty('asleep')
})

it('stops a sleeping agent by closing its pane', async () => {
  const { now, inspect, stop, sleep } = await startedAgent()
  sleep()
  now.fresh = []
  expect(await stop()).toEqual({ status: 'stopped' })
  expect(await inspect()).not.toHaveProperty('asleep')
})

it('never calls a sleeping agent stopped while a pane it could not find still resumes it', async () => {
  const { stop, sleep, stopProcess, closeTab } = await startedAgent()
  sleep()
  stopProcess()
  await expect(stop()).rejects.toThrow('Close that terminal, then try again.')

  closeTab()
  expect(await stop()).toEqual({ status: 'stopped' })
})

it('calls an agent ended without a word on sleep once it left its shell', async () => {
  const { now, inspect, sleep } = await startedAgent()
  sleep()
  now.isRunning = false
  // Past the time in which a starting agent isn't detected yet.
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000)
  const answer = await inspect()
  expect(answer).toMatchObject({ state: 'ended' })
  expect(answer).not.toHaveProperty('asleep')
})

it('takes no agent as ended from a listing that misses it', async () => {
  const { now, inspect } = await startedAgent()
  now.listed = []
  expect(await inspect()).toMatchObject({ state: 'idle' })

  now.fresh = []
  expect(await inspect()).toMatchObject({ state: 'ended' })

  now.isFreshRead = false
  await expect(inspect()).rejects.toThrow('terminal_liveness_unavailable')
})
