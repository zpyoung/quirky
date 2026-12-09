// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Todo, Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import WorkstreamPanel from './WorkstreamPanel'
import { useWorkstreamActivityItems } from './workstream-activity-item'

type MockFn = ReturnType<typeof vi.fn>

const UI_WORKER_PANE = 'tab-ui:5a1e0c4e-7b3d-4f2a-8c61-9d0e2f4b6a18'

const mocks = vi.hoisted(
  (): {
    state: Record<string, unknown>
    sessions: unknown[]
    openModal: MockFn
    openFile: MockFn
    runWorkstreamMutation: MockFn
    openWorkstreamDashboard: MockFn
    liaisonCapable: boolean
    activateAndRevealWorkspace: MockFn
    revealTerminalPane: MockFn
  } => ({
    state: {},
    sessions: [],
    openModal: vi.fn(),
    openFile: vi.fn(),
    runWorkstreamMutation: vi.fn(),
    openWorkstreamDashboard: vi.fn(),
    liaisonCapable: true,
    activateAndRevealWorkspace: vi.fn(),
    revealTerminalPane: vi.fn()
  })
)

vi.mock('@/store', () => {
  const useAppStore = (selector: (state: Record<string, unknown>) => unknown) =>
    selector(mocks.state)
  useAppStore.getState = () => mocks.state
  return { useAppStore }
})

vi.mock('@/fork-workstreams/workstream-selectors', async () => {
  const { buildWorkstreamDiversion } =
    await import('../../../../shared/fork-workstreams/workstream-sidebar-diversion')
  return {
    selectWorkstreamIdForWorkspace: (
      state: { workstreamsById: Record<string, Workstream> },
      hostId: string,
      workspaceKey: string
    ) =>
      Array.from(buildWorkstreamDiversion(Object.values(state.workstreamsById), hostId)).find(
        ([key]) => key === workspaceKey
      )?.[1] ?? null,
    selectWorkstreamMemberSessions: () => mocks.sessions,
    selectWorkstreamHomeHostId: (_state: unknown, ws: Workstream) => ws.home.hostId,
    selectWorkstreamLiaisonCapable: () => mocks.liaisonCapable
  }
})

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
}))

vi.mock('@/lib/reveal-terminal-pane', () => ({ revealTerminalPane: mocks.revealTerminalPane }))

function todo(id: string, state: Todo['state'], ownerSessionId: string | null = null): Todo {
  return {
    id,
    text: `Todo ${id}`,
    state,
    ownerSessionId,
    createdBy: 'orchestrator',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z'
  }
}

function workstream(): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'ACME-412 checkout tax',
    slug: 'acme-412-checkout-tax',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: {
      provider: 'jira',
      key: 'ACME-412',
      url: 'https://example.test/ACME-412',
      title: 'Charge sales tax at checkout'
    },
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: 'folder:home-1', folderPath: '/ws/home-1' },
    orchestrator: {
      agent: 'claude',
      model: 'opus',
      agentSessionId: 'sess-orch',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members: [
      {
        hostId: 'local',
        workspaceKey: 'worktree:wt-a',
        ownership: 'owned',
        repoIdentity: 'github.com/acme/web',
        branch: 'acme-412-web',
        addedAt: '2026-12-01T00:00:00.000Z',
        addedBy: 'orchestrator'
      }
    ],
    todos: [
      todo('t1', 'done'),
      todo('t2', 'done'),
      todo('t3', 'in-progress', UI_WORKER_PANE),
      todo('t4', 'in-progress'),
      todo('t5', 'open')
    ],
    activity: []
  }
}

function setState(activeWorktreeId: string | null, activeWorkspaceKey: string | null): void {
  mocks.sessions = [
    {
      sessionId: 'sess-orch',
      paneKey: 'tab-home:0b7c9d2e-3a41-4e5f-9c68-1f2d3e4a5b6c',
      workspaceKey: 'folder:home-1',
      hostId: 'local',
      label: 'Orchestrator chat',
      agent: 'claude',
      phase: 'working'
    },
    {
      sessionId: UI_WORKER_PANE,
      paneKey: UI_WORKER_PANE,
      workspaceKey: 'worktree:wt-a',
      hostId: 'local',
      label: 'tax-ui',
      agent: 'codex',
      phase: 'needs-you'
    }
  ]
  mocks.state = {
    workstreamsById: { 'ws-1': workstream() },
    liveWorkerCountById: { 'ws-1': 3 },
    pendingAsksByPaneKey: {
      [UI_WORKER_PANE]: [{ status: 'pending' }]
    },
    activeWorktreeId,
    activeWorkspaceKey,
    activeWorkspaceExecutionHostId: 'local',
    openModal: mocks.openModal,
    openFile: mocks.openFile,
    runWorkstreamMutation: mocks.runWorkstreamMutation,
    openWorkstreamDashboard: mocks.openWorkstreamDashboard
  }
}

function setLiaisonEnabledInState(enabled: boolean): void {
  const current = workstream()
  mocks.state = {
    ...mocks.state,
    workstreamsById: {
      'ws-1': { ...current, settings: { ...current.settings, liaisonEnabled: enabled } }
    }
  }
}

const mountedRoots: Root[] = []

async function render(node: React.ReactNode): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(<TooltipProvider>{node}</TooltipProvider>)
  })
  return container
}

function buttonByText(container: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find((candidate) =>
    candidate.textContent?.includes(text)
  )
  if (!button) {
    throw new Error(`Button not found: ${text}`)
  }
  return button
}

function ActivityItemIds(): React.JSX.Element {
  return (
    <div data-testid="ids">
      {useWorkstreamActivityItems()
        .map((item) => item.id)
        .join(',')}
    </div>
  )
}

describe('WorkstreamPanel', () => {
  beforeEach(() => {
    setState('wt-a', 'worktree:wt-a')
    mocks.openModal.mockReset()
    mocks.openFile.mockReset()
    mocks.runWorkstreamMutation.mockReset().mockResolvedValue({})
    mocks.openWorkstreamDashboard.mockReset()
    mocks.liaisonCapable = true
    mocks.activateAndRevealWorkspace.mockReset().mockReturnValue({ primaryTabId: null })
    mocks.revealTerminalPane.mockReset().mockReturnValue(true)
  })

  afterEach(async () => {
    await act(async () => {
      for (const root of mountedRoots.splice(0)) {
        root.unmount()
      }
    })
    document.body.innerHTML = ''
  })

  it('shows the worker usage and tracker line in the header', async () => {
    const container = await render(<WorkstreamPanel />)

    expect(container.textContent).toContain('ACME-412 checkout tax')
    expect(container.textContent).toContain('Workers 3 of 4')
    expect(container.textContent).toContain('ACME-412 · Charge sales tax at checkout')
  })

  it('opens the linked Quirky issue on the issues page of the home project group', async () => {
    const openIssuesPage = vi.fn()
    const selectIssue = vi.fn()
    const base = workstream()
    mocks.state = {
      ...mocks.state,
      openIssuesPage,
      selectIssue,
      workstreamsById: {
        'ws-1': {
          ...base,
          tracker: { provider: 'quirky', key: 'QRK-3', url: '', title: 'Link the issue' },
          home: { ...base.home, projectGroupId: 'group-1' }
        }
      }
    }
    const container = await render(<WorkstreamPanel />)

    await act(async () => {
      buttonByText(container, 'QRK-3 · Link the issue').click()
    })

    expect(selectIssue).toHaveBeenCalledWith(expect.any(String), 'QRK-3')
    expect(openIssuesPage).toHaveBeenCalledWith({ target: { group: 'group-1' } })
  })

  it('shows todo progress and a waiting-on-you todo for an owner with a pending ask', async () => {
    const container = await render(<WorkstreamPanel />)

    expect(container.textContent).toContain('2 of 5')
    expect(
      container.querySelector('button[aria-label="Todo t3"]')?.getAttribute('data-todo-visual')
    ).toBe('waiting-on-you')
  })

  it('toggles a todo done through runWorkstreamMutation', async () => {
    const container = await render(<WorkstreamPanel />)

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Todo t5"]')?.click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'todoUpdate', {
      id: 'ws-1',
      todoId: 't5',
      state: 'done'
    })
  })

  it('adds a todo through runWorkstreamMutation', async () => {
    const container = await render(<WorkstreamPanel />)
    await act(async () => {
      buttonByText(container, 'Add a todo for the orchestrator').click()
    })
    const input = container.querySelector<HTMLInputElement>('input')
    if (!input) {
      throw new Error('Add input not shown')
    }

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        'Link the PRs'
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'todoAdd', {
      id: 'ws-1',
      text: 'Link the PRs'
    })
  })

  it('lists the orchestrator once and each worker session with its needs-you state', async () => {
    const container = await render(<WorkstreamPanel />)

    expect(container.textContent).toContain('Sessions2')
    expect(container.textContent).not.toContain('Orchestrator chat')
    expect(buttonByText(container, 'tax-ui').textContent).toContain('needs you')
    expect(buttonByText(container, 'tax-ui').textContent).toContain('web · Codex')
  })

  it('reveals a worker session pane when its row is clicked', async () => {
    const container = await render(<WorkstreamPanel />)

    await act(async () => {
      buttonByText(container, 'tax-ui').click()
    })

    expect(mocks.revealTerminalPane).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-a', tabId: 'tab-ui' })
    )
  })

  it('opens a context doc in the home folder editor', async () => {
    const container = await render(<WorkstreamPanel />)

    await act(async () => {
      buttonByText(container, 'plan.md').click()
    })

    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith('folder:home-1', undefined)
    expect(mocks.openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/ws/home-1/plan.md',
        relativePath: 'plan.md',
        worktreeId: 'folder:home-1',
        mode: 'edit'
      })
    )
  })

  it('turns the liaison on and then opens the dashboard', async () => {
    const container = await render(<WorkstreamPanel />)

    await act(async () => {
      buttonByText(container, 'Turn on liaison').click()
    })

    expect(mocks.runWorkstreamMutation).toHaveBeenCalledWith('ws-1', 'setLiaisonEnabled', {
      id: 'ws-1',
      enabled: true
    })
    expect(mocks.openWorkstreamDashboard).toHaveBeenCalledWith('ws-1')
    expect(mocks.runWorkstreamMutation.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.openWorkstreamDashboard.mock.invocationCallOrder[0]
    )
  })

  it('keeps the dashboard closed and shows an error when turning the liaison on fails', async () => {
    mocks.runWorkstreamMutation.mockRejectedValue(new Error('refused'))
    const container = await render(<WorkstreamPanel />)

    await act(async () => {
      buttonByText(container, 'Turn on liaison').click()
    })

    expect(mocks.openWorkstreamDashboard).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Couldn’t turn on the liaison')
  })

  it('hides the turn-on control once the liaison is on', async () => {
    setLiaisonEnabledInState(true)

    const container = await render(<WorkstreamPanel />)

    expect(container.textContent).not.toContain('Turn on liaison')
  })

  it('hides the turn-on control when the owning host cannot run the liaison', async () => {
    mocks.liaisonCapable = false

    const container = await render(<WorkstreamPanel />)

    expect(container.textContent).not.toContain('Turn on liaison')
  })

  it('opens the close-workstream modal with the workstream id', async () => {
    const container = await render(<WorkstreamPanel />)

    await act(async () => {
      buttonByText(container, 'Close workstream').click()
    })

    expect(mocks.openModal).toHaveBeenCalledWith('close-workstream', { workstreamId: 'ws-1' })
  })
})

describe('useWorkstreamActivityItems', () => {
  afterEach(async () => {
    await act(async () => {
      for (const root of mountedRoots.splice(0)) {
        root.unmount()
      }
    })
    document.body.innerHTML = ''
  })

  it('offers the Workstream tab for a member workspace', async () => {
    setState('wt-a', 'worktree:wt-a')

    const container = await render(<ActivityItemIds />)

    expect(container.textContent).toBe('workstream')
  })

  it('offers the Workstream tab for the home folder', async () => {
    setState('folder:home-1', 'folder:home-1')

    const container = await render(<ActivityItemIds />)

    expect(container.textContent).toBe('workstream')
  })

  it('hides the Workstream tab for a workspace outside every workstream', async () => {
    setState('wt-other', 'worktree:wt-other')

    const container = await render(<ActivityItemIds />)

    expect(container.textContent).toBe('')
  })
})
