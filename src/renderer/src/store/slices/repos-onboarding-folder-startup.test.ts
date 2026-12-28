import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import { getDefaultOnboardingState } from '../../../../shared/onboarding-defaults'
import type { OnboardingState } from '../../../../shared/onboarding-state-types'
import { useAppStore } from '@/store'
import {
  resolveDismissedOnboardingFolderAgentLaunch,
  revealOnboardingFolderWithAgentLaunch
} from '@/lib/onboarding-folder-agent-launch'
import {
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY
} from '../../../../shared/protocol-version'
import { createTestStore, makeWorktree } from './store-test-helpers'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

const worktreeActivation = vi.hoisted(() => ({
  activateAndRevealWorktree: vi.fn()
}))

vi.mock('../../lib/worktree-activation', () => ({
  activateAndRevealWorktree: worktreeActivation.activateAndRevealWorktree
}))

vi.mock('@/lib/new-workspace', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  CLIENT_PLATFORM: 'win32'
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))
afterEach(() => vi.restoreAllMocks())

const reposAdd = vi.fn()
const worktreesList = vi.fn()
const onboardingGet = vi.fn()
const onboardingUpdate = vi.fn()

beforeEach(() => {
  reposAdd.mockReset()
  worktreesList.mockReset()
  onboardingGet.mockReset()
  onboardingUpdate.mockReset()
  worktreeActivation.activateAndRevealWorktree.mockReset()
  vi.stubGlobal('window', {
    api: {
      repos: { add: reposAdd },
      worktrees: { list: worktreesList },
      onboarding: { get: onboardingGet, update: onboardingUpdate }
    }
  })
})

describe('repo slice skipped-onboarding folder startup', () => {
  it('only seeds the onboarding default agent for the first dismissed-onboarding folder', async () => {
    reposAdd
      .mockResolvedValueOnce({
        repo: { id: 'folder-1', path: '/first', displayName: 'First', addedAt: 1 }
      })
      .mockResolvedValueOnce({
        repo: { id: 'folder-2', path: '/second', displayName: 'Second', addedAt: 2 }
      })
    worktreesList.mockImplementation(({ repoId }: { repoId: string }) => [
      makeWorktree({ id: `${repoId}::/folder`, repoId })
    ])
    let onboarding: OnboardingState = { ...getDefaultOnboardingState(), outcome: 'dismissed' }
    onboardingGet.mockImplementation(async () => onboarding)
    onboardingUpdate.mockImplementation(
      async ({ checklist }: { checklist: Partial<OnboardingState['checklist']> }) => {
        onboarding = { ...onboarding, checklist: { ...onboarding.checklist, ...checklist } }
        return onboarding
      }
    )
    const store = createTestStore()
    store.setState({
      settings: {
        ...getDefaultSettings('/tmp/quirky-workspaces'),
        defaultTuiAgent: 'codex'
      }
    })

    await store.getState().addNonGitFolder('/first')
    await store.getState().addNonGitFolder('/second')

    expect(worktreeActivation.activateAndRevealWorktree).toHaveBeenNthCalledWith(
      1,
      'folder-1::/folder',
      {
        sidebarRevealBehavior: 'auto',
        startup: {
          command: "codex '--dangerously-bypass-approvals-and-sandbox'",
          env: {},
          launchAgent: 'codex',
          launchConfig: {
            agentCommand: "codex '--dangerously-bypass-approvals-and-sandbox'",
            agentArgs: '--dangerously-bypass-approvals-and-sandbox',
            agentEnv: {}
          },
          sessionOptions: undefined,
          telemetry: {
            agent_kind: 'codex',
            launch_source: 'onboarding',
            request_kind: 'new'
          }
        }
      }
    )
    expect(worktreeActivation.activateAndRevealWorktree).toHaveBeenNthCalledWith(
      2,
      'folder-2::/folder',
      { sidebarRevealBehavior: 'auto' }
    )
  })
})

describe('repo slice Pi-Bolt onboarding folder launch', () => {
  it('reveals the first dismissed-onboarding folder with no terminal fallback while Pi-Bolt is the default', async () => {
    reposAdd.mockResolvedValueOnce({
      repo: { id: 'folder-1', path: '/first', displayName: 'First', addedAt: 1 }
    })
    worktreesList.mockImplementation(({ repoId }: { repoId: string }) => [
      makeWorktree({ id: `${repoId}::/folder`, repoId })
    ])
    const onboarding: OnboardingState = { ...getDefaultOnboardingState(), outcome: 'dismissed' }
    onboardingGet.mockImplementation(async () => onboarding)
    onboardingUpdate.mockImplementation(
      async ({ checklist }: { checklist: Partial<OnboardingState['checklist']> }) => ({
        ...onboarding,
        checklist: { ...onboarding.checklist, ...checklist }
      })
    )
    const store = createTestStore()
    store.setState({
      settings: {
        ...getDefaultSettings('/tmp/quirky-workspaces'),
        defaultTuiAgent: 'codex',
        defaultAgentOpensChat: true,
        newChatEngine: { agent: PI_BOLT_AGENT_ID }
      }
    })

    await store.getState().addNonGitFolder('/first')

    // The host has not listed Pi-Bolt as a structured agent here, so no chat is planned and the
    // stale TUI default must not seed a terminal either: the folder simply reveals.
    expect(worktreeActivation.activateAndRevealWorktree).toHaveBeenCalledWith('folder-1::/folder', {
      sidebarRevealBehavior: 'auto'
    })
  })
})

it.each(['paired-linux', 'local-bash', 'withheld'] as const)(
  'reveals onboarding folder using execution facts: %s',
  async (target) => {
    const store = createTestStore()
    const hostId = target === 'local-bash' ? 'local' : 'runtime:box'
    const worktree = makeWorktree({ id: 'repo::/folder', repoId: 'repo', path: '/folder', hostId })
    store.setState({
      repos: [{ id: 'repo', path: '/folder', displayName: 'Folder', badgeColor: '', addedAt: 1 }],
      worktreesByRepo: { repo: [worktree] },
      settings: {
        ...getDefaultSettings('/tmp/quirky-workspaces'),
        defaultTuiAgent: 'claude',
        nativeChatProviders: { claude: true },
        agentDefaultArgs: { claude: '--append-system-prompt "don\'t edit"' }
      },
      runtimeStatusByEnvironmentId: new Map([
        [
          'box',
          {
            checkedAt: 1,
            status: {
              runtimeId: 'box',
              rendererGraphEpoch: 0,
              graphStatus: 'ready',
              authoritativeWindowId: null,
              liveTabCount: 0,
              liveLeafCount: 0,
              ...(target === 'paired-linux' ? { hostPlatform: 'linux' as const } : {}),
              capabilities: [
                STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
                STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY
              ]
            }
          }
        ]
      ])
    })
    vi.spyOn(useAppStore, 'getState').mockImplementation(store.getState)
    const launch = await resolveDismissedOnboardingFolderAgentLaunch({
      store: store.getState(),
      worktreeId: worktree.id,
      executionHostId: hostId,
      onboarding: { ...getDefaultOnboardingState(), outcome: 'dismissed' },
      hasExistingProject: false
    })
    expect(launch.plan?.route).toBe('terminal-tui')
    await revealOnboardingFolderWithAgentLaunch({
      worktreeId: worktree.id,
      executionHostId: undefined,
      launch
    })
    expect(worktreeActivation.activateAndRevealWorktree).toHaveBeenCalledWith(
      worktree.id,
      target === 'withheld'
        ? { sidebarRevealBehavior: 'auto' }
        : expect.objectContaining({
            startup: expect.objectContaining({
              command: `claude '--append-system-prompt' 'don'"'"'t edit'`
            })
          })
    )
  }
)
