// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'

const mocks = vi.hoisted(() => ({
  state: Object.fromEntries<unknown>([]),
  openWorkstreamHome: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

vi.mock('./workstream-home-navigation', () => ({
  openWorkstreamHome: mocks.openWorkstreamHome
}))

import { WorkstreamBreadcrumb } from './WorkstreamBreadcrumb'

function workstream(): Workstream {
  return {
    id: 'ws_a',
    schemaVersion: 1,
    name: 'Checkout tax',
    slug: 'checkout-tax',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/checkout-tax',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: 'folder:home-1', folderPath: '/ws/checkout-tax' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members: [
      {
        hostId: 'local',
        workspaceKey: 'worktree:wt-alpha',
        ownership: 'owned',
        repoIdentity: 'github.com/acme/alpha',
        branch: null,
        addedAt: '2026-12-01T00:00:00.000Z',
        addedBy: 'orchestrator'
      }
    ],
    todos: [],
    activity: []
  }
}

const mountedRoots: Root[] = []

async function renderBreadcrumb(): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(<WorkstreamBreadcrumb />)
  })
  return container
}

describe('WorkstreamBreadcrumb', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.state = {
      workstreamsById: { ws_a: workstream() },
      activeWorkspaceKey: 'worktree:wt-alpha',
      activeWorktreeId: 'wt-alpha',
      activeWorkspaceExecutionHostId: null,
      repos: [],
      unifiedTabsByWorktree: {},
      groupsByWorktree: {},
      activeGroupIdByWorktree: {}
    }
  })

  afterEach(async () => {
    await act(async () => {
      for (const root of mountedRoots.splice(0)) {
        root.unmount()
      }
    })
    document.body.innerHTML = ''
  })

  it('shows the workstream and repo for a member workspace and opens the home on click', async () => {
    const container = await renderBreadcrumb()

    const chip = container.querySelector('button')
    expect(chip?.textContent).toContain('Checkout tax')
    expect(chip?.textContent).toContain('/ alpha')
    await act(async () => {
      chip?.click()
    })
    expect(mocks.openWorkstreamHome).toHaveBeenCalledWith(expect.objectContaining({ id: 'ws_a' }))
  })

  it('keeps the breadcrumb on a paired host whose record serialized its own local host', async () => {
    mocks.state = {
      ...mocks.state,
      workstreamOwnerEnvironmentById: { ws_a: 'env-1' },
      activeWorkspaceExecutionHostId: 'runtime:env-1'
    }
    const container = await renderBreadcrumb()

    const chip = container.querySelector('button')
    expect(chip?.textContent).toContain('Checkout tax')
    expect(chip?.textContent).toContain('/ alpha')
    await act(async () => {
      chip?.click()
    })
    expect(mocks.openWorkstreamHome).toHaveBeenCalledWith(expect.objectContaining({ id: 'ws_a' }))
  })

  it('shows nothing for a paired workstream’s member while another host is selected', async () => {
    mocks.state = {
      ...mocks.state,
      workstreamOwnerEnvironmentById: { ws_a: 'env-1' },
      activeWorkspaceExecutionHostId: 'local'
    }

    expect((await renderBreadcrumb()).querySelector('button')).toBeNull()
  })

  it('renders nothing on the workstream home or on an unrelated workspace', async () => {
    mocks.state = { ...mocks.state, activeWorkspaceKey: 'folder:home-1', activeWorktreeId: null }
    expect((await renderBreadcrumb()).querySelector('button')).toBeNull()

    mocks.state = { ...mocks.state, activeWorkspaceKey: 'worktree:wt-other' }
    expect((await renderBreadcrumb()).querySelector('button')).toBeNull()
  })

  describe('on the orchestrator chat', () => {
    function orchestratorFocused(liaisonEnabled: boolean, focusedTabEntityId = 'session-1'): void {
      const base = workstream()
      mocks.state = {
        ...mocks.state,
        workstreamsById: {
          ws_a: {
            ...base,
            settings: { ...base.settings, liaisonEnabled },
            orchestrator: { ...base.orchestrator, agentSessionId: 'session-1' }
          }
        },
        activeWorkspaceKey: 'folder:home-1',
        activeWorktreeId: null,
        unifiedTabsByWorktree: {
          'folder:home-1': [
            {
              id: 'tab-chat',
              groupId: 'g1',
              contentType: 'agent-session',
              agentSessionAgent: 'claude',
              entityId: focusedTabEntityId
            }
          ]
        },
        groupsByWorktree: { 'folder:home-1': [{ id: 'g1', activeTabId: 'tab-chat' }] },
        activeGroupIdByWorktree: { 'folder:home-1': 'g1' }
      }
    }

    it('links back to the dashboard as "<workstream> / Orchestrator" when the liaison is on', async () => {
      orchestratorFocused(true)
      const container = await renderBreadcrumb()

      const chip = container.querySelector('button')
      expect(chip?.textContent).toContain('Checkout tax')
      expect(chip?.textContent).toContain('/ Orchestrator')
      await act(async () => {
        chip?.click()
      })
      expect(mocks.openWorkstreamHome).toHaveBeenCalledWith(expect.objectContaining({ id: 'ws_a' }))
    })

    it('renders nothing without the liaison or when another chat is focused', async () => {
      orchestratorFocused(false)
      expect((await renderBreadcrumb()).querySelector('button')).toBeNull()

      orchestratorFocused(true, 'session-other')
      expect((await renderBreadcrumb()).querySelector('button')).toBeNull()
    })
  })
})
