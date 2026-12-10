import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PortForwardEntry } from '../../shared/ssh-types'

const state = vi.hoisted(() => ({ ipv6Answers: false }))
const forward: PortForwardEntry = {
  id: 'pf-1',
  connectionId: 'target',
  localPort: 3000,
  remoteHost: 'localhost',
  remotePort: 4000
}

vi.mock('../ipc/ssh/ssh-ipc-context', () => ({
  connectionManager: { getConnection: () => ({ isDisposed: () => false }) },
  portForwardManager: {
    isForwardServing: () => true,
    listForwards: () => [forward]
  }
}))
vi.mock('../ssh/port-forwarding/local-forward-ipv6-loopback-probe', () => ({
  assertIpv6LoopbackPortFree: () =>
    state.ipv6Answers ? Promise.reject(new Error('EADDRINUSE')) : Promise.resolve()
}))
vi.mock('./paired-port-forwards', () => ({ listPairedPortForwards: () => [] }))
vi.mock('./paired-port-forward-tunnels', () => ({ pairedForwardTunnel: () => undefined }))

const { systemBrowserUrlForForward } = await import('./forwarded-url-system-browser')

const request = {
  url: 'http://localhost:3000/app',
  forwardKind: 'ssh' as const,
  connectionId: 'target',
  forwardId: 'pf-1',
  localPort: 3000,
  remoteHost: 'localhost',
  remotePort: 4000
}

describe('systemBrowserUrlForForward', () => {
  beforeEach(() => {
    state.ipv6Answers = false
  })

  it('keeps localhost while nothing else answers on [::1]', async () => {
    const target = await systemBrowserUrlForForward(request)
    expect(target?.url.toString()).toBe('http://localhost:3000/app')
    expect(target?.movedToIpv4).toBe(false)
  })

  it('names 127.0.0.1 when another local app answers on [::1]', async () => {
    state.ipv6Answers = true
    const target = await systemBrowserUrlForForward(request)
    expect(target?.url.toString()).toBe('http://127.0.0.1:3000/app')
    expect(target?.movedToIpv4).toBe(true)
  })

  it('refuses a forward that was remapped or a URL on another port', async () => {
    expect(await systemBrowserUrlForForward({ ...request, remotePort: 5000 })).toBeNull()
    expect(
      await systemBrowserUrlForForward({ ...request, url: 'http://localhost:3001/' })
    ).toBeNull()
    expect(await systemBrowserUrlForForward({ ...request, url: 'http://localhost:0/' })).toBeNull()
  })
})
