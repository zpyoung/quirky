import { describe, expect, it, vi } from 'vitest'
import {
  resolveAgentResumeLaunchPlatform,
  type AgentResumeLaunchTargetArgs
} from './agent-resume-launch-target'

vi.mock('@/lib/new-workspace', () => ({ CLIENT_PLATFORM: 'darwin' }))

function resolveWith(overrides: Partial<AgentResumeLaunchTargetArgs>): NodeJS.Platform {
  return resolveAgentResumeLaunchPlatform({
    connectionId: null,
    executionHostId: 'local',
    ...overrides
  })
}

describe('resolveAgentResumeLaunchPlatform from a macOS client', () => {
  it('quotes a local workspace for the client, whatever a stale report says', () => {
    expect(resolveWith({})).toBe('darwin')
    expect(resolveWith({ remotePlatform: 'linux' })).toBe('darwin')
  })

  it('leaves an SSH workspace on its own default quoting', () => {
    expect(resolveWith({ connectionId: 'ssh-1', executionHostId: 'ssh:ssh-1' })).toBe('linux')
  })

  it('quotes for the platform an SSH host reported', () => {
    expect(
      resolveWith({
        connectionId: 'ssh-1',
        executionHostId: 'ssh:ssh-1',
        remotePlatform: 'darwin'
      })
    ).toBe('darwin')
  })

  it('quotes for the platform a remote runtime host reported', () => {
    expect(resolveWith({ executionHostId: 'runtime:prod-box', remotePlatform: 'linux' })).toBe(
      'linux'
    )
  })
})
