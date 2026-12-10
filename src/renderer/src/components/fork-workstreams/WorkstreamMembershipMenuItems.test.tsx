// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Member, Workstream } from '../../../../shared/fork-workstreams/workstream-types'

type TestState = { workstreams: Workstream[] }

const mocks = vi.hoisted(() => {
  const state: { workstreams: Workstream[] } = { workstreams: [] }
  const bridge: unknown = null
  return { state, bridge, toastError: vi.fn() }
})

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector(mocks.state)
}))

vi.mock('@/fork-workstreams/one-off-run-selectors', () => ({
  selectListedWorkstreams: (state: TestState) => state.workstreams,
  selectActiveOneOffByWorkspace: () => undefined
}))

vi.mock('@/fork-workstreams/workstream-selectors', () => ({
  selectActiveWorkstreams: (state: TestState) => state.workstreams,
  selectWorkstreamIdForWorkspace: (state: TestState, hostId: string, workspaceKey: string) =>
    state.workstreams.find((workstream) =>
      workstream.members.some(
        (entry) => entry.hostId === hostId && entry.workspaceKey === workspaceKey
      )
    )?.id ?? null
}))

vi.mock('@/fork-workstreams/workstreams-bridge-access', () => ({
  getWorkstreamsBridge: () => mocks.bridge
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

vi.mock('@/components/ui/dropdown-menu', async () => {
  const React_ = await import('react')
  const passthrough = ({ children }: { children?: React.ReactNode }) =>
    React_.createElement(React_.Fragment, null, children)
  const item = ({ children, onSelect }: { children?: React.ReactNode; onSelect?: () => void }) =>
    React_.createElement('button', { type: 'button', onClick: onSelect }, children)
  return {
    DropdownMenuItem: item,
    DropdownMenuSeparator: () => null,
    DropdownMenuSub: passthrough,
    DropdownMenuSubContent: passthrough,
    DropdownMenuSubTrigger: ({ children }: { children?: React.ReactNode }) =>
      React_.createElement('div', { 'data-testid': 'sub-trigger' }, children)
  }
})

vi.mock('@/components/ui/context-menu', async () => {
  const React_ = await import('react')
  const passthrough = ({ children }: { children?: React.ReactNode }) =>
    React_.createElement(React_.Fragment, null, children)
  return {
    ContextMenu: passthrough,
    ContextMenuTrigger: passthrough,
    ContextMenuContent: passthrough,
    ContextMenuItem: ({
      children,
      onSelect
    }: {
      children?: React.ReactNode
      onSelect?: () => void
    }) => React_.createElement('button', { type: 'button', onClick: onSelect }, children)
  }
})

import {
  WorkstreamMemberContextMenu,
  WorkstreamMembershipMenuItems,
  WorkstreamMembershipScope
} from './WorkstreamMembershipMenuItems'

const KEY = 'worktree:repo::/tmp/repo/feature' as const

function workstream(id: string, name: string, members: Member[] = []): Workstream {
  return {
    id,
    schemaVersion: 1,
    name,
    slug: id,
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 3, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: `folder:${id}-home`, folderPath: `/tmp/${id}` },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members,
    todos: [],
    activity: []
  }
}

function memberOf(ownership: Member['ownership']): Member {
  return {
    hostId: 'local',
    workspaceKey: KEY,
    ownership,
    repoIdentity: null,
    branch: null,
    addedAt: '2026-12-01T00:00:00Z',
    addedBy: 'user'
  }
}

function makeBridge(): {
  attachMember: ReturnType<typeof vi.fn>
  detachMember: ReturnType<typeof vi.fn>
} {
  return {
    attachMember: vi.fn().mockResolvedValue(undefined),
    detachMember: vi.fn().mockResolvedValue(undefined)
  }
}

const mountedRoots: Root[] = []

async function renderMenu(
  ui: React.ReactNode = <WorkstreamMembershipMenuItems />
): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(<WorkstreamMembershipScope workspaceKey={KEY}>{ui}</WorkstreamMembershipScope>)
  })
  return container
}

function buttonByText(text: string): HTMLButtonElement {
  const match = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) => button.textContent?.trim() === text
  )
  if (!match) {
    throw new Error(`Button not found: ${text}`)
  }
  return match
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

beforeEach(() => {
  mocks.toastError.mockReset()
})

afterEach(() => {
  for (const root of mountedRoots.splice(0)) {
    act(() => root.unmount())
  }
  document.body.innerHTML = ''
  mocks.bridge = null
})

describe('WorkstreamMembershipMenuItems', () => {
  it('offers the active workstreams to a free workspace and attaches the chosen one', async () => {
    const bridge = makeBridge()
    mocks.bridge = bridge
    mocks.state = { workstreams: [workstream('ws-1', 'Alpha'), workstream('ws-2', 'Beta')] }
    await renderMenu()

    expect(document.body.querySelector('[data-testid="sub-trigger"]')?.textContent).toBe(
      'Add to workstream'
    )
    expect(buttonByText('Alpha')).toBeTruthy()
    await click(buttonByText('Beta'))

    expect(bridge.attachMember).toHaveBeenCalledWith({
      id: 'ws-2',
      hostId: 'local',
      workspaceKey: KEY
    })
  })

  it('detaches an attached member without asking for confirmation', async () => {
    const bridge = makeBridge()
    mocks.bridge = bridge
    mocks.state = { workstreams: [workstream('ws-1', 'Alpha', [memberOf('attached')])] }
    await renderMenu()

    expect(document.body.querySelector('[data-testid="sub-trigger"]')).toBeNull()
    await click(buttonByText('Remove from Alpha'))

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(bridge.detachMember).toHaveBeenCalledWith({
      id: 'ws-1',
      hostId: 'local',
      workspaceKey: KEY
    })
  })

  it('asks before detaching an owned member and keeps the worktree wording in the dialog', async () => {
    const bridge = makeBridge()
    mocks.bridge = bridge
    mocks.state = { workstreams: [workstream('ws-1', 'Alpha', [memberOf('owned')])] }
    await renderMenu()

    await click(buttonByText('Remove from Alpha'))

    expect(bridge.detachMember).not.toHaveBeenCalled()
    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain('Remove from Alpha?')
    expect(dialog?.textContent).toContain('The worktree is kept')

    await click(buttonByText('Remove from workstream'))

    expect(bridge.detachMember).toHaveBeenCalledWith({
      id: 'ws-1',
      hostId: 'local',
      workspaceKey: KEY
    })
  })

  it('does not detach when the owned-member confirmation is cancelled', async () => {
    const bridge = makeBridge()
    mocks.bridge = bridge
    mocks.state = { workstreams: [workstream('ws-1', 'Alpha', [memberOf('owned')])] }
    await renderMenu()

    await click(buttonByText('Remove from Alpha'))
    await click(buttonByText('Cancel'))

    expect(bridge.detachMember).not.toHaveBeenCalled()
  })

  it('toasts the refusal reason when attaching fails', async () => {
    const bridge = makeBridge()
    bridge.attachMember.mockRejectedValue(
      Object.assign(new Error('refused'), { data: { reason: 'workspace_in_other_workstream' } })
    )
    mocks.bridge = bridge
    mocks.state = { workstreams: [workstream('ws-1', 'Alpha')] }
    await renderMenu()

    await click(buttonByText('Alpha'))

    expect(mocks.toastError).toHaveBeenCalledWith('Could not add to workstream', {
      description: 'This workspace already belongs to another workstream.'
    })
  })

  it('renders nothing when the bridge is absent', async () => {
    mocks.bridge = null
    mocks.state = { workstreams: [workstream('ws-1', 'Alpha')] }
    const container = await renderMenu()

    expect(container.innerHTML).toBe('')
  })

  it('renders nothing when the runtime bridge cannot attach or detach', async () => {
    mocks.bridge = { list: vi.fn(), get: vi.fn(), onChanged: vi.fn() }
    mocks.state = { workstreams: [workstream('ws-1', 'Alpha')] }
    const container = await renderMenu()

    expect(container.innerHTML).toBe('')
  })
})

describe('WorkstreamMemberContextMenu', () => {
  it('removes an attached member through the row menu', async () => {
    const bridge = makeBridge()
    mocks.bridge = bridge
    mocks.state = { workstreams: [workstream('ws-1', 'Alpha', [memberOf('attached')])] }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mountedRoots.push(root)
    await act(async () => {
      root.render(
        <WorkstreamMemberContextMenu workspaceKey={KEY} hostId="local">
          <button type="button">row</button>
        </WorkstreamMemberContextMenu>
      )
    })

    await click(buttonByText('Remove from workstream'))

    expect(bridge.detachMember).toHaveBeenCalledWith({
      id: 'ws-1',
      hostId: 'local',
      workspaceKey: KEY
    })
  })

  it('leaves the row untouched when the bridge is absent', async () => {
    mocks.bridge = null
    mocks.state = { workstreams: [] }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mountedRoots.push(root)
    await act(async () => {
      root.render(
        <WorkstreamMemberContextMenu workspaceKey={KEY} hostId="local">
          <button type="button">row</button>
        </WorkstreamMemberContextMenu>
      )
    })

    expect(container.innerHTML).toBe('<button type="button">row</button>')
  })
})
