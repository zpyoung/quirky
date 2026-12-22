import { describe, expect, it } from 'vitest'
import { withRuntimeUnreachableHint } from './runtime-environment-unreachable-hint'
import { withRemoteRuntimeTailscaleHint } from '../../../shared/remote-runtime-tailscale-hint'

const UNREACHABLE = 'Could not connect to the remote Quirky runtime at ws://127.0.0.1:42000.'

describe('withRuntimeUnreachableHint', () => {
  it('keeps the Tailscale hint for a network server', () => {
    expect(withRuntimeUnreachableHint({}, UNREACHABLE, 'ws://203.0.113.4:6768')).toMatch(
      /tailscale/i
    )
  })

  it('never suggests Tailscale for a server reached through an SSH tunnel', () => {
    const tunnel = { sshTargetId: 't', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }
    expect(
      withRuntimeUnreachableHint({ quirkydDeployment: tunnel }, UNREACHABLE, 'ws://127.0.0.1:1')
    ).toBe(UNREACHABLE)
  })

  it('leaves other failures alone', () => {
    expect(withRuntimeUnreachableHint({}, 'Unauthorized', null)).toBe('Unauthorized')
  })

  it('gives a paired server exactly the Tailscale hint', () => {
    expect(withRuntimeUnreachableHint({}, UNREACHABLE, 'ws://203.0.113.4:6768')).toBe(
      withRemoteRuntimeTailscaleHint(UNREACHABLE, 'ws://203.0.113.4:6768')
    )
  })
})
