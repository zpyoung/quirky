// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import type { WorkstreamRowSignal } from '@/fork-workstreams/workstream-question-selectors'

type TestState = {
  workstreams: Workstream[]
  rollups: Record<string, { needsYou: number; working: number; done: number }>
  sessions: Record<string, WorkstreamMemberSession[]>
  signals: Record<string, WorkstreamRowSignal>
  questions: Record<
    string,
    { decisions: number; liaison: number; orchestrator: number; escalations: number }
  >
  dashboardIds: string[]
  repos: Repo[]
  worktreesByRepo: Record<string, Worktree[]>
  folderWorkspaces: never[]
  collapsedGroups: Set<string>
  toggleCollapsedGroup: (key: string) => void
  openModal: (modal: string, data?: Record<string, unknown>) => void
  setActiveView: (view: string) => void
  setRightSidebarTab: (tab: string) => void
  setRightSidebarOpen: (open: boolean) => void
  openWorkstreamDashboard: (workstreamId: string) => void
}

const mocks = vi.hoisted(() => ({
  state: {},
  listeners: new Set<() => void>(),
  openModal: vi.fn(),
  setActiveView: vi.fn(),
  setRightSidebarTab: vi.fn(),
  setRightSidebarOpen: vi.fn(),
  openWorkstreamDashboard: vi.fn(),
  activateWorktreeFromSidebar: vi.fn(),
  activateStructuredAgentSessionById: vi.fn(),
  activateAndRevealWorkspace: vi.fn(),
  // useSyncExternalStore loops on a fresh snapshot each read; the real selector returns constants
  idleSignal: { kind: 'idle' } as const,
  noQuestions: { decisions: 0, liaison: 0, orchestrator: 0, escalations: 0 }
}))

vi.mock('@/store', async () => {
  const { useSyncExternalStore } = await import('react')
  const useAppStore = (selector: (state: Record<string, unknown>) => unknown) =>
    useSyncExternalStore(
      (listener) => {
        mocks.listeners.add(listener)
        return () => mocks.listeners.delete(listener)
      },
      () => selector(mocks.state)
    )
  useAppStore.getState = () => mocks.state
  return { useAppStore }
})

vi.mock('@/fork-workstreams/one-off-run-selectors', () => ({
  selectListedWorkstreams: (state: TestState) => state.workstreams
}))

vi.mock('@/fork-workstreams/workstream-selectors', () => ({
  selectActiveWorkstreams: (state: TestState) => state.workstreams,
  selectWorkstreamRollup: (state: TestState, id: string) => state.rollups[id],
  selectWorkstreamMemberSessions: (state: TestState, id: string) => state.sessions[id],
  selectWorkstreamHasDashboard: (state: TestState, id: string) => state.dashboardIds.includes(id),
  selectWorkstreamHomeHostId: (_state: TestState, ws: Workstream) => ws.home.hostId
}))

vi.mock('@/fork-workstreams/workstream-question-selectors', () => ({
  selectWorkstreamQuestions: (state: TestState, id: string) =>
    state.questions[id] ?? mocks.noQuestions,
  selectWorkstreamRowSignal: (state: TestState, ws: Workstream) =>
    state.signals[ws.id] ?? mocks.idleSignal
}))

vi.mock('@/lib/sidebar-worktree-activation', () => ({
  activateWorktreeFromSidebar: mocks.activateWorktreeFromSidebar
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
}))

vi.mock('@/lib/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionById: mocks.activateStructuredAgentSessionById
}))

import WorkstreamsSidebarSection from './WorkstreamsSidebarSection'

function repo(id: string, displayName: string): Repo {
  return { id, path: `/tmp/${id}`, displayName, badgeColor: '#336699', addedAt: 1, kind: 'git' }
}

function worktree(repoId: string, name: string): Worktree {
  return {
    id: `${repoId}::/tmp/${repoId}/${name}`,
    repoId,
    path: `/tmp/${repoId}/${name}`,
    head: 'abc',
    branch: `refs/heads/${name}`,
    isBare: false,
    isMainWorktree: false,
    displayName: name,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

const apiTree = worktree('api', 'tax-calc')
const webTree = worktree('web', 'tax-ui')
const webTree2 = worktree('web', 'tax-e2e')

function member(tree: Worktree): Workstream['members'][number] {
  return {
    hostId: 'local',
    workspaceKey: `worktree:${tree.id}`,
    ownership: 'owned',
    repoIdentity: null,
    branch: null,
    addedAt: '2026-12-01T00:00:00Z',
    addedBy: 'orchestrator'
  }
}

function workstream(): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'ACME-412 checkout tax',
    slug: 'acme-412',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 3, defaultWorkerAgent: null },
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
    members: [member(webTree), member(apiTree), member(webTree2)],
    todos: [],
    activity: []
  }
}

function session(tree: Worktree, phase: WorkstreamMemberSession['phase']): WorkstreamMemberSession {
  return {
    sessionId: `s-${tree.id}`,
    paneKey: `pane-${tree.id}`,
    workspaceKey: `worktree:${tree.id}`,
    hostId: 'local',
    label: 'session',
    agent: 'codex',
    phase
  }
}

function setState(
  workstreams: Workstream[],
  dashboardIds: string[] = [],
  signals: Record<string, WorkstreamRowSignal> = {},
  questions: TestState['questions'] = {}
): void {
  const state: TestState = {
    signals,
    questions,
    workstreams,
    rollups: { 'ws-1': { needsYou: 1, working: 2, done: 1 } },
    sessions: {
      'ws-1': [session(webTree, 'needs-you'), session(apiTree, 'done')]
    },
    repos: [repo('api', 'api'), repo('web', 'web')],
    worktreesByRepo: { api: [apiTree], web: [webTree, webTree2] },
    dashboardIds,
    folderWorkspaces: [],
    collapsedGroups: new Set<string>(),
    toggleCollapsedGroup: (key) => {
      const next = new Set(state.collapsedGroups)
      if (!next.delete(key)) {
        next.add(key)
      }
      mocks.state = { ...mocks.state, collapsedGroups: next }
      mocks.listeners.forEach((listener) => listener())
    },
    openModal: mocks.openModal,
    setActiveView: mocks.setActiveView,
    setRightSidebarTab: mocks.setRightSidebarTab,
    setRightSidebarOpen: mocks.setRightSidebarOpen,
    openWorkstreamDashboard: mocks.openWorkstreamDashboard
  }
  mocks.state = state
}

const mountedRoots: Root[] = []

async function renderSection(): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(
      <TooltipProvider>
        <WorkstreamsSidebarSection />
      </TooltipProvider>
    )
  })
  return container
}

function byTestId(container: ParentNode, id: string): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listeners.clear()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  for (const root of mountedRoots.splice(0)) {
    act(() => root.unmount())
  }
  document.body.innerHTML = ''
})

describe('WorkstreamsSidebarSection', () => {
  it('opens the new-workstream modal from the header plus button', async () => {
    setState([])
    const container = await renderSection()

    await click(byTestId(container, 'new-ws-btn')[0])

    expect(mocks.openModal).toHaveBeenCalledWith('new-workstream', {})
  })

  it('opens the archive view from the header archive button', async () => {
    setState([])
    const container = await renderSection()

    await click(container.querySelector<HTMLElement>('button[aria-label="Archived workstreams"]')!)

    expect(mocks.setActiveView).toHaveBeenCalledWith('workstreams-archive')
  })

  it('shows a muted New workstream row when there are no active workstreams', async () => {
    setState([])
    const container = await renderSection()

    const emptyRow = byTestId(container, 'workstreams-empty-row')[0]
    expect(emptyRow.textContent).toContain('New workstream')
    expect(byTestId(container, 'ws-group')).toHaveLength(0)

    await click(emptyRow)
    expect(mocks.openModal).toHaveBeenCalledWith('new-workstream', {})
  })

  it('renders the roll-up counts on the workstream header', async () => {
    setState([workstream()])
    const container = await renderSection()

    expect(byTestId(container, 'ws-rollup-needs-you')[0].textContent).toBe('?1')
    expect(byTestId(container, 'ws-rollup-working')[0].textContent).toBe('2')
    expect(byTestId(container, 'ws-rollup-done')[0].textContent).toBe('1')
  })

  it('adds liaison and orchestrator questions to the header count', async () => {
    setState(
      [workstream()],
      [],
      {},
      {
        'ws-1': { decisions: 1, liaison: 1, orchestrator: 0, escalations: 0 }
      }
    )
    const container = await renderSection()

    expect(byTestId(container, 'ws-rollup-needs-you')[0].textContent).toBe('?3')
  })

  it('groups member rows by repo and labels each with a repo chip', async () => {
    setState([workstream()])
    const container = await renderSection()

    const rows = byTestId(container, 'ws-member-row')
    const chips = byTestId(container, 'ws-member-repo-chip').map((chip) => chip.textContent)

    expect(chips).toEqual(['api', 'web', 'web'])
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('tax-calc'),
      expect.stringContaining('tax-e2e'),
      expect.stringContaining('tax-ui')
    ])
    expect(byTestId(container, 'ws-dashboard-row')).toHaveLength(1)
  })

  it('hides the orchestrator and member rows when the group is collapsed', async () => {
    setState([workstream()])
    const container = await renderSection()

    await click(byTestId(container, 'ws-toggle')[0])

    expect(byTestId(container, 'ws-member-row')).toHaveLength(0)
    expect(byTestId(container, 'ws-dashboard-row')).toHaveLength(0)
    expect(byTestId(container, 'ws-select')).toHaveLength(1)
  })

  it('selecting the header opens the orchestrator on a host without the liaison', async () => {
    setState([workstream()])
    const container = await renderSection()

    await click(byTestId(container, 'ws-select')[0])

    expect(mocks.activateWorktreeFromSidebar).toHaveBeenCalledWith('folder:home-1', 'local')
    expect(mocks.activateStructuredAgentSessionById).toHaveBeenCalledWith({
      worktreeId: 'folder:home-1',
      sessionId: 'orch-session'
    })
    expect(mocks.setRightSidebarTab).toHaveBeenCalledWith('workstream')
    expect(mocks.openWorkstreamDashboard).not.toHaveBeenCalled()
  })

  it('selecting the header opens the dashboard on a host that supports it, with the liaison on or off', async () => {
    setState([workstream()], ['ws-1'])
    const container = await renderSection()

    await click(byTestId(container, 'ws-select')[0])

    expect(mocks.openWorkstreamDashboard).toHaveBeenCalledWith('ws-1')
    expect(mocks.activateWorktreeFromSidebar).not.toHaveBeenCalled()
  })

  describe('the dashboard row', () => {
    it('reads dashboard and opens the dashboard on a capable host', async () => {
      setState([workstream()], ['ws-1'])
      const container = await renderSection()

      const row = byTestId(container, 'ws-dashboard-row')[0]
      expect(row.textContent).toContain('dashboard')
      expect(row.textContent).not.toContain('orchestrator')
      await click(row)

      expect(mocks.openWorkstreamDashboard).toHaveBeenCalledWith('ws-1')
      expect(mocks.activateStructuredAgentSessionById).not.toHaveBeenCalled()
      expect(mocks.setRightSidebarTab).not.toHaveBeenCalled()
    })

    it('reads orchestrator and steps into the orchestrator on a host without the liaison', async () => {
      setState([workstream()])
      const container = await renderSection()

      const row = byTestId(container, 'ws-dashboard-row')[0]
      expect(row.textContent).toContain('orchestrator')
      await click(row)

      expect(mocks.openWorkstreamDashboard).not.toHaveBeenCalled()
      expect(mocks.activateStructuredAgentSessionById).toHaveBeenCalledWith({
        worktreeId: 'folder:home-1',
        sessionId: 'orch-session'
      })
      expect(mocks.setRightSidebarTab).toHaveBeenCalledWith('workstream')
    })

    it('shows the count of what waits on you', async () => {
      setState([workstream()], ['ws-1'], { 'ws-1': { kind: 'needs-you', count: 2 } })
      const container = await renderSection()

      const signal = byTestId(byTestId(container, 'ws-dashboard-row')[0], 'ws-row-signal')[0]
      expect(signal.dataset.signal).toBe('needs-you')
      expect(signal.textContent).toBe('2')
      expect(signal.getAttribute('aria-label')).toBe('2 waiting on you')
    })

    it('marks a liaison that is on but not running', async () => {
      setState([workstream()], ['ws-1'], { 'ws-1': { kind: 'liaison-down' } })
      const container = await renderSection()

      const signal = byTestId(container, 'ws-row-signal')[0]
      expect(signal.dataset.signal).toBe('liaison-down')
      expect(signal.getAttribute('aria-label')).toBe('liaison not running')
    })

    it('shows a spinner while the workstream is working', async () => {
      setState([workstream()], ['ws-1'], { 'ws-1': { kind: 'working' } })
      const container = await renderSection()

      const signal = byTestId(container, 'ws-row-signal')[0]
      expect(signal.dataset.signal).toBe('working')
      expect(signal.querySelector('[data-agent-spinner]')).not.toBeNull()
    })

    it('shows nothing when the workstream is idle', async () => {
      setState([workstream()], ['ws-1'], { 'ws-1': { kind: 'idle' } })
      const container = await renderSection()

      expect(byTestId(container, 'ws-row-signal')).toHaveLength(0)
    })
  })

  it('clicking a member activates that workspace', async () => {
    setState([workstream()])
    const container = await renderSection()

    await click(byTestId(container, 'ws-member-row')[0])

    expect(mocks.activateWorktreeFromSidebar).toHaveBeenCalledWith(apiTree.id, 'local')
    expect(mocks.setRightSidebarTab).not.toHaveBeenCalled()
  })
})
