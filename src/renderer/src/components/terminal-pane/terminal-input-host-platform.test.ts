import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { resolveTerminalInputHostPlatform } from './terminal-input-host-platform'

function state(overrides: Partial<AppState> = {}): AppState {
  return {
    repos: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    settings: { activeRuntimeEnvironmentId: null },
    sshConnectionStates: new Map(),
    sshStateByEnvironment: new Map(),
    runtimeStatusByEnvironmentId: new Map(),
    restoredRuntimeHostIdByWorkspaceSessionKey: {},
    ...overrides
  } as AppState
}

describe('resolveTerminalInputHostPlatform', () => {
  it('uses a paired runtime host platform instead of the macOS client', () => {
    const worktreeId = 'repo::/repo'
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'darwin',
        state: state({
          repos: [
            {
              id: 'repo',
              path: '/repo',
              displayName: 'repo',
              badgeColor: '#000',
              addedAt: 0,
              executionHostId: 'runtime:linux-box'
            }
          ],
          runtimeStatusByEnvironmentId: new Map([
            [
              'linux-box',
              {
                status: { hostPlatform: 'linux' }
              } as AppState['runtimeStatusByEnvironmentId'] extends Map<string, infer T> ? T : never
            ]
          ])
        }),
        worktreeId,
        transport: null
      })
    ).toBe('linux')
  })

  it('uses the active remote runtime PTY owner after worktree ownership changes', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'darwin',
        state: state({
          repos: [
            {
              id: 'repo',
              path: '/repo',
              displayName: 'repo',
              badgeColor: '#000',
              addedAt: 0,
              executionHostId: 'runtime:mac-box'
            }
          ],
          runtimeStatusByEnvironmentId: new Map([
            ['linux-owner', { status: { hostPlatform: 'linux' } } as never],
            ['mac-box', { status: { hostPlatform: 'darwin' } } as never]
          ])
        }),
        worktreeId: 'repo::/repo',
        transport: {
          getConnectionId: () => null,
          getPtyId: () => 'remote:linux-owner@@terminal-1'
        }
      })
    ).toBe('linux')
  })

  it('uses the nested SSH host platform instead of the outer HUB platform', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'linux',
        state: state({
          runtimeStatusByEnvironmentId: new Map([
            ['hub', { status: { hostPlatform: 'linux' } } as never]
          ]),
          sshStateByEnvironment: new Map([
            [
              'hub',
              {
                connectionStates: new Map([['ssh-mac', { remotePlatform: 'darwin' } as never]])
              } as never
            ]
          ])
        }),
        worktreeId: 'repo::/repo',
        transport: {
          getConnectionId: () => null,
          getPtyId: () => 'remote:hub@@terminal-1',
          getRuntimeEnvironmentId: () => 'hub',
          getExecutionHostId: () => 'ssh:ssh-mac'
        }
      })
    ).toBe('darwin')
  })

  it('uses captured runtime ownership for a legacy remote PTY id', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'darwin',
        state: state({
          runtimeStatusByEnvironmentId: new Map([
            ['linux-box', { status: { hostPlatform: 'linux' } } as never]
          ])
        }),
        worktreeId: 'repo::/repo',
        transport: {
          getConnectionId: () => null,
          getPtyId: () => 'remote:terminal-1',
          getRuntimeEnvironmentId: () => 'linux-box'
        }
      })
    ).toBe('linux')
  })

  it('keeps a live local PTY on the client after worktree ownership changes', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'darwin',
        state: state({
          repos: [
            {
              id: 'repo',
              path: '/repo',
              displayName: 'repo',
              badgeColor: '#000',
              addedAt: 0,
              executionHostId: 'runtime:linux-box'
            }
          ],
          runtimeStatusByEnvironmentId: new Map([
            ['linux-box', { status: { hostPlatform: 'linux' } } as never]
          ])
        }),
        worktreeId: 'repo::/repo',
        transport: {
          getConnectionId: () => null,
          getPtyId: () => 'local-pty-1',
          getLocalSessionMetadata: () => ({ cwd: '/repo' })
        }
      })
    ).toBe('darwin')
  })

  it('uses SSH remote platform metadata', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'linux',
        state: state({
          sshConnectionStates: new Map([['ssh-mac', { remotePlatform: 'darwin' } as never]])
        }),
        worktreeId: 'repo::/repo',
        transport: { getConnectionId: () => 'ssh-mac' }
      })
    ).toBe('darwin')
  })

  it('uses conservative POSIX input when SSH platform metadata is unavailable', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'darwin',
        state: state({ sshConnectionStates: new Map([['ssh-unknown', {} as never]]) }),
        worktreeId: 'repo::/repo',
        transport: { getConnectionId: () => 'ssh-unknown' }
      })
    ).toBe('linux')
  })

  it('prefers the PTY-owner platform over stale nested SSH state', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'linux',
        state: state({ sshStateByEnvironment: new Map() }),
        worktreeId: 'repo::/repo',
        transport: {
          getConnectionId: () => null,
          getRuntimeEnvironmentId: () => 'hub',
          getExecutionHostId: () => 'ssh:ssh-mac',
          getRemotePlatform: () => 'darwin'
        }
      })
    ).toBe('darwin')
  })

  it('falls back to the client when runtime platform metadata is unavailable', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'darwin',
        state: state(),
        worktreeId: 'repo::/repo',
        transport: {
          getConnectionId: () => null,
          getPtyId: () => 'remote:linux-box@@terminal-1',
          getRuntimeEnvironmentId: () => 'linux-box'
        }
      })
    ).toBe('darwin')
  })

  it('uses the SSH execution host when the transport has no connection id', () => {
    const worktreeId = 'repo::/repo'
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'linux',
        state: state({
          repos: [
            {
              id: 'repo',
              path: '/repo',
              displayName: 'repo',
              badgeColor: '#000',
              addedAt: 0,
              executionHostId: 'ssh:ssh-mac'
            }
          ],
          sshConnectionStates: new Map([['ssh-mac', { remotePlatform: 'darwin' } as never]])
        }),
        worktreeId,
        transport: { getConnectionId: () => null }
      })
    ).toBe('darwin')
  })

  it('keeps the client platform for local terminals', () => {
    expect(
      resolveTerminalInputHostPlatform({
        clientPlatform: 'darwin',
        state: state(),
        worktreeId: 'repo::/repo',
        transport: null
      })
    ).toBe('darwin')
  })
})
