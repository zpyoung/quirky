import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  type RuntimeCapability
} from '../../../shared/protocol-version'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import type { TuiAgent } from '../../../shared/tui-agent'

const mocks = vi.hoisted(() => ({
  readLocalRuntimeCapabilitiesOrUnknown: vi.fn(),
  callRuntimeRpc: vi.fn()
}))

vi.mock('@/lib/worktree-runtime-owner', () => ({ getExecutionHostIdForWorktree: vi.fn() }))
vi.mock('@/lib/local-preflight-context', () => ({
  getLocalProjectExecutionRuntimeContext: vi.fn(),
  getLocalRepoProjectExecutionRuntimeContext: vi.fn()
}))
vi.mock('@/lib/web-client-location', () => ({ isWebClientLocation: () => false }))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: mocks.readLocalRuntimeCapabilitiesOrUnknown
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('@/lib/structured-agent-launch-settlement', () => ({}))

import {
  loadHostStructuredAgents,
  resetHostStructuredAgentsForTests
} from '@/runtime/host-structured-agents'
import type { AgentLaunchRouteStore, ProspectiveWorkspace } from './agent-launch-route-input'
import { structuredAgentSessionLaunchFeasible } from './agent-session-launch-plan'

const STRUCTURED: RuntimeCapability[] = [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
const REGISTERED: RuntimeCapability[] = [
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
]
const LISTS_GROK = {
  agents: [
    { agent: 'claude', capabilities: {} },
    { agent: 'codex', capabilities: {} },
    { agent: 'grok', capabilities: {} }
  ]
}
const LOCAL: ProspectiveWorkspace = { kind: 'git-worktree', repoId: 'repo-1' }
const PAIRED: ProspectiveWorkspace = { kind: 'git-worktree', runtimeEnvironmentId: 'env-1' }

function pairedStatus(runtimeId: string): RuntimeEnvironmentStatus {
  return {
    status: {
      runtimeId,
      capabilities: REGISTERED,
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    },
    checkedAt: 1
  }
}

type RouteSettings = Partial<Pick<GlobalSettings, 'agentCmdOverrides' | 'agentDefaultEnv'>>

function store(
  overrides: { settings?: RouteSettings; runtimeId?: string } = {}
): AgentLaunchRouteStore {
  const state = {
    settings: { ...overrides.settings },
    localDetectedAgentIdsByContext: { host: [] },
    runtimeStatusByEnvironmentId: new Map([['env-1', pairedStatus(overrides.runtimeId ?? 'rt-1')]]),
    worktreesByRepo: {},
    folderWorkspaces: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route builder reads only the settings, host statuses and workspace rows given here; a missing member reads as absent, as the sibling route tests rely on.
  return state as unknown as AgentLaunchRouteStore
}

const canChat = (appStore: AgentLaunchRouteStore, agent: TuiAgent, workspace = LOCAL) =>
  structuredAgentSessionLaunchFeasible(appStore, { agent, workspace })

beforeEach(() => {
  resetHostStructuredAgentsForTests()
  mocks.callRuntimeRpc.mockReset().mockResolvedValue(LISTS_GROK)
  mocks.readLocalRuntimeCapabilitiesOrUnknown.mockReset().mockReturnValue(REGISTERED)
})

describe('structured launch of a host-registered agent', () => {
  it('opens an unchosen chat with empty native installation inventory', async () => {
    await loadHostStructuredAgents('local', REGISTERED, null)

    expect(canChat(store(), 'grok')).toBe(true)
  })

  it('never offers it from a host without the registered-agents capability', async () => {
    await loadHostStructuredAgents('local', REGISTERED, null)
    mocks.readLocalRuntimeCapabilitiesOrUnknown.mockReturnValue(STRUCTURED)

    expect(canChat(store(), 'grok')).toBe(false)
    // The agents every build ships stay offered there.
    expect(canChat(store(), 'claude')).toBe(true)
  })

  it('does not offer it before the host has listed it', () => {
    expect(canChat(store(), 'grok')).toBe(false)
    expect(canChat(store(), 'codex')).toBe(true)
  })

  it('does not offer an agent the host did not list', async () => {
    await loadHostStructuredAgents('local', REGISTERED, null)

    expect(canChat(store(), 'gemini')).toBe(false)
  })

  it("reads a paired host's list only from the runtime that gave it", async () => {
    await loadHostStructuredAgents('runtime:env-1', REGISTERED, 'rt-1')

    expect(canChat(store(), 'grok', PAIRED)).toBe(true)
    expect(canChat(store({ runtimeId: 'rt-2' }), 'grok', PAIRED)).toBe(false)
  })
})

describe('OpenCode with its Command and environment set (live QA run 5)', () => {
  const LISTS_OPENCODE = {
    agents: [...LISTS_GROK.agents, { agent: 'opencode', capabilities: {} }]
  }
  // The rig's settings: a private binary named twice, which must not decide the surface.
  const withOverrides = (): AgentLaunchRouteStore =>
    store({
      settings: {
        agentCmdOverrides: { opencode: '/rig/oc-prefix/bin/opencode' },
        agentDefaultEnv: { opencode: { PATH: '/rig/oc-prefix/bin:/usr/bin:/bin' } }
      }
    })

  it('opens a chat once the local host listed OpenCode', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(LISTS_OPENCODE)
    await loadHostStructuredAgents('local', REGISTERED, null)

    expect(canChat(withOverrides(), 'opencode')).toBe(true)
  })

  it('does not offer OpenCode while the host has not listed it', () => {
    expect(canChat(withOverrides(), 'opencode')).toBe(false)
  })
})
