// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Decision,
  WorkstreamLiaison
} from '../../../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../../../shared/structured-agent-session-projection'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import type { WorktreeCardPrDisplay } from '@/components/sidebar/worktree-card-pr-display'
import { TooltipProvider } from '@/components/ui/tooltip'

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  const sessions: WorkstreamMemberSession[] = []
  const journalItems: unknown[] = []
  const branch: { review: WorktreeCardPrDisplay | null } = { review: null }
  return {
    state,
    listeners: new Set<() => void>(),
    setActiveView: vi.fn(),
    openStandingRules: vi.fn(),
    openModal: vi.fn(),
    openDecisionDetail: vi.fn(),
    runWorkstreamMutation: vi.fn(),
    setWorkstreamDashboardTab: vi.fn(),
    focusWorkstreamHome: vi.fn((..._args: unknown[]) => true),
    openDoc: vi.fn(),
    sendMessage: vi.fn(),
    callConsult: vi.fn(),
    callRuntimeRpc: vi.fn(),
    consultServed: { value: false },
    journalItems,
    referenceDetails: vi.fn((..._args: unknown[]) => ({})),
    branch,
    chatProps: vi.fn(),
    rollup: { needsYou: 0, working: 0, done: 0 },
    sessions
  }
})

vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callRuntimeRpc: mocks.callRuntimeRpc
}))

vi.mock('@/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
      useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener)
          return () => mocks.listeners.delete(listener)
        },
        () => selector(mocks.state)
      )
  }
})

vi.mock('@/fork-workstreams/workstream-selectors', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  selectWorkstreamRollup: () => mocks.rollup,
  selectWorkstreamMemberSessions: () => mocks.sessions
}))

vi.mock('@/components/chat/session/ChatSession', () => ({
  ChatSession: (props: Record<string, unknown>) => {
    mocks.chatProps(props)
    return <div data-testid="chat-session" />
  }
}))

vi.mock('@/components/sidebar/use-workspace-reference-details', () => ({
  useWorkspaceReferenceDetails: (...args: unknown[]) => mocks.referenceDetails(...args)
}))

vi.mock('./use-member-branch-review', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useMemberBranchReviews: (targets: readonly unknown[]) => targets.map(() => mocks.branch.review)
}))

vi.mock('@/components/native-chat/use-structured-agent-session-read', () => ({
  useStructuredAgentSessionRead: () => ({ state: { items: mocks.journalItems, fence: 4 } })
}))

vi.mock('@/runtime/structured-agent-session-host-capability', async (importOriginal) => {
  const { AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY } =
    await import('../../../../../shared/consult/consult-capability')
  const original = await importOriginal<Record<string, unknown>>()
  return {
    ...original,
    useStructuredAgentSessionHostCapability: (_target: unknown, capability: string) =>
      capability === AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY && mocks.consultServed.value
  }
})

vi.mock('@/components/chat/consult/consult-call', () => ({
  callConsult: (...args: unknown[]) => mocks.callConsult(...args)
}))

vi.mock('@/components/native-chat/structured-agent-session-message-sender', () => ({
  sendStructuredAgentSessionMessage: (...args: unknown[]) => mocks.sendMessage(...args)
}))

vi.mock('../workstream-home-navigation', () => ({
  focusWorkstreamHome: (...args: unknown[]) => mocks.focusWorkstreamHome(...args)
}))

vi.mock('../workstream-context-docs', () => ({
  CONTEXT_DOCS: [
    { doc: 'brief', fileName: 'brief.md' },
    { doc: 'plan', fileName: 'plan.md' },
    { doc: 'log', fileName: 'log.md' }
  ],
  openDoc: (...args: unknown[]) => mocks.openDoc(...args)
}))

import WorkstreamDashboardPage from './WorkstreamDashboardPage'

const LIAISON_SESSION = 'liaison-session'
const ORCHESTRATOR_SESSION = 'orch-session'

function liaison(state: WorkstreamLiaison['state']): WorkstreamLiaison {
  return {
    agent: 'claude',
    model: null,
    agentSessionId: LIAISON_SESSION,
    providerSessionId: null,
    runId: 'run-1',
    state,
    restarts: []
  }
}

function decision(number: number, overrides: Partial<Decision> = {}): Decision {
  return {
    id: `dec_${number}`,
    number,
    question: `Question ${number}?`,
    options: [{ id: 'yes', label: 'Yes' }],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'settled',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: {
      by: 'liaison',
      optionId: 'yes',
      text: null,
      precedentId: 'dec_0',
      reopened: false,
      at: '2026-12-03T11:02:00.000Z'
    },
    history: [],
    retired: false,
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T11:02:00.000Z',
    ...overrides
  }
}

function workstream(overrides: Partial<Workstream> = {}): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'ACME-412 checkout tax',
    slug: 'acme-412',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    archivedAt: null,
    tracker: { provider: 'jira', key: 'ACME-412', url: '', title: 'Checkout tax' },
    branchBase: 'you/acme-412-checkout-tax',
    settings: { workerCap: 3, defaultWorkerAgent: null, liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:home-1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: ORCHESTRATOR_SESSION,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members: [],
    todos: [
      {
        id: 't1',
        text: 'Rate lookup service',
        state: 'done',
        ownerSessionId: null,
        createdBy: 'orchestrator',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 't2',
        text: 'Tax row in order summary',
        state: 'open',
        ownerSessionId: null,
        createdBy: 'orchestrator',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      }
    ],
    activity: [],
    liaison: liaison('running'),
    decisions: [decision(1)],
    rules: [],
    ...overrides
  }
}

function sessionTab(sessionId: string, label: string): Record<string, unknown> {
  return {
    id: `structured-agent-session-${sessionId}`,
    entityId: sessionId,
    worktreeId: 'folder:home-1',
    groupId: 'group-1',
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    executionHostId: 'local',
    label
  }
}

function setState(ws: Workstream | null, extra: Record<string, unknown> = {}): void {
  mocks.state = {
    activeWorkstreamDashboardId: ws ? ws.id : 'gone',
    workstreamsById: ws ? { [ws.id]: ws } : {},
    stalledWorkersById: {},
    workstreamDashboardTab: 'dashboard',
    setWorkstreamDashboardTab: mocks.setWorkstreamDashboardTab,
    runtimeStatusByEnvironmentId: new Map(),
    pendingAsksByPaneKey: {},
    tabsByWorktree: {},
    agentStatusByPaneKey: {},
    retainedAgentsByPaneKey: {},
    migrationUnsupportedByPtyId: {},
    runtimeAgentOrchestrationByPaneKey: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: {},
    runtimePaneTitlesByTabId: {},
    acknowledgedAgentsByPaneKey: {},
    agentStatusEpoch: 1,
    unifiedTabsByWorktree: {
      'folder:home-1': [
        sessionTab(LIAISON_SESSION, 'Liaison'),
        sessionTab(ORCHESTRATOR_SESSION, 'Orchestrator')
      ]
    },
    repos: [],
    worktreesByRepo: {},
    folderWorkspaces: [],
    setActiveView: mocks.setActiveView,
    setRightSidebarOpen: vi.fn(),
    setRightSidebarTab: vi.fn(),
    openStandingRules: mocks.openStandingRules,
    openModal: mocks.openModal,
    openDecisionDetail: mocks.openDecisionDetail,
    runWorkstreamMutation: mocks.runWorkstreamMutation,
    ...extra
  }
}

const mountedRoots: Root[] = []

async function renderPage(): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(
      <TooltipProvider>
        <WorkstreamDashboardPage />
      </TooltipProvider>
    )
  })
  return container
}

function byTestId(container: ParentNode, id: string): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listeners.clear()
  mocks.rollup = { needsYou: 0, working: 2, done: 1 }
  mocks.sessions = []
  mocks.journalItems = []
  mocks.branch.review = null
  mocks.consultServed.value = false
  mocks.callConsult.mockResolvedValue({})
  mocks.runWorkstreamMutation.mockResolvedValue({})
  mocks.callRuntimeRpc.mockReset().mockResolvedValue(null)
  mocks.sendMessage.mockReturnValue({
    clientMessageId: 'msg-1',
    outcome: Promise.resolve('recorded')
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      workstreams: {
        list: vi.fn(),
        get: vi.fn(),
        onChanged: vi.fn()
      }
    }
  })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  for (const root of mountedRoots.splice(0)) {
    act(() => root.unmount())
  }
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('WorkstreamDashboardPage', () => {
  it('opens on the Dashboard tab with the summary, cards, docs and the docked composer', async () => {
    setState(workstream())
    const container = await renderPage()

    expect(byTestId(container, 'dashboard-header')[0].textContent).toContain('ACME-412')
    expect(byTestId(container, 'dashboard-header')[0].textContent).toContain('Liaison on')
    const tabs = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'))
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Dashboard', 'Liaison', 'Orchestrator'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(byTestId(container, 'liaison-summary-card')).toHaveLength(1)
    expect(byTestId(container, 'dashboard-status-strip')).toHaveLength(1)
    expect(byTestId(container, 'decisions-card')).toHaveLength(1)
    expect(byTestId(container, 'progress-card')).toHaveLength(1)
    expect(byTestId(container, 'team-card')).toHaveLength(1)
    expect(byTestId(container, 'delivery-card')).toHaveLength(1)
    expect(byTestId(container, 'workstream-docs-card')).toHaveLength(1)
    expect(byTestId(container, 'docked-composer')).toHaveLength(1)
    expect(byTestId(container, 'liaison-down-banner')).toHaveLength(0)
    expect(byTestId(container, 'chat-session')).toHaveLength(0)
  })

  it('counts down to the worker’s deadline and clears it when kept open', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'))
    const ws = workstream()
    setState(ws)
    mocks.sessions = [
      {
        sessionId: 'worker-a',
        paneKey: 'worker-pane',
        workspaceKey: ws.home.workspaceKey,
        hostId: 'local',
        label: 'Tax worker',
        agent: 'claude',
        phase: 'done'
      }
    ]
    let kept = false
    mocks.callRuntimeRpc.mockImplementation(async (_target, method) => {
      switch (method) {
        case 'orchestration.workerKeepOpen':
          kept = true
          return { autoClose: { kept } }
        case 'orchestration.workerAutoClose':
          return kept
            ? { autoClose: { kept } }
            : { autoClose: { kept, closesAt: '2026-12-09T10:01:30.000Z' } }
        default:
          return null
      }
    })
    const container = await renderPage()
    const worker = byTestId(container, 'team-worker')[0]
    expect(worker.textContent).toContain('Closes in 1:30')

    await act(() => vi.advanceTimersByTimeAsync(1_000))
    expect(worker.textContent).toContain('Closes in 1:29')

    await act(async () => {
      const keep = Array.from(worker.querySelectorAll('button')).find(
        (button) => button.textContent === 'Keep open'
      )
      keep?.click()
    })
    expect(worker.textContent).not.toContain('Closes in')
    expect(worker.textContent).toContain('Allow auto-close')
  })

  it('renders the liaison chat on the Liaison tab', async () => {
    setState(workstream(), { workstreamDashboardTab: 'liaison' })
    const container = await renderPage()

    expect(byTestId(container, 'chat-session')).toHaveLength(1)
    expect(byTestId(container, 'dashboard-overview')).toHaveLength(0)
    expect(mocks.chatProps).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: `structured-agent-session-${LIAISON_SESSION}`,
        sessionId: LIAISON_SESSION,
        groupId: 'group-1',
        isVisible: true
      })
    )
  })

  it('renders the orchestrator chat on the Orchestrator tab', async () => {
    setState(workstream(), { workstreamDashboardTab: 'orchestrator' })
    const container = await renderPage()

    expect(byTestId(container, 'chat-session')).toHaveLength(1)
    expect(mocks.chatProps).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: `structured-agent-session-${ORCHESTRATOR_SESSION}`,
        sessionId: ORCHESTRATOR_SESSION
      })
    )
  })

  it('shows a question dot on the tab whose chat has an open ask', async () => {
    const paneKey = structuredAgentSessionPaneKey(
      structuredAgentSessionTabId(LIAISON_SESSION),
      LIAISON_SESSION
    )
    setState(workstream(), {
      pendingAsksByPaneKey: {
        [paneKey]: [{ askId: 'ask-1', paneKey, status: 'pending', spec: null, partial: {} }]
      }
    })
    const container = await renderPage()

    expect(byTestId(container, 'liaison-tab-question')).toHaveLength(1)
    expect(byTestId(container, 'orchestrator-tab-question')).toHaveLength(0)
  })

  it('switches tabs through the store when a trigger is chosen', async () => {
    setState(workstream())
    const container = await renderPage()

    const liaisonTab = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'))[1]
    await act(async () => {
      liaisonTab.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0, ctrlKey: false })
      )
    })

    expect(mocks.setWorkstreamDashboardTab).toHaveBeenCalledWith('liaison')
  })

  it('opens the Orchestrator tab from the Team card', async () => {
    setState(workstream())
    const container = await renderPage()

    await act(async () => {
      byTestId(container, 'team-orchestrator')[0].querySelector('button')!.click()
    })

    expect(mocks.setWorkstreamDashboardTab).toHaveBeenCalledWith('orchestrator')
  })

  it('marks the Orchestrator tab with a dot only while it is restarting or stopped', async () => {
    setState(workstream())
    expect(byTestId(await renderPage(), 'orchestrator-tab-dot')).toHaveLength(0)

    setState(workstream({ orchestrator: { ...workstream().orchestrator, state: 'restarting' } }))
    const restarting = await renderPage()
    expect(byTestId(restarting, 'orchestrator-tab-dot')[0].dataset.state).toBe('restarting')
  })

  it('shows the latest liaison reply above the composer and opens the Liaison tab from it', async () => {
    mocks.journalItems = [
      {
        itemId: 'old',
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Older reply' }]
        }
      },
      {
        itemId: 'user',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hold the UI PR' }] }
      },
      {
        itemId: 'new',
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'API is merged. Two decisions need you.' }]
        }
      }
    ]
    setState(workstream())
    const container = await renderPage()

    const reply = byTestId(container, 'composer-latest-reply')[0]
    expect(reply.textContent).toContain('API is merged. Two decisions need you.')
    expect(reply.textContent).not.toContain('Older reply')
    await act(async () => {
      reply.querySelector('button')!.click()
    })

    expect(mocks.setWorkstreamDashboardTab).toHaveBeenCalledWith('liaison')
  })

  it('sends the docked composer text to the liaison session only and clears it once recorded', async () => {
    setState(workstream())
    const container = await renderPage()

    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="docked-composer-input"]'
    )!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        ' the reconnect test landed, drop that risk '
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(mocks.sendMessage).toHaveBeenCalledTimes(1)
    expect(mocks.sendMessage.mock.calls[0][0]).toMatchObject({
      sessionId: LIAISON_SESSION,
      text: 'the reconnect test landed, drop that risk'
    })
    expect(input.value).toBe('')
  })

  it('routes @@ mentions and /debate to consult only when the host serves consults', async () => {
    const submit = async (input: HTMLInputElement, text: string): Promise<void> => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
    }
    mocks.consultServed.value = true
    setState(workstream())
    const served = await renderPage()
    const input = served.querySelector<HTMLInputElement>('[data-testid="docked-composer-input"]')!

    await submit(input, '@@neon is the retry budget right?')
    await submit(input, '/debate @@neon 2 cache invalidation')

    expect(mocks.sendMessage).not.toHaveBeenCalled()
    expect(mocks.callConsult.mock.calls.map(([call]) => call)).toEqual([
      expect.objectContaining({
        sessionId: LIAISON_SESSION,
        fence: 4,
        method: 'agentSession.consult.ownerSend',
        fields: { leadSessionId: LIAISON_SESSION, text: '@@neon is the retry budget right?' }
      }),
      expect.objectContaining({
        method: 'agentSession.consult.debate.start',
        fields: {
          leadSessionId: LIAISON_SESSION,
          peer: { kind: 'name', name: 'neon' },
          rounds: 2,
          topic: 'cache invalidation'
        }
      })
    ])
    expect(input.value).toBe('')

    await submit(input, '/debate @@neon')
    expect(mocks.callConsult).toHaveBeenCalledTimes(2)
    expect(input.value).toBe('/debate @@neon')
    expect(served.querySelector('[role="alert"]')?.textContent).toContain('Use /debate')

    act(() => mountedRoots.splice(0).forEach((root) => root.unmount()))
    mocks.consultServed.value = false
    const older = await renderPage()
    await submit(
      older.querySelector<HTMLInputElement>('[data-testid="docked-composer-input"]')!,
      '@@neon is the retry budget right?'
    )

    expect(mocks.callConsult).toHaveBeenCalledTimes(2)
    expect(mocks.sendMessage.mock.calls[0][0]).toMatchObject({
      text: '@@neon is the retry budget right?'
    })
  })

  it('keeps the typed text and says so when the host does not take the message', async () => {
    mocks.sendMessage.mockReturnValue({
      clientMessageId: 'msg-1',
      outcome: Promise.resolve('returned')
    })
    setState(workstream())
    const container = await renderPage()

    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="docked-composer-input"]'
    )!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'hi')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(input.value).toBe('hi')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Not sent')
  })

  it('opens a workstream doc from the docs card', async () => {
    setState(workstream())
    const container = await renderPage()

    const plan = container.querySelector<HTMLElement>('[data-doc="plan"]')!
    await act(async () => {
      plan.click()
    })

    expect(mocks.openDoc).toHaveBeenCalledWith(expect.objectContaining({ id: 'ws-1' }), 'plan.md')
  })

  it('highlights the needs-you count and lists waiting decisions first', async () => {
    setState(
      workstream({
        decisions: [
          decision(1),
          decision(2, { state: 'waiting-on-you', settlement: null }),
          decision(3, { state: 'waiting-on-you', settlement: null })
        ]
      })
    )
    const container = await renderPage()

    const needsYou = container.querySelector<HTMLElement>('[data-stat="needs-you"]')!
    expect(needsYou.dataset.highlight).toBe('true')
    expect(needsYou.textContent).toContain('2')
    expect(byTestId(container, 'decisions-waiting-badge')[0].textContent).toContain('2 waiting')
    const states = byTestId(container, 'decision-row').map((row) => row.dataset.decisionState)
    expect(states).toEqual(['waiting-on-you', 'waiting-on-you', 'settled'])
  })

  it('opens the decision detail from a settled row', async () => {
    setState(workstream())
    const container = await renderPage()

    const row = byTestId(container, 'decision-row')[0]
    expect(row.textContent).toContain('→ Yes')
    await act(async () => {
      row.querySelector('button')!.click()
    })

    expect(mocks.openDecisionDetail).toHaveBeenCalledWith('ws-1', 'dec_1')
  })

  it('shows the banner with Restart when the liaison is on but stopped', async () => {
    setState(workstream({ liaison: liaison('stopped') }))
    const container = await renderPage()

    const banner = byTestId(container, 'liaison-down-banner')[0]
    expect(banner).toBeDefined()
    await act(async () => {
      banner.querySelector('button')!.click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'setLiaisonEnabled', {
      id: 'ws-1',
      enabled: true
    })
  })

  it('shows the red stamp, Restart and an Orchestrator link instead of the composer while the liaison is down', async () => {
    setState(
      workstream({
        liaison: liaison('stopped'),
        liaisonSummaries: [
          {
            version: 1,
            whereThingsStand: 'API merged',
            next: 'Open the UI PR',
            risks: '',
            reason: 'first-report',
            writtenAt: '2026-12-03T09:00:00.000Z'
          }
        ],
        liaisonSummarySeenVersion: 1
      })
    )
    const container = await renderPage()

    expect(byTestId(container, 'summary-stamp')[0].dataset.stamp).toBe('stale')
    expect(byTestId(container, 'docked-composer-input')).toHaveLength(0)
    const down = byTestId(container, 'docked-composer-down')[0]
    const buttons = Array.from(down.querySelectorAll('button'))
    await act(async () => {
      buttons.find((button) => button.textContent === 'Restart liaison')!.click()
    })
    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'setLiaisonEnabled', {
      id: 'ws-1',
      enabled: true
    })
    await act(async () => {
      buttons.find((button) => button.textContent === 'Orchestrator')!.click()
    })
    expect(mocks.setWorkstreamDashboardTab).toHaveBeenCalledWith('orchestrator')
    expect(mocks.sendMessage).not.toHaveBeenCalled()
  })

  it('labels the Liaison tab and offers Restart on the Liaison tab while the liaison is down', async () => {
    setState(workstream({ liaison: liaison('stopped') }), { workstreamDashboardTab: 'liaison' })
    const container = await renderPage()

    const tabs = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'))
    expect(tabs[1].textContent).toBe('Liaison · not running')
    expect(byTestId(container, 'chat-session')).toHaveLength(1)
    const strip = byTestId(container, 'liaison-chat-down')[0]
    await act(async () => {
      strip.querySelector('button')!.click()
    })
    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'setLiaisonEnabled', {
      id: 'ws-1',
      enabled: true
    })
  })

  it('keeps the same tabs with the liaison off: Turn on, escalation cards and no summary', async () => {
    setState(
      workstream({
        settings: { workerCap: 3, defaultWorkerAgent: null, liaisonEnabled: false },
        decisions: [decision(2, { state: 'waiting-on-you', settlement: null })]
      })
    )
    const container = await renderPage()

    const tabs = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'))
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Dashboard',
      'Liaison · off',
      'Orchestrator'
    ])
    expect(byTestId(container, 'liaison-summary-card')).toHaveLength(0)
    expect(byTestId(container, 'escalation-card')).toHaveLength(1)
    expect(byTestId(container, 'liaison-down-banner')).toHaveLength(0)
    expect(byTestId(container, 'docked-composer-input')).toHaveLength(0)
    const turnOn = Array.from(
      byTestId(container, 'docked-composer-off')[0].querySelectorAll('button')
    )[0]
    await act(async () => {
      turnOn.click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'setLiaisonEnabled', {
      id: 'ws-1',
      enabled: true
    })
  })

  it('shows the off notice with Turn on on the Liaison tab while the liaison is off', async () => {
    setState(
      workstream({ settings: { workerCap: 3, defaultWorkerAgent: null, liaisonEnabled: false } }),
      { workstreamDashboardTab: 'liaison' }
    )
    const container = await renderPage()

    expect(byTestId(container, 'chat-session')).toHaveLength(0)
    const notice = byTestId(container, 'liaison-off-notice')[0]
    await act(async () => {
      notice.querySelector('button')!.click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'setLiaisonEnabled', {
      id: 'ws-1',
      enabled: true
    })
  })

  it('shows a hint instead of the cards when nothing exists yet', async () => {
    setState(workstream({ todos: [], members: [], decisions: [] }))
    const container = await renderPage()

    expect(byTestId(container, 'dashboard-empty-hint')).toHaveLength(1)
    expect(byTestId(container, 'decisions-card')).toHaveLength(0)
    expect(byTestId(container, 'workstream-docs-card')).toHaveLength(1)
    expect(byTestId(container, 'docked-composer')).toHaveLength(1)
  })

  it('opens the home folder on the owning environment, not the home host the record serialized', async () => {
    setState(workstream(), { workstreamOwnerEnvironmentById: { 'ws-1': 'env-1' } })
    const container = await renderPage()

    const open = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Open folder'
    )
    await act(async () => {
      open?.click()
    })

    expect(mocks.focusWorkstreamHome).toHaveBeenCalledTimes(1)
    expect(mocks.focusWorkstreamHome.mock.calls[0][0]).toMatchObject({
      hostId: 'runtime:env-1',
      workspaceKey: 'folder:home-1'
    })
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (button) => button.textContent === 'Open orchestrator'
      )
    ).toBe(false)
  })

  it('opens the close dialog for this workstream from the header', async () => {
    setState(workstream())
    const container = await renderPage()

    const close = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Close workstream…'
    )
    await act(async () => {
      close?.click()
    })

    expect(mocks.openModal).toHaveBeenCalledWith('close-workstream', { workstreamId: 'ws-1' })
  })

  it('marks the todo a waiting decision refers to as waiting on you', async () => {
    setState(
      workstream({
        todos: [
          {
            id: 't2',
            text: 'Tax row in order summary',
            state: 'in-progress',
            ownerSessionId: 'sess-ui',
            createdBy: 'orchestrator',
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z'
          }
        ],
        decisions: [
          decision(2, {
            state: 'waiting-on-you',
            settlement: null,
            refs: { todoIds: ['t2'], workerSessionIds: [] }
          })
        ]
      })
    )
    const container = await renderPage()

    const box = container.querySelector<HTMLElement>(
      'button[aria-label="Tax row in order summary"]'
    )
    expect(box?.dataset.todoVisual).toBe('waiting-on-you')
  })

  it('reads review checks for a delivery row as soon as the card shows', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delivery row reads only `id` and `repoId` from a worktree.
    const worktree = { id: 'repo-1::/tmp/wt', repoId: 'repo-1' } as Worktree
    setState(
      workstream({
        members: [
          {
            hostId: 'local',
            workspaceKey: `worktree:${worktree.id}`,
            ownership: 'owned',
            repoIdentity: 'repo-1',
            branch: 'feature',
            addedAt: '2026-12-01T00:00:00Z',
            addedBy: 'orchestrator'
          }
        ]
      }),
      { worktreesByRepo: { 'repo-1': [worktree] } }
    )
    await renderPage()

    expect(mocks.referenceDetails).toHaveBeenCalledWith(worktree, undefined, null, true)
  })

  it('shows waiting decisions as answerable cards under the banner while the liaison is down', async () => {
    setState(
      workstream({
        liaison: liaison('stopped'),
        decisions: [
          decision(1),
          decision(2, {
            state: 'waiting-on-you',
            settlement: null,
            options: [
              { id: 'yes', label: 'Yes' },
              { id: 'no', label: 'No' }
            ]
          })
        ]
      })
    )
    const container = await renderPage()

    const cards = byTestId(container, 'escalation-card')
    expect(cards).toHaveLength(1)
    expect(cards[0].textContent).toContain('Question 2?')
    const no = Array.from(cards[0].querySelectorAll('button')).find(
      (button) => button.textContent === 'No'
    )
    await act(async () => {
      no?.click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'decisionAnswer', {
      id: 'ws-1',
      decisionId: 'dec_2',
      optionId: 'no'
    })
  })

  it('shows no escalation cards while the liaison is running', async () => {
    setState(
      workstream({
        decisions: [decision(2, { state: 'waiting-on-you', settlement: null })]
      })
    )
    const container = await renderPage()

    expect(byTestId(container, 'escalation-card')).toHaveLength(0)
  })

  it('lists a withdrawn worker decision as withdrawn, without precedent copy or Reopen', async () => {
    setState(
      workstream({
        decisions: [
          decision(4, {
            retired: true,
            source: { kind: 'worker-escalation', workerSessionId: 'sess-1', requestId: 'req-1' },
            settlement: {
              by: 'liaison',
              optionId: null,
              text: 'Withdrawn: the worker resolved it',
              precedentId: null,
              reopened: false,
              at: '2026-12-03T11:02:00.000Z'
            }
          })
        ]
      })
    )
    const container = await renderPage()

    const row = byTestId(container, 'decision-row')[0]
    expect(row.textContent).toContain('Withdrawn — the worker resolved it')
    expect(row.textContent).not.toContain('from your answer')
    expect(row.textContent).not.toContain('→')
    expect(row.querySelector('button')?.textContent).toBe('Details')
  })

  it('counts a draft PR found on the member branch and passes it as the primary review', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delivery row reads only `id` and `repoId` from a worktree.
    const worktree = { id: 'repo-1::/tmp/wt', repoId: 'repo-1' } as Worktree
    mocks.branch.review = {
      provider: 'github',
      number: 42,
      title: 'Tax rows',
      state: 'draft',
      url: 'https://github.com/acme/shop/pull/42',
      status: 'success'
    }
    setState(
      workstream({
        members: [
          {
            hostId: 'local',
            workspaceKey: `worktree:${worktree.id}`,
            ownership: 'owned',
            repoIdentity: 'repo-1',
            branch: 'feature',
            addedAt: '2026-12-01T00:00:00Z',
            addedBy: 'orchestrator'
          }
        ]
      }),
      { worktreesByRepo: { 'repo-1': [worktree] } }
    )
    const container = await renderPage()

    const row = byTestId(container, 'delivery-row')[0]
    expect(row.textContent).not.toContain('no PR yet')
    expect(row.textContent).toContain('Reviews: 1')
    expect(mocks.referenceDetails).toHaveBeenCalledWith(
      worktree,
      undefined,
      mocks.branch.review,
      true
    )
  })

  it('falls back to the terminal view when the workstream is unknown', async () => {
    setState(null)
    const container = await renderPage()

    expect(byTestId(container, 'workstream-dashboard')).toHaveLength(0)
    expect(mocks.setActiveView).toHaveBeenCalledWith('terminal')
  })
})
