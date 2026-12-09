import { execFileSync } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { execCommand } from './remote-exec/remote-exec-command'
import type * as ExecCommandModule from './remote-exec/remote-exec-command'
import { readSshHostProxyEnvironment } from './ssh-host-proxy-environment'

vi.mock('./remote-exec/remote-exec-command', async (importOriginal) => ({
  ...(await importOriginal<typeof ExecCommandModule>()),
  execCommand: vi.fn()
}))

const conn = { exec: vi.fn(), usesSystemSshTransport: () => false }
const execMock = vi.mocked(execCommand)

beforeEach(() => {
  execMock.mockReset()
})

describe('readSshHostProxyEnvironment', () => {
  it('reads the proxy variables a POSIX exec session has', async () => {
    execMock.mockImplementation(async (_conn, command) =>
      execFileSync('/bin/sh', ['-c', command], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HTTPS_PROXY: 'http://gateway.docker.internal:3128',
          no_proxy: 'localhost\nsecond.internal',
          UNRELATED: 'x'
        }
      })
    )

    await expect(readSshHostProxyEnvironment(conn)).resolves.toEqual({
      HTTPS_PROXY: 'http://gateway.docker.internal:3128',
      no_proxy: 'localhost\nsecond.internal'
    })
  })
})
