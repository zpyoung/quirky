import { describe, expect, it } from 'vitest'
import type { SshTarget } from '../../../shared/ssh-types'
import { buildForwardProcessSshArgs } from './system-ssh-args'

describe('server-alive probes', () => {
  const target: SshTarget = {
    id: 't2',
    label: 'box',
    host: 'box.example.com',
    port: 22,
    username: 'dev'
  }

  it('run from forward processes', () => {
    expect(buildForwardProcessSshArgs(target).join(' ')).toContain(
      '-S none -o ServerAliveInterval=15 -o ServerAliveCountMax=3'
    )
  })
})
