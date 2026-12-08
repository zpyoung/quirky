// Runs on plain Node, as quirkyd does: a server with no window pushes its phones from its own hooks.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../shared/runtime-session-contracts'
import { AgentHookServer } from '../agent-hooks/server'
import { QuirkyRuntimeService } from './quirky-runtime'
import type { MobileNotificationEvent } from './runtime-mobile-notification-controller'
import type { RuntimeStore } from './runtime-store-contract'

// Switched on, as it ships next: that build's host reads hookless agents' titles itself.
vi.mock('../../shared/sidebar-inputs-switch', () => ({ QUIRKY_SIDEBAR_INPUTS_IS_MAIN: true }))

const WT = 'repo-1::/tmp/worktree-a'
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'

function createHost(windowId: number | null = HEADLESS_RUNTIME_WINDOW_ID) {
  const store = {
    getRepos: () => [],
    getRepo: (id: string) =>
      id === 'repo-1' ? { id, connectionId: null, displayName: 'quirky' } : undefined,
    getSettings: () => ({ notifications: { enabled: true, agentTaskComplete: true } }),
    getWorktreeMeta: (id: string) => (id === WT ? { displayName: 'feature' } : undefined),
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [{ id: 'f1', name: 'Notes', projectGroupId: 'g1' }],
    getProjectGroups: () => [{ id: 'g1', name: 'Research' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the push path reads only these members.
  const runtime = new QuirkyRuntimeService(store as unknown as RuntimeStore)
  if (windowId !== null) {
    runtime.syncWindowGraph(windowId, { tabs: [], leaves: [] })
  }
  const server = new AgentHookServer()
  runtime.attachAgentStatusStore(server)
  const alerts: MobileNotificationEvent[] = []
  runtime.onNotificationDispatched((event) => alerts.push(event))
  const report = (
    state: 'working' | 'done' | 'waiting',
    sessionBoundary?: true,
    worktreeId = WT
  ): void =>
    server.ingestTerminalStatus({
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId,
      payload: { state, prompt: 'fix the bug', agentType: 'claude', sessionBoundary }
    })
  const agentAlerts = (): (string | undefined)[] =>
    alerts.flatMap((event) =>
      event.type === 'notification' && event.source === 'agent-task-complete'
        ? [event.agentState]
        : []
    )
  return { runtime, report, agentAlerts, alerts }
}

describe('terminal agent phone push on a headless host', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 100_000 })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('pushes a request for input at once, and never a finish or a prompt', () => {
    const { report, agentAlerts, alerts } = createHost()
    report('working')
    report('done')
    vi.advanceTimersByTime(5_000)
    report('working')
    report('waiting')
    expect(agentAlerts()).toEqual(['waiting'])
    expect(alerts[0]).toMatchObject({
      title: expect.stringContaining('Claude needs input'),
      worktreeId: WT
    })
  })

  it('pushes nothing while a desktop window owns the host: the window pushes its phones itself', () => {
    const { report, agentAlerts } = createHost(1)
    report('working')
    report('waiting')
    expect(agentAlerts()).toEqual([])
  })

  it('titles a folder workspace with its project group, as the window does', () => {
    const { report, alerts } = createHost()
    report('working', undefined, 'folder:f1')
    report('waiting', undefined, 'folder:f1')
    expect(alerts[0]).toMatchObject({ title: 'Research / Notes - Claude needs input' })
  })

  it('stays silent on a desktop whose window has not shown yet: that window seeds what it missed', () => {
    const { report, agentAlerts } = createHost(null)
    report('working')
    report('waiting')
    expect(agentAlerts()).toEqual([])
  })

  it('pushes once the desktop’s window has closed', () => {
    const { runtime, report, agentAlerts } = createHost(1)
    runtime.markGraphUnavailable(1)
    report('working')
    report('waiting')
    expect(agentAlerts()).toEqual(['waiting'])
  })
})
