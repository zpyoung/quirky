// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'

const mocks = vi.hoisted(() => ({
  state: Object.fromEntries<unknown>([]),
  activateAndRevealWorkspace: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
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
      repos: []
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
    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith(
      'folder:home-1',
      expect.anything()
    )
  })

  it('renders nothing on the workstream home or on an unrelated workspace', async () => {
    mocks.state = { ...mocks.state, activeWorkspaceKey: 'folder:home-1', activeWorktreeId: null }
    expect((await renderBreadcrumb()).querySelector('button')).toBeNull()

    mocks.state = { ...mocks.state, activeWorkspaceKey: 'worktree:wt-other' }
    expect((await renderBreadcrumb()).querySelector('button')).toBeNull()
  })
})
