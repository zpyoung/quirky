import type * as ExecCommandModule from '../remote-exec/remote-exec-command'
import { describe, expect, it, vi } from 'vitest'
import type { SshConnection } from '../connection/ssh-connection'
import { relaySocketNameForInstanceId } from './ssh-relay-instance-id'
import { getRemoteHostPlatform } from '../ssh-remote-platform'

const { execCommand } = vi.hoisted(() => ({ execCommand: vi.fn() }))
vi.mock('../remote-exec/remote-exec-command', async (importOriginal) => ({
  ...(await importOriginal<typeof ExecCommandModule>()),
  execCommand
}))
vi.mock('../ssh-remote-platform-detection', () => ({
  detectRemoteHostPlatform: async () => getRemoteHostPlatform('linux-x64')
}))
const { readRelayDaemonRuntimes } = vi.hoisted(() => ({ readRelayDaemonRuntimes: vi.fn() }))
vi.mock('./ssh-relay-endpoint-runtime', () => ({ readRelayDaemonRuntimes }))

import {
  legacyRelayEndpointListCommand,
  listLegacyRelayEndpoints,
  posixLegacyRelayConnectCommand
} from './legacy-relay-endpoints'
import { readRemoteHomeCommand } from '../ssh-remote-commands'

const conn: SshConnection = Object.create(null)

describe('legacy relay endpoints', () => {
  it('runs the relay’s own --connect from its version directory, never a launch', () => {
    const command = posixLegacyRelayConnectCommand(
      '/home/me',
      '/usr/bin/node',
      '/home/me/.quirky-remote/relay-0.1.0+abc/relay-1234.sock'
    )
    expect(command).toBe(
      "cd '/home/me/.quirky-remote/relay-0.1.0+abc' && '/usr/bin/node' relay.js --connect " +
        "--sock-path '/home/me/.quirky-remote/relay-0.1.0+abc/relay-1234.sock' " +
        "--credential-file '/home/me/.quirky-remote/relay-0.1.0+abc/relay-1234.sock.credential'"
    )
    expect(command).not.toContain('--detached')
  })

  it('reaches a socket a long $HOME moved under /tmp through its home version directory', () => {
    expect(
      posixLegacyRelayConnectCommand(
        '/home/a-very-long-name',
        'node',
        '/tmp/.quirky-relay-1000/relay-0.1.0+abc/relay-1234.sock'
      )
    ).toBe(
      "cd '/home/a-very-long-name/.quirky-remote/relay-0.1.0+abc' && 'node' relay.js --connect " +
        "--sock-path '/tmp/.quirky-relay-1000/relay-0.1.0+abc/relay-1234.sock' " +
        "--credential-file '/home/a-very-long-name/.quirky-remote/relay-0.1.0+abc/relay-1234.sock.credential'"
    )
  })

  it('names no build for a socket outside a version directory', () => {
    expect(posixLegacyRelayConnectCommand('/home/me', 'node', '/tmp/relay.sock')).toBeNull()
  })

  it('lists only this target’s sockets, read-only', () => {
    const command = legacyRelayEndpointListCommand('/home/me', 'relay-1234.sock')
    expect(command).toContain('"$base"/relay-*/\'relay-1234.sock\'')
    expect(command).toContain('"$short_base"/relay-*/\'relay-1234.sock\'')
    expect(command).not.toMatch(/\brm\b|\bkill\b|--detached/)
  })
})

describe('listing legacy relay endpoints', () => {
  const version = '/home/me/.quirky-remote/relay-0.1.0+aaaaaaaaaaaa'
  const socket = `${version}/${relaySocketNameForInstanceId('desktop-a')}`

  it('bridges only this target’s socket, through its relay’s own --connect', async () => {
    execCommand.mockImplementation(async (_c: unknown, command: string) =>
      command === readRemoteHomeCommand() ? '/home/me' : `${socket}\n`
    )
    readRelayDaemonRuntimes.mockResolvedValue(new Map([[socket, '/usr/bin/node']]))

    await expect(listLegacyRelayEndpoints(conn, 'desktop-a')).resolves.toMatchObject({
      kind: 'listed',
      exhaustive: true,
      endpoints: [
        {
          endpoint: socket,
          connectCommand: posixLegacyRelayConnectCommand('/home/me', '/usr/bin/node', socket)
        }
      ]
    })
  })
})
