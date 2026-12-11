import { describe, expect, it } from 'vitest'
import type { PortForwardEntry } from '../../../shared/ssh-types'
import { forwardedTargetForRemoteUrl } from './workspace-port-urls'

const admitted: PortForwardEntry = {
  id: 'named-loopback',
  connectionId: 'paired',
  localPort: 5678,
  remoteHost: 'localhost',
  remotePort: 4567
}
const numeric = { ...admitted, id: 'numeric-loopback', localPort: 5679, remoteHost: '127.0.0.1' }

describe('forwardedTargetForRemoteUrl', () => {
  it('retains the source URL through the exact bind on the admitted connection', () => {
    const url = 'https://localhost:4567/preview?q=1#ready'
    const owner = { connectionId: admitted.connectionId }
    const foreign = { ...admitted, localPort: 5680, connectionId: 'foreign' }
    expect(forwardedTargetForRemoteUrl(url, [foreign, numeric, admitted], owner)?.url).toBe(
      'https://localhost:5678/preview?q=1#ready'
    )
    expect(forwardedTargetForRemoteUrl(url, [foreign, numeric], owner)).toBeNull()
    expect(
      forwardedTargetForRemoteUrl('http://localhost:0/', [{ ...admitted, remotePort: 80 }], owner)
    ).toBeNull()
  })

  it('retains alias matching for the existing Ports and page openers', () => {
    expect(forwardedTargetForRemoteUrl('https://localhost:4567/preview', [numeric])?.url).toBe(
      'https://localhost:5679/preview'
    )
  })
})
