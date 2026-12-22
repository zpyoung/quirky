import { describe, expect, it } from 'vitest'
import { isListedRemoteServer, runtimePairingRepairRoute } from './runtime-environments'

describe('the generic remote-server list', () => {
  it('leaves out recipe VMs and keeps paired and SSH-managed servers', () => {
    expect(isListedRemoteServer({ source: 'ephemeral-vm' })).toBe(false)
    expect(isListedRemoteServer({})).toBe(true)
    expect(isListedRemoteServer({ source: 'manual' })).toBe(true)
  })
})

describe('who pairs a server that refused this desktop', () => {
  it('is SSH only for a server Quirky manages over SSH, never a cloud VM', () => {
    expect(
      runtimePairingRepairRoute({
        quirkydDeployment: {
          sshTargetId: 'box',
          sshTargetGeneration: 1,
          localPort: 41000,
          remotePort: 6768
        }
      })
    ).toBe('ssh')
    expect(runtimePairingRepairRoute({ source: 'ephemeral-vm' })).toBe('connect')
    expect(runtimePairingRepairRoute({})).toBe('access-link')
  })
})
