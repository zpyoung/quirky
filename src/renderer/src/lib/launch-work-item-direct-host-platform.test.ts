import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import type { SshConnectionState } from '../../../shared/ssh-types'
import type * as TuiAgentStartupModule from '@/lib/tui-agent-startup'

const mocks = vi.hoisted(() => {
  // Why declared: an inferred literal `'darwin'` would reject the other client platforms.
  const mutable: { clientPlatform: NodeJS.Platform; store: Record<string, unknown> } = {
    clientPlatform: 'darwin',
    store: {}
  }
  return {
    ...mutable,
    toastError: vi.fn(),
    createWorktree: vi.fn(),
    activateAndRevealWorktree: vi.fn()
  }
})

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.store } }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, message: vi.fn() } }))
vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorktree: mocks.activateAndRevealWorktree
}))
vi.mock('@/lib/ensure-hooks-confirmed', () => ({
  ensureHooksApproved: vi.fn().mockResolvedValue({ decision: 'run' })
}))
vi.mock('@/lib/launch-work-item-direct-preflight', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveDirectSetupDecision: vi.fn().mockResolvedValue({ kind: 'resolved', decision: 'inherit' })
}))
vi.mock('@/lib/agent-detection-target-inventory', () => ({
  ensureDetectedAgentsForRepo: vi.fn().mockResolvedValue(['claude']),
  ensureDetectedAgentsForNewWorktree: vi.fn().mockResolvedValue(['claude'])
}))
vi.mock('@/lib/agent-session-launch-plan', () => ({
  planAgentSessionLaunch: vi.fn(() => ({ route: 'terminal' }))
}))
vi.mock('@/lib/agent-launch-prompt-delivery', () => ({
  deliverLaunchPromptToAgentTab: vi.fn(),
  seedNativeChatLaunchDraftForAgentTab: vi.fn()
}))
vi.mock('@/lib/new-workspace', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  get CLIENT_PLATFORM() {
    return mocks.clientPlatform
  }
}))
vi.mock('@/lib/tui-agent-startup', async () => {
  const actual = await vi.importActual<typeof TuiAgentStartupModule>('@/lib/tui-agent-startup')
  return { ...actual, buildAgentDraftLaunchPlan: vi.fn(actual.buildAgentDraftLaunchPlan) }
})

import { launchWorkItemDirect } from './launch-work-item-direct'
import { buildAgentDraftLaunchPlan } from '@/lib/tui-agent-startup'

function runtimeStatus(hostPlatform?: NodeJS.Platform): RuntimeEnvironmentStatus {
  return {
    checkedAt: 1,
    status: {
      runtimeId: 'rt',
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      ...(hostPlatform ? { hostPlatform } : {})
    }
  }
}

function sshState(remotePlatform: 'linux' | 'darwin'): SshConnectionState {
  return { targetId: 'box', status: 'connected', error: null, reconnectAttempt: 0, remotePlatform }
}

type HostCase = {
  name: string
  client: NodeJS.Platform
  repo: { path: string; connectionId?: string; executionHostId?: string }
  ssh?: Map<string, SshConnectionState>
  runtime?: Map<string, RuntimeEnvironmentStatus>
  expected: NodeJS.Platform
}

function setStore(hostCase: HostCase): void {
  mocks.clientPlatform = hostCase.client
  mocks.store = {
    repos: [{ id: 'repo-1', displayName: 'Repo', addedAt: 1, ...hostCase.repo }],
    activeRepoId: null,
    activeWorktreeId: null,
    projects: [],
    projectGroups: [],
    folderWorkspaces: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    settings: { defaultTuiAgent: 'claude', disabledTuiAgents: [], agentCmdOverrides: {} },
    sshConnectionStates: hostCase.ssh ?? new Map(),
    sshStateByEnvironment: new Map(),
    runtimeStatusByEnvironmentId: hostCase.runtime ?? new Map(),
    createWorktree: mocks.createWorktree,
    updateWorktreeMeta: vi.fn().mockResolvedValue(undefined),
    setSidebarOpen: vi.fn()
  }
}

function startLinearIssue(): Promise<boolean> {
  return launchWorkItemDirect({
    repoId: 'repo-1',
    launchSource: 'task_page',
    openModalFallback: vi.fn(),
    agentOverride: 'claude',
    item: {
      type: 'issue',
      number: null,
      title: 'Ship it',
      url: 'https://linear.app/acme/issue/ENG-1/ship-it',
      linearIdentifier: 'ENG-1'
    }
  })
}

const HOST_CASES: HostCase[] = [
  {
    name: 'macOS client -> paired Linux Quirky server',
    client: 'darwin',
    repo: { path: '/srv/repo', executionHostId: 'runtime:linux-box' },
    runtime: new Map([['linux-box', runtimeStatus('linux')]]),
    expected: 'linux'
  },
  {
    name: 'macOS client -> Linux SSH host',
    client: 'darwin',
    repo: { path: '/home/alice/repo', connectionId: 'box' },
    ssh: new Map([['box', sshState('linux')]]),
    expected: 'linux'
  },
  {
    name: 'Linux client -> paired macOS Quirky server',
    client: 'linux',
    repo: { path: '/Users/alice/repo', executionHostId: 'runtime:mac-box' },
    runtime: new Map([['mac-box', runtimeStatus('darwin')]]),
    expected: 'darwin'
  },
  {
    name: 'Linux client -> macOS SSH host',
    client: 'linux',
    repo: { path: '/Users/alice/repo', connectionId: 'box' },
    ssh: new Map([['box', sshState('darwin')]]),
    expected: 'darwin'
  },
  {
    name: 'Linux client -> paired Linux Quirky server',
    client: 'linux',
    repo: { path: '/srv/repo', executionHostId: 'runtime:linux-box' },
    runtime: new Map([['linux-box', runtimeStatus('linux')]]),
    expected: 'linux'
  },
  { name: 'local Linux', client: 'linux', repo: { path: '/repo' }, expected: 'linux' },
  { name: 'local macOS', client: 'darwin', repo: { path: '/repo' }, expected: 'darwin' }
]

describe('launchWorkItemDirect quotes for the execution host (#27971)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createWorktree.mockResolvedValue({
      worktree: { id: 'repo-1::/wt', path: '/wt' },
      setup: undefined
    })
    mocks.activateAndRevealWorktree.mockReturnValue({ primaryTabId: 'tab-1' })
  })

  it.each(HOST_CASES)('$name', async (hostCase) => {
    setStore(hostCase)

    await expect(startLinearIssue()).resolves.toBe(true)

    expect(buildAgentDraftLaunchPlan).toHaveBeenCalledWith(
      expect.objectContaining({ platform: hostCase.expected })
    )
    const command: string = mocks.activateAndRevealWorktree.mock.calls[0]?.[1]?.startup?.command
    expect(command).toContain('Linked Linear issue: ENG-1')
  })

  it("keeps the server's OS when the created worktree is not hydrated yet", async () => {
    setStore(HOST_CASES[0])
    mocks.createWorktree.mockResolvedValue({ worktree: { id: 'wt-new', path: '/wt' } })

    await expect(startLinearIssue()).resolves.toBe(true)

    expect(buildAgentDraftLaunchPlan).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'linux' })
    )
  })

  it('stops before creating a workspace when the server has not reported its OS', async () => {
    setStore({
      name: 'unreported',
      client: 'darwin',
      repo: { path: '/srv/repo', executionHostId: 'runtime:linux-box' },
      runtime: new Map([['linux-box', runtimeStatus()]]),
      expected: 'linux'
    })

    await expect(startLinearIssue()).resolves.toBe(false)

    expect(mocks.createWorktree).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith(
      'This Quirky server does not report its operating system. Update the server to launch agents on it.'
    )
  })
})
