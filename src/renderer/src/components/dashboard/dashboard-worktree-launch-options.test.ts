import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { DASHBOARD_MAX_LAUNCH_WORKTREES } from '../../../../shared/dashboard-snapshot'
import type { DashboardCard, DashboardWorkspace } from '../../../../shared/dashboard-snapshot'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
const mocks = vi.hoisted(() => ({
  hostAgents: {} as Record<string, string[]>,
  hosts: {} as Record<string, string>,
  pluginStatus: null as unknown,
  supported: true
}))

vi.mock('@/lib/chat-provider-agents', () => ({
  chatProviderAgents: (executionHostId: string) => mocks.hostAgents[executionHostId] ?? []
}))
vi.mock('@/lib/plugin-agent-host-status', () => ({
  readPluginAgentStatus: () => mocks.pluginStatus
}))
vi.mock('@/lib/agent-launch-routing', () => ({
  structuredAgentLaunchSupport: () => ({ supported: mocks.supported })
}))
vi.mock('@/lib/agent-launch-route-input', () => ({
  buildAgentLaunchRouteInput: (
    _store: unknown,
    args: { agent: string; workspace: { worktreeId?: string } }
  ) => ({
    agent: args.agent,
    executionHostId:
      (args.workspace.worktreeId && mocks.hosts[args.workspace.worktreeId]) || 'local'
  }),
  workspaceKindForWorktreeId: (worktreeId: string) =>
    worktreeId.startsWith('folder:') ? 'folder' : 'worktree'
}))

import {
  buildDashboardPiBoltLaunchOptions,
  buildDashboardWorktreeLaunchOptions
} from './dashboard-worktree-launch-options'

type LaunchState = Parameters<typeof buildDashboardWorktreeLaunchOptions>[0]

function state(overrides: Partial<LaunchState> = {}): LaunchState {
  return {
    repos: [],
    worktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    detectedAgentIds: [],
    remoteDetectedAgentIds: {},
    runtimeDetectedAgentIds: {},
    settings: null,
    ...overrides
  }
}

function card(overrides: Partial<DashboardCard> = {}): DashboardCard {
  return {
    paneKey: 'pane-1',
    ptyId: 'pty-1',
    agentType: 'codex',
    bucket: 'working',
    dotState: 'working',
    task: 'Ship it',
    repoId: 'repo-1',
    worktreeId: 'worktree-1',
    tabId: 'tab-1',
    leafId: 'leaf-1',
    repoName: 'Quirky',
    worktreeName: 'Dashboard',
    startedAt: 1,
    finishedAt: null,
    stateChangedAt: 1,
    unseen: false,
    ...overrides
  }
}

describe('buildDashboardWorktreeLaunchOptions', () => {
  it('stops at the bound the snapshot validator enforces', () => {
    const cards = Array.from({ length: DASHBOARD_MAX_LAUNCH_WORKTREES + 25 }, (_unused, index) =>
      card({ paneKey: `pane-${index}`, worktreeId: `worktree-${index}` })
    )

    const options = buildDashboardWorktreeLaunchOptions(
      state({ detectedAgentIds: ['codex'] }),
      cards
    )

    expect(Object.keys(options)).toHaveLength(DASHBOARD_MAX_LAUNCH_WORKTREES)
  })

  it('combines local detection with proven providers, honoring defaults and disabled agents', () => {
    const options = buildDashboardWorktreeLaunchOptions(
      state({
        detectedAgentIds: ['claude', 'codex'],
        settings: {
          defaultTuiAgent: 'codex',
          disabledTuiAgents: ['claude']
        } as LaunchState['settings']
      }),
      [card(), card({ paneKey: 'pane-2', agentType: 'gemini' })]
    )

    expect(options).toEqual({ 'worktree-1': ['codex', 'gemini'] })
  })

  it('publishes detected launch choices for workspaces without cards', () => {
    const workspace: DashboardWorkspace = {
      repoId: 'repo-1',
      worktreeId: 'empty-worktree',
      repoName: 'Quirky',
      worktreeName: 'Empty',
      hostKind: 'local',
      executionHostId: 'local',
      workspaceKind: 'worktree'
    }
    const options = buildDashboardWorktreeLaunchOptions(
      state({ detectedAgentIds: ['claude', 'codex'] }),
      [],
      [workspace]
    )

    expect(options).toEqual({ 'empty-worktree': ['claude', 'codex'] })
  })

  it.each(['cards', 'workspaces', 'both'] as const)(
    'excludes the floating workspace from launch choices supplied by %s',
    (source) => {
      const floatingCard = card({
        repoId: FLOATING_TERMINAL_WORKTREE_ID,
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID
      })
      const floatingWorkspace: DashboardWorkspace = {
        repoId: FLOATING_TERMINAL_WORKTREE_ID,
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        repoName: 'Floating workspace',
        worktreeName: 'Floating workspace',
        hostKind: 'local',
        executionHostId: 'local',
        workspaceKind: 'folder'
      }
      const options = buildDashboardWorktreeLaunchOptions(
        state({ detectedAgentIds: ['claude'] }),
        [...(source === 'workspaces' ? [] : [floatingCard]), card()],
        source === 'cards' ? [] : [floatingWorkspace]
      )

      expect(options).toEqual({ 'worktree-1': ['claude', 'codex'] })
    }
  )

  it('uses each git workspace execution host instead of local detection', () => {
    const options = buildDashboardWorktreeLaunchOptions(
      state({
        repos: [
          {
            id: 'repo-ssh',
            path: '/repo-ssh',
            displayName: 'repo-ssh',
            badgeColor: 'blue',
            addedAt: 1,
            connectionId: 'ssh-1'
          },
          {
            id: 'repo-runtime',
            path: '/repo-runtime',
            displayName: 'repo-runtime',
            badgeColor: 'blue',
            addedAt: 1,
            executionHostId: 'runtime:hub-1'
          }
        ] as LaunchState['repos'],
        worktreesByRepo: {
          'repo-ssh': [{ id: 'ssh-worktree', repoId: 'repo-ssh' }],
          'repo-runtime': [{ id: 'runtime-worktree', repoId: 'repo-runtime' }]
        } as unknown as LaunchState['worktreesByRepo'],
        detectedAgentIds: ['claude'],
        remoteDetectedAgentIds: { 'ssh-1': ['grok'] },
        runtimeDetectedAgentIds: { 'hub-1': ['aider'] }
      }),
      [
        card({ repoId: 'repo-ssh', worktreeId: 'ssh-worktree', agentType: 'grok' }),
        card({ repoId: 'repo-runtime', worktreeId: 'runtime-worktree', agentType: 'aider' })
      ]
    )

    expect(options).toEqual({ 'ssh-worktree': ['grok'], 'runtime-worktree': ['aider'] })
  })

  it('resolves folder workspace detection through its project host', () => {
    const worktreeId = folderWorkspaceKey('folder-1')
    const options = buildDashboardWorktreeLaunchOptions(
      state({
        folderWorkspaces: [
          {
            id: 'folder-1',
            projectGroupId: 'group-1',
            connectionId: 'ssh-folder'
          } as FolderWorkspace
        ],
        projectGroups: [{ id: 'group-1' } as ProjectGroup],
        remoteDetectedAgentIds: { 'ssh-folder': ['goose'] }
      }),
      [card({ repoId: 'folder-workspace:group-1', worktreeId })]
    )

    expect(options).toEqual({ [worktreeId]: ['codex', 'goose'] })
  })
})

describe('buildDashboardPiBoltLaunchOptions', () => {
  beforeEach(() => {
    mocks.hostAgents = { local: [PI_BOLT_AGENT_ID] }
    mocks.hosts = {}
    mocks.pluginStatus = null
    mocks.supported = true
  })

  it('offers Pi-Bolt where its host lists it as runnable', () => {
    const options = buildDashboardPiBoltLaunchOptions(state({ detectedAgentIds: ['codex'] }), [
      card()
    ])

    expect(options).toEqual({ 'worktree-1': true })
  })

  it('scopes the offer to each workspace execution host', () => {
    mocks.hosts = { 'runtime-worktree': 'runtime:hub-1' }
    const options = buildDashboardPiBoltLaunchOptions(state({ detectedAgentIds: ['codex'] }), [
      card(),
      card({ paneKey: 'pane-2', worktreeId: 'runtime-worktree' })
    ])

    expect(options).toEqual({ 'worktree-1': true })
  })

  it('does not offer Pi-Bolt when another plugin is the listed agent', () => {
    mocks.hostAgents = { local: ['other-p0123456789'] }

    expect(buildDashboardPiBoltLaunchOptions(state(), [card()])).toEqual({})
  })

  it('does not offer Pi-Bolt while its plugin approval is pending', () => {
    mocks.pluginStatus = { kind: 'approval-needed' }

    expect(buildDashboardPiBoltLaunchOptions(state(), [card()])).toEqual({})
  })

  it('does not offer Pi-Bolt when the host cannot open it as a chat', () => {
    mocks.supported = false

    expect(buildDashboardPiBoltLaunchOptions(state(), [card()])).toEqual({})
  })

  it('does not offer a hidden provider', () => {
    const options = buildDashboardPiBoltLaunchOptions(
      state({
        settings: {
          nativeChatProviders: { [PI_BOLT_AGENT_ID]: false }
        } as LaunchState['settings']
      }),
      [card()]
    )

    expect(options).toEqual({})
  })

  it('does not offer Pi-Bolt when the Chat setting is off', () => {
    const options = buildDashboardPiBoltLaunchOptions(
      state({
        settings: { chatPluginEnabled: false } as LaunchState['settings']
      }),
      [card()]
    )

    expect(options).toEqual({})
  })

  it('excludes the floating workspace', () => {
    const options = buildDashboardPiBoltLaunchOptions(state(), [
      card({
        paneKey: 'pane-float',
        repoId: FLOATING_TERMINAL_WORKTREE_ID,
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID
      })
    ])

    expect(options).toEqual({})
  })
})
