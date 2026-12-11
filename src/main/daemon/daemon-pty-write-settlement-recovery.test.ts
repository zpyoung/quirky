import { expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonConnectionLostError } from './daemon-errors'

it('preserves ambiguity when arming daemon recovery triggers a throwing listener', async () => {
  const adapter = new DaemonPtyAdapter({
    socketPath: '/unused/socket',
    tokenPath: '/unused/token',
    respawn: async () => {}
  })
  const state = adapter as unknown as {
    ensureConnected: () => Promise<void>
    activeSessionIds: Set<string>
    client: {
      isConnected: () => boolean
      request: (type: string, payload: unknown) => Promise<unknown>
    }
  }
  vi.spyOn(state, 'ensureConnected').mockResolvedValue()
  state.activeSessionIds.add('pty-1')
  let connected = true
  vi.spyOn(state.client, 'isConnected').mockImplementation(() => connected)
  const request = vi.spyOn(state.client, 'request').mockImplementation(async () => {
    connected = false
    throw new DaemonConnectionLostError('connection lost after handoff')
  })
  adapter.onWriteUnavailable(() => {
    throw new Error('renderer send failed')
  })
  try {
    await expect(adapter.writeWithSettlement('pty-1', 'pointer')).resolves.toEqual({
      outcome: 'unverifiable',
      reason: 'transport_settlement_lost',
      bytesHandedToTransport: true
    })
    expect(request).toHaveBeenCalledExactlyOnceWith('write', {
      sessionId: 'pty-1',
      data: 'pointer'
    })
    expect(state.ensureConnected).toHaveBeenCalledOnce()
  } finally {
    adapter.dispose()
  }
})
