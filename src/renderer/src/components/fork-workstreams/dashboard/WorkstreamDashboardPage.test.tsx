// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Decision,
  WorkstreamLiaison
} from '../../../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  const sessions: WorkstreamMemberSession[] = []
  return {
    state,
    listeners: new Set<() => void>(),
    setActiveView: vi.fn(),
    openStandingRules: vi.fn(),
    openDecisionDetail: vi.fn(),
    runWorkstreamMutation: vi.fn(),
    openWorkstreamOrchestrator: vi.fn((..._args: unknown[]) => undefined),
    referenceDetails: vi.fn((..._args: unknown[]) => ({})),
    chatProps: vi.fn(),
    rollup: { needsYou: 0, working: 0, done: 0 },
    sessions
  }
})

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

vi.mock('../WorkstreamsSidebarSection', () => ({
  openWorkstreamOrchestrator: (...args: unknown[]) => mocks.openWorkstreamOrchestrator(...args)
}))

import WorkstreamDashboardPage from './WorkstreamDashboardPage'

const LIAISON_SESSION = 'liaison-session'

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
      agentSessionId: 'orch-session',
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

function setState(ws: Workstream | null, extra: Record<string, unknown> = {}): void {
  mocks.state = {
    activeWorkstreamDashboardId: ws ? ws.id : 'gone',
    workstreamsById: ws ? { [ws.id]: ws } : {},
    pendingAsksByPaneKey: {},
    unifiedTabsByWorktree: {
      'folder:home-1': [
        {
          id: `structured-agent-session-${LIAISON_SESSION}`,
          entityId: LIAISON_SESSION,
          worktreeId: 'folder:home-1',
          groupId: 'group-1',
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          executionHostId: 'local',
          label: 'Liaison'
        }
      ]
    },
    repos: [],
    worktreesByRepo: {},
    folderWorkspaces: [],
    setActiveView: mocks.setActiveView,
    setRightSidebarOpen: vi.fn(),
    setRightSidebarTab: vi.fn(),
    openStandingRules: mocks.openStandingRules,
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
    root.render(<WorkstreamDashboardPage />)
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
  mocks.runWorkstreamMutation.mockResolvedValue({})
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
})

describe('WorkstreamDashboardPage', () => {
  it('shows the header, status strip, liaison chat and the four cards by default', async () => {
    setState(workstream())
    const container = await renderPage()

    expect(byTestId(container, 'dashboard-header')[0].textContent).toContain('ACME-412')
    expect(byTestId(container, 'dashboard-header')[0].textContent).toContain('Liaison on')
    expect(byTestId(container, 'dashboard-status-strip')).toHaveLength(1)
    expect(byTestId(container, 'decisions-card')).toHaveLength(1)
    expect(byTestId(container, 'progress-card')).toHaveLength(1)
    expect(byTestId(container, 'team-card')).toHaveLength(1)
    expect(byTestId(container, 'delivery-card')).toHaveLength(1)
    expect(byTestId(container, 'liaison-down-banner')).toHaveLength(0)
    expect(byTestId(container, 'chat-session')).toHaveLength(1)
    expect(mocks.chatProps).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: `structured-agent-session-${LIAISON_SESSION}`,
        sessionId: LIAISON_SESSION,
        groupId: 'group-1',
        isVisible: true
      })
    )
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

  it('shows a hint instead of the cards when nothing exists yet', async () => {
    setState(workstream({ todos: [], members: [], decisions: [] }))
    const container = await renderPage()

    expect(byTestId(container, 'dashboard-empty-hint')).toHaveLength(1)
    expect(byTestId(container, 'decisions-card')).toHaveLength(0)
    expect(byTestId(container, 'chat-session')).toHaveLength(1)
  })

  it('opens a paired record’s orchestrator on its owning environment, not the home host it serialized', async () => {
    setState(workstream(), { workstreamOwnerEnvironmentById: { 'ws-1': 'env-1' } })
    const container = await renderPage()

    const open = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Open orchestrator'
    )
    await act(async () => {
      open?.click()
    })

    expect(mocks.openWorkstreamOrchestrator).toHaveBeenCalledTimes(1)
    expect(mocks.openWorkstreamOrchestrator.mock.calls[0][0]).toMatchObject({
      home: { hostId: 'runtime:env-1', workspaceKey: 'folder:home-1' }
    })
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

  it('falls back to the terminal view when the workstream is unknown', async () => {
    setState(null)
    const container = await renderPage()

    expect(byTestId(container, 'workstream-dashboard')).toHaveLength(0)
    expect(mocks.setActiveView).toHaveBeenCalledWith('terminal')
  })
})
