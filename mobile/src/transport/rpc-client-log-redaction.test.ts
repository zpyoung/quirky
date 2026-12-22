import { describe, expect, it, vi } from 'vitest'
import { installMockWebSocket } from '../test-support/mock-web-socket'
import { connect } from './rpc-client'
import type { ConnectionLogEntry } from './types'

vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))

function connectLogged(endpoint: string) {
  installMockWebSocket()
  const logs: ConnectionLogEntry[] = []
  const client = connect(endpoint, 'device-token', 'server-key', {
    onLog: (entry) => logs.push(entry)
  })
  return { client, logs }
}

describe('mobile rpc-client connection logs', () => {
  it('never exposes endpoint query credentials', () => {
    const { client, logs } = connectLogged(
      'wss://desktop.example:7443/runtime?token=super-secret&route=private'
    )

    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'Opening WebSocket', detail: 'desktop.example:7443' })
    )
    expect(JSON.stringify(logs)).not.toContain('super-secret')
    expect(JSON.stringify(logs)).not.toContain('route=private')
    client.close()
  })

  it('does not expose URL credentials in malformed legacy endpoints', () => {
    const { client, logs } = connectLogged('wss://user:password@desktop.example:7443/runtime')

    expect(logs[0]?.detail).toBe('desktop.example:7443')
    expect(JSON.stringify(logs)).not.toContain('password')
    client.close()
  })
})
