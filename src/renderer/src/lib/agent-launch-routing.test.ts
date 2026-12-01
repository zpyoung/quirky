import { describe, expect, it } from 'vitest'
import {
  RUNTIME_CAPABILITIES,
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/electron-remote-runtime-client-capabilities'
import { resolveAgentLaunchRoute, structuredAgentLaunchSupported } from './agent-launch-routing'

function input(overrides: Partial<Parameters<typeof structuredAgentLaunchSupported>[0]> = {}) {
  return {
    agent: 'codex' as const,
    executionHostId: 'local',
    hostCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY],
    workspaceKind: 'git-worktree' as const,
    ...overrides
  }
}

describe('agent launch route', () => {
  it('opens a terminal unless the caller asks for a chat', () => {
    expect(resolveAgentLaunchRoute(input())).toBe('terminal-tui')
    expect(resolveAgentLaunchRoute(input({ requestedSurface: 'terminal' }))).toBe('terminal-tui')
    expect(resolveAgentLaunchRoute(input({ requestedSurface: 'chat' }))).toBe(
      'structured-native-chat'
    )
  })

  it('does not let a host that could run a chat turn an unspecified launch into one', () => {
    const chatCapable = input({
      hostCapabilities: [
        STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
        STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
      ],
      hostStructuredAgents: ['codex']
    })
    expect(structuredAgentLaunchSupported(chatCapable)).toBe(true)
    expect(resolveAgentLaunchRoute(chatCapable)).toBe('terminal-tui')
  })
})

describe('whether a host can open a chat', () => {
  it.each(['claude', 'codex'] as const)('supports local %s', (agent) => {
    expect(structuredAgentLaunchSupported(input({ agent }))).toBe(true)
  })

  it.each(['git-worktree', 'folder', 'floating'] as const)(
    'allows a supported local %s workspace',
    (workspaceKind) => expect(structuredAgentLaunchSupported(input({ workspaceKind }))).toBe(true)
  )

  it('refuses unsupported and unverified hosts', () => {
    expect(structuredAgentLaunchSupported(input({ hostCapabilities: [] }))).toBe(false)
    expect(structuredAgentLaunchSupported(input({ hostCapabilities: null }))).toBe(false)
    expect(structuredAgentLaunchSupported(input({ agent: 'openclaude' }))).toBe(false)
    // Grok has no built-in structured adapter; only a host agent list admits it.
    expect(structuredAgentLaunchSupported(input({ agent: 'grok' }))).toBe(false)
    expect(structuredAgentLaunchSupported(input({ startsOutsideWorkspaceRoot: true }))).toBe(false)
    expect(structuredAgentLaunchSupported(input({ executionHostId: 'ssh:host-a' }))).toBe(false)
    expect(
      structuredAgentLaunchSupported(
        input({
          projectRuntime: {
            status: 'resolved',
            runtime: {
              kind: 'wsl',
              hostPlatform: 'wsl',
              projectId: 'repo-1',
              distro: 'Ubuntu',
              reason: 'project-override',
              cacheKey: 'wsl'
            }
          }
        })
      )
    ).toBe(false)
    expect(
      structuredAgentLaunchSupported(
        input({
          projectRuntime: {
            status: 'repair-required',
            repair: {
              projectId: 'repo-1',
              preferredRuntime: { kind: 'wsl', distro: null },
              reason: 'wsl-distro-required',
              source: 'project-override',
              cacheKey: 'repair'
            }
          }
        })
      )
    ).toBe(false)
  })

  it('uses the host agent list for providers beyond Claude and Codex', () => {
    expect(
      structuredAgentLaunchSupported(
        input({
          agent: 'grok',
          hostCapabilities: [
            STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
            STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
          ],
          hostStructuredAgents: ['grok']
        })
      )
    ).toBe(true)
  })

  it('honors current paired-host capabilities and refuses older hosts', () => {
    expect(
      structuredAgentLaunchSupported(
        input({
          executionHostId: 'runtime:environment-a',
          hostCapabilities: RUNTIME_CAPABILITIES,
          clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
        })
      )
    ).toBe(true)
    const negotiated = [
      STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
      STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY
    ]
    const server = {
      executionHostId: 'runtime:environment-a',
      hostCapabilities: negotiated,
      clientCapabilities: negotiated
    }
    expect(structuredAgentLaunchSupported(input(server))).toBe(true)
    expect(
      structuredAgentLaunchSupported(
        input({ ...server, hostCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY] })
      )
    ).toBe(false)
    // A client that never told the server it reads structured sessions can't open a chat there.
    expect(structuredAgentLaunchSupported(input({ ...server, clientCapabilities: [] }))).toBe(false)
    expect(
      structuredAgentLaunchSupported(input({ ...server, clientCapabilities: undefined }))
    ).toBe(false)
    expect(structuredAgentLaunchSupported(input({ ...server, hostCapabilities: null }))).toBe(false)
    expect(structuredAgentLaunchSupported(input({ ...server, hostCapabilities: [] }))).toBe(false)
  })
})
